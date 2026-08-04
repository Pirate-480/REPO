"""R0 packed resident binary icin demo TileProvider.

`ResidentTileProvider` static tile dizilerini tek bir memory-map'ten okur. Mevcut
`PlannerService` sozlesmesini korumak icin secilmis karolari gecici bir
`GridGraph`ta birlestirir. Bu nedenle sinif bir **demo/S3-kopru**dur: R0
artifact'inin rota zinciriyle uyumunu gosterir, fakat henuz tile-native A*'in
nihai 16 GiB runtime'i degildir.

GUNCEL DURUM (docs/MIMARI.md §2.2): `ResidentTileProvider` merge-tabanli
kullanimiyla yukaridaki gibi bir koprudur, ama bu dosyanin asagisindaki
Numba-derlenmis `_tile_native_kernel` (ve onu cagiran
`tile_native_search_compiled`) artik GERCEK tile-native hizli yoldur —
`service.py`, `SkyPath_SEARCH_MODE=tile_native` oldugunda global graph'i
HIC materialize etmeden dogrudan bunu cagirir. Basarisiz olursa (istisna
veya desteklenmeyen senaryo) `service.py` otomatik olarak `search.py`'deki
merged/eski A* yoluna duser — bu iki yolun ayni sonucu urettigi
`tests/test_resident_tile_native.py` ile dogrulanir.
"""
from __future__ import annotations

import json
import hashlib
import heapq
import math
import os
import time
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Sequence

import numpy as np
import shapely
from shapely.geometry import LineString, box
from scipy.spatial import cKDTree

from .attach import _z_scale
from .energy import heuristic
from .store import CSRStore


_MISSING_CODE = np.uint8(15)
DEFAULT_DERIVED_CACHE_BYTES = 512 * 1024 * 1024
MIN_DERIVED_CACHE_BYTES = 16 * 1024 * 1024

# Per-tile LRU ceilings for the zone edge-mask / soft-penalty caches below.
# Config-centralization pass: previously bare literals (48 inlined 3x, 192
# inlined once) with no env override; now read once at import time, same
# self-contained pattern as UAV_RESIDENT_DERIVED_CACHE_BYTES above (uav/ is
# its own established centralization point — see Code/backend/config.py's
# UavEngineConfig for the mirrored, human-reviewable copy of these same
# values).
ZONE_EDGE_MASK_CACHE_MAX_ENTRIES = int(os.environ.get("UAV_RESIDENT_ZONE_EDGE_MASK_CACHE_MAX_ENTRIES", "48"))
ZONE_SOFT_PENALTY_CACHE_MAX_ENTRIES = int(os.environ.get("UAV_RESIDENT_ZONE_SOFT_PENALTY_CACHE_MAX_ENTRIES", "192"))


def _unpack_nibbles(packed: np.ndarray, count: int) -> np.ndarray:
    codes = np.empty(count, dtype=np.uint8)
    codes[0::2] = packed[: (count + 1) // 2] & 0x0F
    codes[1::2] = (packed[: count // 2] >> 4) & 0x0F
    return codes


class ResidentTileProvider:
    """Tek bir binary memory-map uzerinden tile secimi ve demo merge yuzeyi.

    Butun bolgenin tile CSR verisi `resident.bin` icinde tek bir dosyada
    saklanir ve `np.memmap` ile acilir — hicbir tile ayri ayri diskten
    okunmaz, sadece dokunulan bayt sayfalari RAM'e girer. Bu sinif hem
    "merge" tabanli eski yuzeyi (`get_tiles*`, `TileProvider` sozlesmesi)
    hem de asagidaki gercek tile-native kernel'in ihtiyac duydugu tile-yerel
    dizilere erisimi (`_tile`) saglar.
    """

    def __init__(
        self,
        binary: str | Path,
        manifest: str | Path,
        metadata_db: str | Path,
        lower_bound: str | Path | None = None,
    ):
        self.binary = Path(binary)
        self.manifest_path = Path(manifest)
        self.manifest = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        self._mapped_file = np.memmap(self.binary, mode="r", dtype=np.uint8)
        meta_store = CSRStore(metadata_db)
        self.meta = meta_store.read_meta()
        meta_store.close()
        if self.meta["format_version"] != 2:
            raise ValueError("resident provider v2 metadata gerektirir")
        self._tile_cache: dict[tuple[int, int], dict[str, np.ndarray]] = {}
        # Sorgu basina yeniden hesaplanan turetilmis diziler (nibble cozumu,
        # src_local, degrees) icin LRU — mmap goruntulerinin aksine bunlar
        # GERCEK RAM tuketir (~9-10 MB/karo), o yuzden sinirli tutulur.
        self._derived_cache: OrderedDict[tuple[int, int], dict[str, np.ndarray]] = OrderedDict()
        # A tile count is not a memory budget: edge density changes the NumPy
        # array size materially.  Account exact retained nbytes and evict by a
        # per-worker byte ceiling.  The default is 512 MiB, so the default
        # two-worker pool has a 1 GiB derived-cache envelope rather than the
        # previous approximate 6 GiB envelope.
        self.derived_cache_budget_bytes = max(
            MIN_DERIVED_CACHE_BYTES,
            int(os.environ.get(
                "UAV_RESIDENT_DERIVED_CACHE_BYTES",
                str(DEFAULT_DERIVED_CACHE_BYTES),
            )),
        )
        self._derived_cache_bytes = 0
        self._derived_hits = 0
        self._derived_misses = 0
        self._derived_evictions = 0
        self.c_shaped_cost_per_m: float | None = None
        if lower_bound is not None:
            sidecar = json.loads(Path(lower_bound).read_text(encoding="utf-8"))
            if sidecar.get("binary_sha256") != self.manifest.get("binary_sha256"):
                raise ValueError("c_shaped sidecar farkli resident binary'ye ait")
            value = float(sidecar.get("c_shaped_cost_per_m", 0.0))
            if not np.isfinite(value) or value <= 0.0:
                raise ValueError("gecersiz c_shaped sidecar degeri")
            self.c_shaped_cost_per_m = value

    def _array(self, spec: dict) -> np.ndarray:
        return np.ndarray(
            shape=tuple(spec["shape"]), dtype=np.dtype(spec["dtype"]),
            buffer=self._mapped_file, offset=int(spec["offset"]),
        )

    def country_gid_base(self) -> dict[tuple[int, int], int]:
        """Karo -> ulke-global kompakt dugum taban indeksi.

        Siralama tile_native_kernel_inputs/build_alt_landmarks ile AYNI
        (sorted(set(coords))) — ALT tablosunun sutun indeksleriyle birebir.
        Bir kez hesaplanip cache'lenir; keys uzunlugu manifest'ten okunur,
        mmap dilimi acilmaz."""
        cached = getattr(self, "_country_gid_base", None)
        if cached is not None:
            return cached
        base = 0
        out: dict[tuple[int, int], int] = {}
        for key in sorted(
            (tuple(int(v) for v in k.split(",")) for k in self.manifest["tiles"].keys())
        ):
            entry = self.manifest["tiles"][f"{key[0]},{key[1]}"]
            out[key] = base
            spec = entry["arrays"]["keys"]
            base += int(spec["shape"][0]) if "shape" in spec else int(spec.get("n", 0))
        self._country_gid_base = out
        self._country_n_nodes = base
        return out

    def corridor_country_gids(self, tile_coords) -> np.ndarray:
        """Koridor birlesik grafinin dugum indeksi -> ulke-global dugum id.

        tile_coords, merge sirasiyla AYNI (get_tiles_for_coords'un coords
        listesi). ALT tablosunun sutunlariyla eslesir (bkz. country_gid_base)."""
        base = self.country_gid_base()
        parts = []
        for coord in (tuple(int(v) for v in c) for c in tile_coords):
            spec = self.manifest["tiles"][f"{coord[0]},{coord[1]}"]["arrays"]["keys"]
            n = int(spec["shape"][0])
            parts.append(np.arange(base[coord], base[coord] + n, dtype=np.int64))
        return np.concatenate(parts) if parts else np.zeros(0, np.int64)

    def node_graph_for_coords(self, coords, bbox) -> "GridGraph":
        """KENARSIZ hafif graf (S3-Lite hizli yolu): yalniz keys/xyz.

        Attach + KDTree yalniz dugum koordinatlarina bakar; kenar birlestirme
        (edge_join) hic yapilmaz — S3-Lite'in kaldirdigi maliyet tam da o.
        Dugum SIRASI kernel'in koridor-kompakt gid uzayiyla BIREBIR ayni
        (sorted coords + ayni karo-ici local sira)."""
        from .gridgraph import GridGraph
        sel = sorted(set((int(tx), int(ty)) for tx, ty in coords))
        keys_parts = []
        for coord in sel:
            tile = self._tile(coord)
            if tile is not None:
                keys_parts.append(tile["keys"])
        keys = np.concatenate(keys_parts) if keys_parts else np.zeros((0, 3), np.int32)
        layers = np.asarray(self.meta["alt_layers_m"], np.float64)
        spacing = float(self.meta["grid_spacing_m"])
        ox, oy = float(self.meta["origin_x"]), float(self.meta["origin_y"])
        xyz = np.column_stack((
            ox + keys[:, 0].astype(np.float64) * spacing,
            oy + keys[:, 1].astype(np.float64) * spacing,
            layers[keys[:, 2]],
        )) if len(keys) else np.zeros((0, 3))
        n = len(keys)
        graph = GridGraph(
            xyz=xyz, indptr=np.zeros(n + 1, np.int64),
            indices=np.zeros(0, np.int64), weights=np.zeros(0), keys=keys,
        )
        graph.meta = dict(self.meta, bbox=list(bbox), tile_coords=[list(c) for c in sel])
        return graph

    def _tile(self, coord: tuple[int, int]) -> dict[str, np.ndarray] | None:
        cached = self._tile_cache.get(coord)
        if cached is not None:
            return cached
        entry = self.manifest["tiles"].get(f"{coord[0]},{coord[1]}")
        if entry is None:
            return None
        value = {name: self._array(spec) for name, spec in entry["arrays"].items()}
        self._tile_cache[coord] = value
        return value

    def tile_coords_for_bbox(self, bbox) -> list[tuple[int, int]]:
        """Bbox'i kesen VE manifestte mevcut olan tile koordinatlarini doner."""
        return self._coords_for_bbox(bbox)

    def _coords_for_bbox(self, bbox) -> list[tuple[int, int]]:
        tx0, tx1, ty0, ty1 = CSRStore._tile_bounds(bbox, self.meta)
        return [
            (tx, ty)
            for tx in range(tx0, tx1 + 1)
            for ty in range(ty0, ty1 + 1)
            if f"{tx},{ty}" in self.manifest["tiles"]
        ]

    def corridor_tile_coords(self, points_xy: Sequence[Sequence[float]], half_width_m: float) -> list[tuple[int, int]]:
        """Bir polyline etrafinda `half_width_m` tamponu iceren tile koordinatlarini doner
        (`tileprovider.SQLiteTileProvider.corridor_tile_coords` ile ayni kural)."""
        if len(points_xy) < 2 or half_width_m <= 0:
            raise ValueError("gecerli koridor noktasi ve pozitif yari genislik gerekli")
        line = LineString([(float(p[0]), float(p[1])) for p in points_xy])
        corridor = line.buffer(float(half_width_m), cap_style="square")
        candidates = self._coords_for_bbox(corridor.bounds)
        if line.length <= 2 * half_width_m:
            return candidates
        tile_size = float(self.meta["tile_size_m"])
        ox, oy = float(self.meta["origin_x"]), float(self.meta["origin_y"])
        # SQLiteTileProvider ile AYNI kural: kenar-temasi degil pozitif alanli
        # kesisim (sinira degen bos karo ust-kume yeniden kullanimini bozar).
        return [
            (tx, ty) for tx, ty in candidates
            if corridor.intersection(box(ox + tx * tile_size, oy + ty * tile_size,
                                         ox + (tx + 1) * tile_size, oy + (ty + 1) * tile_size)).area > 1e-6
        ]

    def _derived(self, coord: tuple[int, int], tile: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
        """Karo basina TURETILMIS diziler (LRU'lu): nibble cozumu, src_local.
        Eski hali bunlari HER SORGUDA yeniden kuruyordu — 20 karoluk koridorda
        birlestirmenin baskin maliyetiydi (~0.12 sn/karo, R2 olcumu)."""
        cached = self._derived_cache.get(coord)
        if cached is not None:
            self._derived_hits += 1
            self._derived_cache.move_to_end(coord)
            return cached
        self._derived_misses += 1
        n_edges = len(tile["target_local"])
        degrees = np.diff(tile["indptr"]).astype(np.int64, copy=False)
        codes = _unpack_nibbles(tile["target_tile_code_packed"], n_edges)
        src_local = np.repeat(np.arange(len(degrees), dtype=np.int64), degrees)
        # gecersiz hedefli (missing/eksik) kenarlar kod 15'te toplanir; lut'ta -1
        d = {"codes": codes, "src_local": src_local, "n_edges": n_edges}
        retained_bytes = int(codes.nbytes + src_local.nbytes)
        if retained_bytes > self.derived_cache_budget_bytes:
            return d
        self._derived_cache[coord] = d
        self._derived_cache_bytes += retained_bytes
        while self._derived_cache_bytes > self.derived_cache_budget_bytes:
            _, evicted = self._derived_cache.popitem(last=False)
            self._derived_cache_bytes -= self._derived_entry_bytes(evicted)
            self._derived_evictions += 1
        return d

    @staticmethod
    def _derived_entry_bytes(entry: dict[str, np.ndarray]) -> int:
        return sum(
            int(value.nbytes)
            for value in entry.values()
            if isinstance(value, np.ndarray)
        )

    def derived_cache_stats(self) -> dict[str, int]:
        return {
            "entries": len(self._derived_cache),
            "bytes": self._derived_cache_bytes,
            "budget_bytes": self.derived_cache_budget_bytes,
            "hits_total": self._derived_hits,
            "misses_total": self._derived_misses,
            "evictions_total": self._derived_evictions,
        }

    def close(self) -> None:
        """Release derived arrays, mmap views, and the underlying file mapping."""
        self._derived_cache.clear()
        self._derived_cache_bytes = 0
        self._tile_cache.clear()
        disk_alt = getattr(self, "disk_alt", None)
        if disk_alt is not None:
            disk_alt.close()
            del self.disk_alt
        for attribute in (
            "_zero_edge_masks",
            "_zone_edge_mask_cache",
            "_zone_soft_penalty_cache",
            "_country_gid_base",
            "_country_n_nodes",
        ):
            value = getattr(self, attribute, None)
            if hasattr(value, "clear"):
                value.clear()
            if hasattr(self, attribute):
                delattr(self, attribute)
        mapped_file = getattr(self, "_mapped_file", None)
        mmap_handle = getattr(mapped_file, "_mmap", None)
        if mmap_handle is not None:
            mmap_handle.close()
        if hasattr(self, "_mapped_file"):
            del self._mapped_file

    def _graph_for_coords(self, coords: Sequence[tuple[int, int]], bbox):
        selected = [(tuple(coord), self._tile(tuple(coord))) for coord in sorted(set(coords))]
        selected = [(coord, tile) for coord, tile in selected if tile is not None]
        if not selected:
            return CSRStore._empty_graph(self.meta, bbox)

        offsets: dict[tuple[int, int], tuple[int, int]] = {}
        base = 0
        keys_parts = []
        for coord, tile in selected:
            n_nodes = len(tile["keys"])
            offsets[coord] = (base, n_nodes)
            base += n_nodes
            keys_parts.append(tile["keys"])
        keys = np.concatenate(keys_parts)

        # cikti dizileri onceden ayrilir (ust sinir: toplam kenar); concatenate
        # gecici kopyalari yerine tek yazma gecisi
        total_edges = sum(len(tile["target_local"]) for _, tile in selected)
        out_src = np.empty(total_edges, np.int64)
        out_dst = np.empty(total_edges, np.int64)
        out_w = np.empty(total_edges, np.float64)
        pos = 0
        lut_base = np.empty(16, np.int64)
        lut_count = np.empty(16, np.int64)
        for (tx, ty), tile in selected:
            d = self._derived((tx, ty), tile)
            local = tile["target_local"]
            lut_base.fill(-1)
            lut_count.fill(0)
            for code in range(9):
                hit = offsets.get((tx + code % 3 - 1, ty + code // 3 - 1))
                if hit is not None:
                    lut_base[code] = hit[0]
                    lut_count[code] = hit[1]
            tb = lut_base[d["codes"]]
            cnt = lut_count[d["codes"]]
            valid = (tb >= 0) & (local >= 0) & (local < cnt)
            k = int(np.count_nonzero(valid))
            source_base = offsets[(tx, ty)][0]
            np.add(d["src_local"][valid], source_base, out=out_src[pos:pos + k])
            np.add(tb[valid], local[valid].astype(np.int64, copy=False), out=out_dst[pos:pos + k])
            out_w[pos:pos + k] = tile["weights"][valid]
            pos += k

        graph = CSRStore._graph_from_edges(
            self.meta, bbox, keys, out_src[:pos], out_dst[:pos], out_w[:pos],
        )
        graph.meta["tile_cache"] = {
            "resident": True, "mapped_binary_bytes": self.binary.stat().st_size,
            "selected_tiles": len(selected),
        }
        if self.c_shaped_cost_per_m is not None:
            # Global minimum, secilmis her karo alt-kumesinde de admissible'dir.
            # `astar` boylece sorgu aninda tum edge'leri yeniden taramaz.
            graph._min_shaped_cost_per_m = self.c_shaped_cost_per_m
            graph.meta["resident_c_shaped"] = self.c_shaped_cost_per_m
        graph.meta["tile_coords"] = [list(coord) for coord, _ in selected]
        return graph

    def get_tiles(self, bbox):
        """`TileProvider` sozlesmesi: bbox'i kesen tile'lari birlestirip tek `GridGraph` doner."""
        return self._graph_for_coords(self._coords_for_bbox(bbox), bbox)

    def get_tiles_for_coords(self, coords: Sequence[tuple[int, int]], bbox):
        """Acik tile listesinden birlesik graph (PlannerService union yuklemesi icin)."""
        return self._graph_for_coords(coords, bbox)

    def get_tiles_for_corridor(self, points_xy: Sequence[Sequence[float]], half_width_m: float):
        """`corridor_tile_coords` ile secilen tile'lari birlestirip tek `GridGraph` doner."""
        coords = self.corridor_tile_coords(points_xy, half_width_m)
        line = LineString([(float(p[0]), float(p[1])) for p in points_xy])
        return self._graph_for_coords(coords, line.buffer(float(half_width_m), cap_style="square").bounds)

    def node_for_key(self, key: np.ndarray) -> "TileNode":
        """Global lattice key'i resident tile-local kimlige cevirir."""
        key = np.asarray(key, dtype=np.int32)
        cells = int(round(float(self.meta["tile_size_m"]) / float(self.meta["grid_spacing_m"])))
        coord = (int(np.floor_divide(key[0], cells)), int(np.floor_divide(key[1], cells)))
        tile = self._tile(coord)
        if tile is None:
            raise KeyError(f"resident tile yok: {coord}")
        matches = np.flatnonzero(np.all(tile["keys"] == key, axis=1))
        if len(matches) != 1:
            raise KeyError(f"resident key bulunamadi/tekil degil: {key.tolist()}")
        return coord[0], coord[1], int(matches[0])


TileNode = tuple[int, int, int]  # (tx, ty, local_node_id)


@dataclass(frozen=True)
class TileNativeKernelInputs:
    """Derlenmis S3 cekirdegi icin merge'siz, tile-local gorunum.

    Duz CSR cikti dizisi uretmez; arrays resident mmap goruntuleridir. Numba
    cekirdegi bu tabloda tile ordinal + local node kimligiyle calisacaktir.
    """
    coords: np.ndarray
    lookup: np.ndarray
    origin_tx: int
    origin_ty: int
    node_offsets: np.ndarray
    keys: tuple[np.ndarray, ...]
    indptr: tuple[np.ndarray, ...]
    target_local: tuple[np.ndarray, ...]
    target_codes: tuple[np.ndarray, ...]
    weights: tuple[np.ndarray, ...]


def tile_native_kernel_inputs(
    provider: ResidentTileProvider, coords: Iterable[tuple[int, int]],
) -> TileNativeKernelInputs:
    """Secili karolari derlenmis cekirdege hazirlar; edge join yapmaz."""
    selected = sorted(set((int(tx), int(ty)) for tx, ty in coords))
    if not selected:
        raise ValueError("tile-native kernel icin en az bir karo gerekli")
    tiles = [(coord, provider._tile(coord)) for coord in selected]
    tiles = [(coord, tile) for coord, tile in tiles if tile is not None]
    if not tiles:
        raise ValueError("secili resident karolar bulunamadi")
    tx0, tx1 = min(c[0] for c, _ in tiles), max(c[0] for c, _ in tiles)
    ty0, ty1 = min(c[1] for c, _ in tiles), max(c[1] for c, _ in tiles)
    lookup = np.full((tx1 - tx0 + 1, ty1 - ty0 + 1), -1, np.int32)
    coord_arr = np.empty((len(tiles), 2), np.int32)
    node_offsets = np.zeros(len(tiles) + 1, np.int64)
    keys = []; indptr = []; target_local = []; target_codes = []; weights = []
    for ordinal, ((tx, ty), tile) in enumerate(tiles):
        lookup[tx - tx0, ty - ty0] = ordinal
        coord_arr[ordinal] = (tx, ty)
        keys.append(tile["keys"]); indptr.append(tile["indptr"])
        target_local.append(tile["target_local"])
        target_codes.append(tile["target_tile_code_packed"]); weights.append(tile["weights"])
        node_offsets[ordinal + 1] = node_offsets[ordinal] + len(tile["keys"])
    return TileNativeKernelInputs(coord_arr, lookup, tx0, ty0, node_offsets, tuple(keys), tuple(indptr), tuple(target_local), tuple(target_codes), tuple(weights))


def zone_masks_for_tile_native(
    provider: ResidentTileProvider,
    inputs: TileNativeKernelInputs,
    infl_zones: Sequence,
    guide_node_blocked: np.ndarray | None = None,
) -> tuple[np.ndarray, ...]:
    """Karo-yerel edge maskesi (S3-Lite zone destegi): her karo ordinali icin,
    o karonun statik kenarlarindan HANGILERI aktif zone(lar)i kesiyor.

    Node maskesi (attach/KDTree icin) zaten `ZoneMaskManager` ile ayri
    hesaplaniyor (node-only graf uzerinde, invariant 5 korunur); bu fonksiyon
    yalnizca derlenmis cekirdegin dogrudan okudugu tile-yerel CSR kenarlarini
    (ince zone bir dugumun tam ustune denk gelmeden iki dugum arasindan
    gecebilir — bu yuzden edge testi node testinden BAGIMSIZ gereklidir,
    ayni gerekce merged yoldaki ZoneMaskManager._edge_mask icin gecerlidir)
    tile-yerel edge sirasiyla (weights_l/target_local ile ayni indeks) maskeler.
    """
    n_tiles = len(inputs.coords)
    if not infl_zones or n_tiles == 0:
        # Kernel maskeye YAZMAZ — zone'suz sorgular icin sifir-maskeler provider
        # uzerinde bir kez uretilip paylasilir (her sorguda 61 karo x ~2M kenar
        # sifirlamak p50'yi olculur bicimde sisiriyordu).
        cache = getattr(provider, "_zero_edge_masks", None)
        if cache is None:
            cache = {}
            provider._zero_edge_masks = cache
        out = []
        for ordv in range(n_tiles):
            coord = (int(inputs.coords[ordv, 0]), int(inputs.coords[ordv, 1]))
            zm = cache.get(coord)
            if zm is None or len(zm) != len(inputs.target_local[ordv]):
                zm = np.zeros(len(inputs.target_local[ordv]), dtype=bool)
                cache[coord] = zm
            out.append(zm)
        return tuple(out)

    layers = np.asarray(provider.meta["alt_layers_m"], np.float64)
    spacing = float(provider.meta["grid_spacing_m"])
    ox, oy = float(provider.meta["origin_x"]), float(provider.meta["origin_y"])

    xyz_by_ord = []
    for ordv in range(n_tiles):
        keys = inputs.keys[ordv]
        xyz_by_ord.append(np.column_stack((
            ox + keys[:, 0].astype(np.float64) * spacing,
            oy + keys[:, 1].astype(np.float64) * spacing,
            layers[keys[:, 2]],
        )) if len(keys) else np.zeros((0, 3)))

    tile_m = float(provider.meta["tile_size_m"])
    # halo: kaynak karonun kenarlari komsu karoya tasabilir — karo bbox'i
    # bir karo genisletilerek zone bbox'iyla kesisim araniyor
    zone_bounds = [z.bounds for z in infl_zones]
    # Ayni NFZ geometrisiyle yeniden planlama yapildiginda maskeyi tekrar
    # geometri kesistirerek cikarma. Anahtar zone'un inflation sonrasi WKB'si
    # ve irtifa bandidir; ayni tile icin rota hedefi degisse bile gecerlidir.
    sig_src = b"|".join(
        z.poly.wkb + repr((z.zone.zmin, z.zone.zmax)).encode("ascii")
        for z in infl_zones
    )
    zone_sig = hashlib.blake2b(sig_src, digest_size=16).digest()
    cache = getattr(provider, "_zone_edge_mask_cache", None)
    if cache is None:
        cache = OrderedDict()
        provider._zone_edge_mask_cache = cache

    edge_blocked = []
    for ordv in range(n_tiles):
        coord = (int(inputs.coords[ordv, 0]), int(inputs.coords[ordv, 1]))
        base, end = int(inputs.node_offsets[ordv]), int(inputs.node_offsets[ordv + 1])
        # Kılavuz koridoruyla daraltılmış bir aramada bandın dışındaki kaynak
        # node'lardan edge zaten kullanılamaz. Bu desen cache anahtarına da
        # girer; dar maskeyi daha sonra geniş aramaya yanlışlıkla taşımayız.
        if guide_node_blocked is None:
            guide_sig = None
        else:
            guide_sig = hashlib.blake2b(
                np.ascontiguousarray(guide_node_blocked[base:end]).tobytes(), digest_size=8,
            ).digest()
        cache_key = (coord, zone_sig, guide_sig)
        cached = cache.get(cache_key)
        if cached is not None and len(cached) == len(inputs.target_local[ordv]):
            cache.move_to_end(cache_key)
            edge_blocked.append(cached)
            continue
        target_local = inputs.target_local[ordv]
        n_edges = len(target_local)
        eb = np.zeros(n_edges, dtype=bool)
        if n_edges == 0:
            edge_blocked.append(eb)
            continue
        # KARO-BBOX ON-FILTRESI: zone hicbir sinira degmiyorsa karoyu komple
        # atla — dst_xyz cozumlemesi (nibble+lookup) koridorun TUM kenarlari
        # icin yapilinca NFZ'li sorgu 7-10 sn'ye cikiyordu (olculdu); tipik
        # 15-20 km'lik zone 40-60 karoluk koridorun yalniz 1-4 karosuna degior.
        txo = int(inputs.coords[ordv, 0]); tyo = int(inputs.coords[ordv, 1])
        t_minx, t_miny = ox + (txo - 1) * tile_m, oy + (tyo - 1) * tile_m
        t_maxx, t_maxy = ox + (txo + 2) * tile_m, oy + (tyo + 2) * tile_m
        touches = any(
            not (bx0 > t_maxx or bx1 < t_minx or by0 > t_maxy or by1 < t_miny)
            for (bx0, by0, bx1, by1) in zone_bounds
        )
        if not touches:
            cache[cache_key] = eb
            while len(cache) > ZONE_EDGE_MASK_CACHE_MAX_ENTRIES:
                cache.popitem(last=False)
            edge_blocked.append(eb)
            continue
        # Buyuk bir NFZ'nin derinligindeki karo ve tum komsuluk halosu
        # polygon tarafindan kapsaniyorsa bu karodan cikabilecek her statik
        # kenar kesindir yasaktir. Bu durumda milyonlarca endpoint'i acip
        # Shapely segment testi yapmak yerine maskeyi dogrudan dolduruyoruz.
        # Irtifa bandi tum katmanlari kapsamiyorsa bu kisayol KESINLIKLE
        # kullanilmaz; o durumda asagidaki 3B edge testi gerekir.
        halo = box(t_minx, t_miny, t_maxx, t_maxy)
        layer_lo, layer_hi = float(layers[0]), float(layers[-1])
        fully_covered = any(
            z.zone.zmin <= layer_lo and z.zone.zmax >= layer_hi and z.poly.covers(halo)
            for z in infl_zones
        )
        if fully_covered:
            eb.fill(True)
            cache[cache_key] = eb
            while len(cache) > ZONE_EDGE_MASK_CACHE_MAX_ENTRIES:
                cache.popitem(last=False)
            edge_blocked.append(eb)
            continue
        indptr = inputs.indptr[ordv]
        packed = inputs.target_codes[ordv]
        degrees = np.diff(indptr).astype(np.int64)
        src_local = np.repeat(np.arange(len(degrees), dtype=np.int64), degrees)
        source_blocked = None
        if guide_node_blocked is not None:
            source_blocked = guide_node_blocked[base:end][src_local]
            # Kernel bu edge'leri asla kullanmayacak; hard-block olarak isaretle
            # ve pahalı hedef/segment cozumlemesinden tamamen cikar.
            eb[source_blocked] = True
        codes = np.empty(n_edges, dtype=np.uint8)
        codes[0::2] = packed[: (n_edges + 1) // 2] & 0x0F
        codes[1::2] = (packed[: n_edges // 2] >> 4) & 0x0F

        src_xyz = xyz_by_ord[ordv][src_local]
        dst_xyz = np.full((n_edges, 3), np.nan)
        valid = (codes != 15) & (target_local >= 0)
        if source_blocked is not None:
            valid &= ~source_blocked
        # Graph offline kurulumunda en uzun komsuluk ofseti 4 hucredir
        # (skypath/offline.py). Bir source bu mesafenin disindaysa edge'i zone
        # bbox'ini kesemez; hedef tile/local cozumlemesi ve Shapely testi
        # yapmaya gerek yoktur. Bu, buyuk bir NFZ'nin sinir tile'inda bile
        # milyonlarca alakasiz edge'i acmayi engeller.
        edge_reach_m = 4.1 * spacing
        near_any_zone = np.zeros(n_edges, dtype=bool)
        for minx, miny, maxx, maxy in zone_bounds:
            near_any_zone |= (
                (src_xyz[:, 0] >= minx - edge_reach_m)
                & (src_xyz[:, 0] <= maxx + edge_reach_m)
                & (src_xyz[:, 1] >= miny - edge_reach_m)
                & (src_xyz[:, 1] <= maxy + edge_reach_m)
            )
        valid &= near_any_zone
        tx, ty = int(inputs.coords[ordv, 0]), int(inputs.coords[ordv, 1])
        for code in range(9):
            sel = valid & (codes == code)
            if not np.any(sel):
                continue
            ix = tx + code % 3 - 1 - inputs.origin_tx
            iy = ty + code // 3 - 1 - inputs.origin_ty
            if ix < 0 or ix >= inputs.lookup.shape[0] or iy < 0 or iy >= inputs.lookup.shape[1]:
                continue
            nord = int(inputs.lookup[ix, iy])
            if nord < 0:
                continue
            idxs = np.nonzero(sel)[0]
            tl_sel = target_local[idxs]
            in_range = tl_sel < len(xyz_by_ord[nord])
            idxs, tl_sel = idxs[in_range], tl_sel[in_range]
            if len(idxs):
                dst_xyz[idxs] = xyz_by_ord[nord][tl_sel]

        resolved = np.nonzero(~np.isnan(dst_xyz[:, 0]))[0]
        for infl in infl_zones:
            if len(resolved) == 0:
                break
            z_lo = np.minimum(src_xyz[resolved, 2], dst_xyz[resolved, 2])
            z_hi = np.maximum(src_xyz[resolved, 2], dst_xyz[resolved, 2])
            zsel = resolved[(z_hi >= infl.zone.zmin) & (z_lo <= infl.zone.zmax)]
            if len(zsel) == 0:
                continue
            minx, miny, maxx, maxy = infl.bounds
            p0, p1 = src_xyz[zsel, :2], dst_xyz[zsel, :2]
            bbox_cand = (
                (np.maximum(p0[:, 0], p1[:, 0]) >= minx) & (np.minimum(p0[:, 0], p1[:, 0]) <= maxx)
                & (np.maximum(p0[:, 1], p1[:, 1]) >= miny) & (np.minimum(p0[:, 1], p1[:, 1]) <= maxy)
            )
            bsel = zsel[bbox_cand]
            if len(bsel) == 0:
                continue
            segs = shapely.linestrings(np.stack((src_xyz[bsel, :2], dst_xyz[bsel, :2]), axis=1))
            hit = shapely.intersects(segs, infl.poly)
            eb[bsel[hit]] = True
        cache[cache_key] = eb
        while len(cache) > ZONE_EDGE_MASK_CACHE_MAX_ENTRIES:
            cache.popitem(last=False)
        edge_blocked.append(eb)
    return tuple(edge_blocked)


def zone_soft_penalties_for_tile_native(
    provider: ResidentTileProvider,
    inputs: TileNativeKernelInputs,
    infl_zones: Sequence,
    *,
    guard_m: float,
    multiplier: float,
) -> np.ndarray:
    """A* icin sorgu-yerel, yumusak NFZ maliyet katmani.

    Bu fonksiyon *yalnizca* calisan aramanin RAM'deki tile katsayilarini
    uretir. CSRStore'daki ``weights`` dizileri degistirilmez. Zone'un kendisi
    ``zone_masks_for_tile_native`` tarafindan hala hard-block oldugu icin,
    bu katman rota emniyetini gevsetmez; sadece aramayi NFZ cevresinde gereksiz
    dallanmaktan uzaklastirmayi dener.
    """
    n_tiles = len(inputs.coords)
    out = np.zeros(n_tiles, dtype=np.float32)
    if not infl_zones or guard_m <= 0.0 or multiplier <= 0.0:
        return out

    sig_src = b"|".join(
        z.poly.wkb + repr((z.zone.zmin, z.zone.zmax)).encode("ascii")
        for z in infl_zones
    )
    zone_sig = hashlib.blake2b(sig_src, digest_size=16).digest()
    cache = getattr(provider, "_zone_soft_tile_penalty_cache", None)
    if cache is None:
        cache = OrderedDict()
        provider._zone_soft_tile_penalty_cache = cache

    # Buffer bir kez olusturulur; tile basina buffer() cagrisi buyuk
    # polygonlarda gereksiz yere baskin maliyet olusturur.
    soft_polys = [z.poly.buffer(guard_m) for z in infl_zones]
    tile_m = float(provider.meta["tile_size_m"])
    ox, oy = float(provider.meta["origin_x"]), float(provider.meta["origin_y"])
    for ordv in range(n_tiles):
        tx, ty = int(inputs.coords[ordv, 0]), int(inputs.coords[ordv, 1])
        cache_key = (tx, ty, zone_sig, float(guard_m), float(multiplier))
        cached = cache.get(cache_key)
        if cached is None:
            # Kaynak tile'dan komsu tile'a giden edge'ler de dahil olsun diye
            # ayni halo siniri kullanilir.
            halo = box(
                ox + (tx - 1) * tile_m, oy + (ty - 1) * tile_m,
                ox + (tx + 2) * tile_m, oy + (ty + 2) * tile_m,
            )
            cached = np.float32(multiplier if any(poly.intersects(halo) for poly in soft_polys) else 0.0)
            cache[cache_key] = cached
            while len(cache) > ZONE_SOFT_PENALTY_CACHE_MAX_ENTRIES:
                cache.popitem(last=False)
        else:
            cache.move_to_end(cache_key)
        out[ordv] = cached
    return out


def guide_corridor_node_mask(
    provider: ResidentTileProvider,
    inputs: TileNativeKernelInputs,
    guide_points_xy: Sequence[Sequence[float]] | None,
    half_width_m: float | None,
) -> np.ndarray | None:
    """Kaba NFZ bypass kılavuzunun dışındaki düğümleri geçici kapat.

    Bu sadece seçilmiş tile'ların RAM'deki node maskesidir; resident CSR'a
    yazılmaz. İki noktalı normal rota veya geçersiz bir genişlikte ``None``
    döner. Kılavuz üç ya da daha fazla noktadaysa A*'nın büyük NFZ'nin öteki
    tarafını gereksizce taramasını önler.
    """
    if guide_points_xy is None or half_width_m is None or half_width_m <= 0.0:
        return None
    guide = np.asarray(guide_points_xy, dtype=np.float64)
    if guide.ndim != 2 or guide.shape[0] <= 2 or guide.shape[1] < 2:
        return None
    guide = guide[:, :2]
    seg_start = guide[:-1]
    seg_delta = guide[1:] - seg_start
    seg_len_sq = np.einsum("ij,ij->i", seg_delta, seg_delta)
    if not np.all(seg_len_sq > 1e-9):
        return None

    n_real = int(inputs.node_offsets[-1])
    blocked = np.zeros(n_real, dtype=np.bool_)
    spacing = float(provider.meta["grid_spacing_m"])
    ox, oy = float(provider.meta["origin_x"]), float(provider.meta["origin_y"])
    limit_sq = float(half_width_m) ** 2
    for ordv in range(len(inputs.coords)):
        keys = inputs.keys[ordv]
        if len(keys) == 0:
            continue
        xy = np.column_stack((
            ox + keys[:, 0].astype(np.float64) * spacing,
            oy + keys[:, 1].astype(np.float64) * spacing,
        ))
        nearest_sq = np.full(len(xy), np.inf, dtype=np.float64)
        for p0, delta, length_sq in zip(seg_start, seg_delta, seg_len_sq):
            rel = xy - p0
            t = np.clip((rel @ delta) / length_sq, 0.0, 1.0)
            diff = rel - t[:, None] * delta
            nearest_sq = np.minimum(nearest_sq, np.einsum("ij,ij->i", diff, diff))
        base, end = int(inputs.node_offsets[ordv]), int(inputs.node_offsets[ordv + 1])
        blocked[base:end] = nearest_sq > limit_sq
    return blocked


def macro_cell_node_mask(
    inputs: TileNativeKernelInputs,
    macro_cell_ids: Sequence[Sequence[int]] | None,
    macro_cell_step: int | None,
    halo_cells: int = 1,
) -> np.ndarray | None:
    """Macro profil zincirinin hucre-uyelik maskesi.

    ``guide_corridor_node_mask`` her node icin kilavuzun TUM segmentlerine
    mesafe hesaplar (O(node x segment)); 100+ hucrelik macro zincirlerinde bu
    saniyeler suruyor. Burada node -> macro hucre kimligi tek bolme ile
    (O(node)) cikarilir ve kucuk bir 2B izin-gridine (hucre + halo) karsi
    vektorel olarak test edilir; segment donguse hic girilmez.
    """
    if not macro_cell_ids or not macro_cell_step or macro_cell_step <= 0:
        return None
    cells = np.asarray(macro_cell_ids, dtype=np.int64)
    if cells.ndim != 2 or cells.shape[0] == 0:
        return None
    halo = max(0, int(halo_cells))
    min_x, min_y = int(cells[:, 0].min()) - halo, int(cells[:, 1].min()) - halo
    max_x, max_y = int(cells[:, 0].max()) + halo, int(cells[:, 1].max()) + halo
    w, h = max_x - min_x + 1, max_y - min_y + 1
    allowed = np.zeros((w, h), dtype=np.bool_)
    allowed[cells[:, 0] - min_x, cells[:, 1] - min_y] = True
    if halo:
        dilated = allowed.copy()
        for dx in range(-halo, halo + 1):
            for dy in range(-halo, halo + 1):
                if dx == 0 and dy == 0:
                    continue
                dx0, dx1 = max(0, dx), w + min(0, dx)
                dy0, dy1 = max(0, dy), h + min(0, dy)
                sx0, sx1 = max(0, -dx), w + min(0, -dx)
                sy0, sy1 = max(0, -dy), h + min(0, -dy)
                dilated[dx0:dx1, dy0:dy1] |= allowed[sx0:sx1, sy0:sy1]
        allowed = dilated

    step = int(macro_cell_step)
    n_real = int(inputs.node_offsets[-1])
    blocked = np.ones(n_real, dtype=np.bool_)
    for ordv in range(len(inputs.coords)):
        keys = inputs.keys[ordv]
        if len(keys) == 0:
            continue
        base, end = int(inputs.node_offsets[ordv]), int(inputs.node_offsets[ordv + 1])
        cx = keys[:, 0].astype(np.int64) // step - min_x
        cy = keys[:, 1].astype(np.int64) // step - min_y
        in_bounds = (cx >= 0) & (cx < w) & (cy >= 0) & (cy < h)
        node_allowed = np.zeros(len(keys), dtype=np.bool_)
        idx = np.nonzero(in_bounds)[0]
        if len(idx):
            node_allowed[idx] = allowed[cx[idx], cy[idx]]
        blocked[base:end] = ~node_allowed
    return blocked


class TileEndpointIndex:
    """Yalniz endpoint'e yakin karolarda lazy cKDTree tutan dusuk-RAM indeks.

    50 km'lik karo boyutunda, endpoint'in bulundugu karonun 3x3 komsulugu
    global en-yakin adaylari kapsar. Her tile tree'si ilk kullanımda kurulur
    ve sinirli LRU'da tutulur; 31M-node tek bir KDTree olusturulmaz.
    """

    def __init__(self, provider: ResidentTileProvider, cfg=None, max_cached_tiles: int = 16):
        if max_cached_tiles <= 0:
            raise ValueError("max_cached_tiles pozitif olmali")
        self.provider = provider
        if cfg is None:
            from .config import PlannerConfig
            cfg = PlannerConfig()
        self.cfg = cfg
        self.max_cached_tiles = int(max_cached_tiles)
        self._cache: OrderedDict[tuple[int, int], tuple[cKDTree, np.ndarray]] = OrderedDict()

    def _tree(self, coord: tuple[int, int]) -> tuple[cKDTree, np.ndarray] | None:
        cached = self._cache.get(coord)
        if cached is not None:
            self._cache.move_to_end(coord)
            return cached
        tile = self.provider._tile(coord)
        if tile is None or len(tile["keys"]) == 0:
            return None
        keys = tile["keys"]
        layers = np.asarray(self.provider.meta["alt_layers_m"], dtype=np.float64)
        xyz = np.column_stack((
            float(self.provider.meta["origin_x"]) + keys[:, 0].astype(np.float64) * float(self.provider.meta["grid_spacing_m"]),
            float(self.provider.meta["origin_y"]) + keys[:, 1].astype(np.float64) * float(self.provider.meta["grid_spacing_m"]),
            layers[keys[:, 2]],
        ))
        scaled = xyz.copy()
        scaled[:, 2] *= _z_scale(self.cfg)
        entry = (cKDTree(scaled), keys)
        self._cache[coord] = entry
        while len(self._cache) > self.max_cached_tiles:
            self._cache.popitem(last=False)
        return entry

    def query(self, point: np.ndarray, k: int = 12) -> list[tuple[TileNode, float]]:
        """`point`'e en yakin k adayi doner; sadece 3x3 komsu tile'in agaclarina bakar
        (global tek KDTree kurmadan endpoint attachment icin yeterli lokal arama)."""
        if k <= 0:
            return []
        point = np.asarray(point, dtype=np.float64)
        meta = self.provider.meta
        tx = math.floor((point[0] - float(meta["origin_x"])) / float(meta["tile_size_m"]))
        ty = math.floor((point[1] - float(meta["origin_y"])) / float(meta["tile_size_m"]))
        scaled = point.copy()
        scaled[2] *= _z_scale(self.cfg)
        candidates: list[tuple[TileNode, float]] = []
        for cx in range(tx - 1, tx + 2):
            for cy in range(ty - 1, ty + 2):
                entry = self._tree((cx, cy))
                if entry is None:
                    continue
                tree, keys = entry
                distances, local = tree.query(scaled, k=min(k, len(keys)))
                for distance, node_local in zip(np.atleast_1d(distances), np.atleast_1d(local)):
                    candidates.append(((cx, cy, int(node_local)), float(distance)))
        candidates.sort(key=lambda item: (item[1], item[0]))
        return candidates[:k]


class TileNativeAStar:
    """Resident tile-local CSR uzerinde merge etmeden A* prototipi.

    Bu cekirdek statik node->node aramasini yapar. Endpoint attachment ve zone
    maskeleri sonraki entegrasyon katmaninda ayni `TileNode` kimligi uzerinden
    baglanacaktir; bu sinifin kabul hedefi once maliyet/yol esdegerligidir.
    """

    def __init__(
        self,
        provider: ResidentTileProvider,
        cfg,
        *,
        allowed_tiles: Iterable[tuple[int, int]] | None = None,
        max_expanded: int | None = None,
    ):
        if provider.c_shaped_cost_per_m is None:
            raise ValueError("tile-native A* icin dogrulanmis c_shaped sidecar gerekli")
        self.provider = provider
        self.cfg = cfg
        self.layers = np.asarray(provider.meta["alt_layers_m"], dtype=np.float64)
        self.spacing = float(provider.meta["grid_spacing_m"])
        self.ox, self.oy = float(provider.meta["origin_x"]), float(provider.meta["origin_y"])
        self.allowed_tiles = (
            frozenset((int(tx), int(ty)) for tx, ty in allowed_tiles)
            if allowed_tiles is not None else None
        )
        if max_expanded is not None and max_expanded <= 0:
            raise ValueError("max_expanded pozitif olmali")
        self.max_expanded = max_expanded

    def xyz(self, node: TileNode) -> np.ndarray:
        """`TileNode` (tx, ty, local_id) icin metrik (x, y, z) koordinatini lattice'ten cozer."""
        tx, ty, local = node
        key = self.provider._tile((tx, ty))["keys"][local]
        return np.array((self.ox + key[0] * self.spacing, self.oy + key[1] * self.spacing, self.layers[key[2]]), dtype=np.float64)

    def neighbors(self, node: TileNode):
        """Bir `TileNode`nin tile-yerel CSR'daki komsularini (kendi karosunda veya
        3x3 komsulukta) `allowed_tiles` kisitina uyanlar arasindan uretir."""
        tx, ty, local_node = node
        tile = self.provider._tile((tx, ty))
        start, end = int(tile["indptr"][local_node]), int(tile["indptr"][local_node + 1])
        packed = tile["target_tile_code_packed"]
        for edge in range(start, end):
            byte = int(packed[edge // 2])
            code = (byte >> 4) & 0x0F if edge & 1 else byte & 0x0F
            target_local = int(tile["target_local"][edge])
            if code == int(_MISSING_CODE) or target_local < 0:
                continue
            dtx, dty = code % 3 - 1, code // 3 - 1
            target_coord = (tx + dtx, ty + dty)
            if self.allowed_tiles is not None and target_coord not in self.allowed_tiles:
                continue
            target_tile = self.provider._tile(target_coord)
            if target_tile is None or target_local >= len(target_tile["keys"]):
                continue
            yield (target_coord[0], target_coord[1], target_local), float(tile["weights"][edge])

    def _heuristic(self, node: TileNode, goal_xyz: np.ndarray) -> float:
        point = self.xyz(node)
        base = float(heuristic(point, goal_xyz, self.cfg))
        dz = float(goal_xyz[2] - point[2])
        potential = self.cfg.weight_n * dz if dz > 0 else self.cfg.descent_credit_eta * self.cfg.weight_n * dz
        shaped = self.provider.c_shaped_cost_per_m * float(np.linalg.norm(point - goal_xyz)) + potential
        return max(base, shaped, 0.0)

    def search(self, start: TileNode, goal: TileNode) -> tuple[list[TileNode], float, int]:
        """Saf-Python tile-native A* (Numba oncesi referans/kabul-testi implementasyonu).

        `_tile_native_kernel`'in derlenmis hizli yolu bu fonksiyonun
        semantik esdegeridir; kabul testleri ikisinin ayni maliyeti
        uretmesini dogrular. Bu yavas ama okunabilir yol, cekirdegin
        dogrulugunu izole test etmek icindir.
        """
        if self.allowed_tiles is not None and ({start[:2], goal[:2]} - self.allowed_tiles):
            raise ValueError("start/goal allowed_tiles disinda")
        goal_xyz = self.xyz(goal)
        g: dict[TileNode, float] = {start: 0.0}
        parent: dict[TileNode, TileNode] = {}
        closed: set[TileNode] = set()
        counter = 0
        heap: list[tuple[float, float, int, TileNode]] = [(self._heuristic(start, goal_xyz), 0.0, counter, start)]
        expanded = 0
        while heap:
            _, _, _, node = heapq.heappop(heap)
            if node in closed:
                continue
            closed.add(node)
            expanded += 1
            if self.max_expanded is not None and expanded > self.max_expanded:
                raise RuntimeError(f"tile-native A* expansion butcesini asti ({self.max_expanded})")
            if node == goal:
                path = [node]
                while node in parent:
                    node = parent[node]
                    path.append(node)
                path.reverse()
                return path, g[goal], expanded
            current = g[node]
            for target, weight in self.neighbors(node):
                if target in closed:
                    continue
                candidate = current + weight
                if candidate < g.get(target, np.inf) - 1e-12:
                    g[target] = candidate
                    parent[target] = node
                    counter += 1
                    heapq.heappush(heap, (candidate + self._heuristic(target, goal_xyz), -candidate, counter, target))
        raise RuntimeError("tile-native A* hedefe ulasamadi")


# ── Derlenmis (Numba) tile-native cekirdek — v4 3.1.3 madde 1'in devami ──
# Saf Python cekirdek gate'te elendi (7,349 exp/sn). Bu kernel ayni gezinmeyi
# JIT'li yapar: global CSR cikti dizisi YOK, karo dilimleri typed.List ile
# girer, dugum kimligi kompakt global id (node_offsets[ordinal]+local) olarak
# yalniz ARAMA DURUMU dizilerinde kullanilir. Heap/tie-break semantigi merged
# kernel ile birebir: (f, -g, counter).
try:
    from numba import njit as _rt_njit
    from numba.typed import List as _NumbaList

    _NUMBA_RT = True
except Exception:  # numba yoksa compiled yol kullanilamaz; caller kontrol eder
    _NUMBA_RT = False

if _NUMBA_RT:
    from .search import _heap_push as _hpush, _heap_pop as _hpop

    @_rt_njit(cache=True, inline="always")
    def _tn_lazy_h(H, gid, ordv, local, keys_l, ox, oy, spacing, layers,
                   gx, gy, gz, e_min, c_sh, W, eta,
                   use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale, n_real):
        h = H[gid]
        if not np.isnan(h):
            return h
        if gid >= n_real:
            return H[gid]  # sanal uc: caller onceden doldurdu (asla NaN degil)
        k0 = keys_l[ordv][local, 0]
        k1 = keys_l[ordv][local, 1]
        skypath = keys_l[ordv][local, 2]
        dx = gx - (ox + k0 * spacing)
        dy = gy - (oy + k1 * spacing)
        dz = gz - layers[skypath]
        d = np.sqrt(dx * dx + dy * dy + dz * dz)
        pot = W * dz if dz > 0.0 else eta * W * dz
        h = e_min * d + pot
        if np.isfinite(c_sh):
            h2 = c_sh * d + pot
            if h2 > h:
                h = h2
        if use_alt:
            cg = alt_gids[gid]
            if cg >= 0:
                for j in range(alt_sel.shape[0]):
                    k = alt_sel[j]
                    dlu = np.float64(alt_table[cg, k])
                    if alt_scale > 0.0:
                        if dlu >= 65535.0:  # uint16 +inf sentinel
                            continue
                        dlu = dlu * alt_scale
                    if np.isfinite(dlu):
                        hb = alt_A[j] - dlu
                        if hb > h:
                            h = hb
        if h < 0.0:
            h = 0.0
        H[gid] = h
        return h

    @_rt_njit(cache=True)
    def _tile_native_kernel(coords, lookup, tx0, ty0, node_offsets,
                            keys_l, indptr_l, local_l, codes_l, weights_l,
                            ex_indptr, ex_idx, ex_w, H,
                            start_gid, goal_gid,
                            ox, oy, spacing, layers,
                            gx, gy, gz, e_min, c_sh, W, eta, max_expanded,
                            use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale,
                            node_blocked, edge_blocked_l, tile_penalty, epsilon):
        n_real = node_offsets[-1]
        ntot = H.shape[0]  # n_real + sanal uclar (H caller'dan gelir; sanallar dolu)
        g = np.full(ntot, np.inf)
        parent = np.full(ntot, -1, np.int64)
        closed = np.zeros(ntot, np.bool_)
        cap = 4096
        hf = np.empty(cap)
        hg = np.empty(cap)
        hc = np.empty(cap, np.int64)
        hv = np.empty(cap, np.int64)
        size = 0
        counter = 0
        expanded = 0
        lx = lookup.shape[0]
        ly = lookup.shape[1]
        g[start_gid] = 0.0
        if start_gid < n_real:
            s_ord = np.searchsorted(node_offsets, start_gid, side="right") - 1
            s_loc = start_gid - node_offsets[s_ord]
        else:
            s_ord = 0
            s_loc = 0
        size = _hpush(hf, hg, hc, hv, size,
                      epsilon * _tn_lazy_h(H, start_gid, s_ord, s_loc, keys_l, ox, oy, spacing,
                                 layers, gx, gy, gz, e_min, c_sh, W, eta,
                                 use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale, n_real),
                      0.0, counter, start_gid)
        counter += 1
        while size > 0:
            u, size = _hpop(hf, hg, hc, hv, size)
            if closed[u]:
                continue
            closed[u] = True
            expanded += 1
            if max_expanded > 0 and expanded > max_expanded:
                return parent, np.inf, expanded, -2
            if u == goal_gid:
                return parent, g[u], expanded, 1
            gu = g[u]
            # sanal uc kenarlari (attach) — merged kernel'deki extra-edge esdegeri
            for k in range(ex_indptr[u], ex_indptr[u + 1]):
                v = ex_idx[k]
                if closed[v] or node_blocked[v]:
                    continue
                ngv = gu + ex_w[k]
                if ngv < g[v] - 1e-12:
                    g[v] = ngv
                    parent[v] = u
                    if v < n_real:
                        v_ord = np.searchsorted(node_offsets, v, side="right") - 1
                        v_loc = v - node_offsets[v_ord]
                    else:
                        v_ord = 0
                        v_loc = 0
                    h_v = _tn_lazy_h(H, v, v_ord, v_loc, keys_l, ox, oy, spacing,
                                     layers, gx, gy, gz, e_min, c_sh, W, eta,
                                     use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale, n_real)
                    if size + 4 > cap:
                        new_cap = cap * 2
                        nhf = np.empty(new_cap); nhf[:size] = hf[:size]; hf = nhf
                        nhg = np.empty(new_cap); nhg[:size] = hg[:size]; hg = nhg
                        nhc = np.empty(new_cap, np.int64); nhc[:size] = hc[:size]; hc = nhc
                        nhv = np.empty(new_cap, np.int64); nhv[:size] = hv[:size]; hv = nhv
                        cap = new_cap
                    size = _hpush(hf, hg, hc, hv, size, ngv + epsilon * h_v, -ngv, counter, v)
                    counter += 1
            if u >= n_real:
                continue  # sanal ucun statik komsulugu yok
            ordv = np.searchsorted(node_offsets, u, side="right") - 1
            local = u - node_offsets[ordv]
            indptr = indptr_l[ordv]
            s = np.int64(indptr[local])
            e = np.int64(indptr[local + 1])
            need = size + (e - s) + 8
            if need > cap:
                new_cap = cap * 2
                while new_cap < need:
                    new_cap *= 2
                nhf = np.empty(new_cap); nhf[:size] = hf[:size]; hf = nhf
                nhg = np.empty(new_cap); nhg[:size] = hg[:size]; hg = nhg
                nhc = np.empty(new_cap, np.int64); nhc[:size] = hc[:size]; hc = nhc
                nhv = np.empty(new_cap, np.int64); nhv[:size] = hv[:size]; hv = nhv
                cap = new_cap
            gu = g[u]
            codes = codes_l[ordv]
            locals_ = local_l[ordv]
            ws = weights_l[ordv]
            eb = edge_blocked_l[ordv]
            ctx = coords[ordv, 0]
            cty = coords[ordv, 1]
            for eidx in range(s, e):
                byte = codes[eidx >> 1]
                code = (byte >> 4) & 0x0F if (eidx & 1) else byte & 0x0F
                if code == 15:
                    continue
                if eb[eidx]:
                    continue
                tl = locals_[eidx]
                if tl < 0:
                    continue
                ix = ctx + code % 3 - 1 - tx0
                iy = cty + code // 3 - 1 - ty0
                if ix < 0 or ix >= lx or iy < 0 or iy >= ly:
                    continue
                nord = lookup[ix, iy]
                if nord < 0:
                    continue
                v = node_offsets[nord] + tl
                if closed[v] or node_blocked[v]:
                    continue
                # tile_penalty yalnizca bu plan isteginin gecici RAM overlay'i;
                # statik CSR weights dizisine asla yazilmaz.
                ng = gu + np.float64(ws[eidx]) * (1.0 + np.float64(tile_penalty[ordv]))
                if ng < g[v] - 1e-12:
                    g[v] = ng
                    parent[v] = u
                    h_v = _tn_lazy_h(H, v, nord, tl, keys_l, ox, oy, spacing,
                                     layers, gx, gy, gz, e_min, c_sh, W, eta,
                                     use_alt, alt_table, alt_gids, alt_A, alt_sel, alt_scale, n_real)
                    size = _hpush(hf, hg, hc, hv, size, ng + epsilon * h_v, -ng, counter, v)
                    counter += 1
        return parent, np.inf, expanded, 0


if _NUMBA_RT:
    @_rt_njit(cache=True)
    def _tile_native_dijkstra_all(coords, lookup, tx0, ty0, node_offsets,
                                  indptr_l, local_l, codes_l, weights_l,
                                  start_gid):
        """Tek kaynaktan TUM dugumlere Dijkstra (heuristic yok, erken cikis yok).
        ALT landmark tablosu uretimi icin: donen g dizisi ulke grafinda kesin
        en-dusuk maliyetlerdir. float64 biriktirir; caller float32'ye AASAGI
        yuvarlayarak (nextafter(-inf)) kaydeder ki tablo her zaman ALT SINIR kalsin."""
        ntot = node_offsets[-1]
        g = np.full(ntot, np.inf)
        closed = np.zeros(ntot, np.bool_)
        cap = 1 << 16
        hf = np.empty(cap)
        hg = np.empty(cap)
        hc = np.empty(cap, np.int64)
        hv = np.empty(cap, np.int64)
        size = 0
        counter = 0
        lx = lookup.shape[0]
        ly = lookup.shape[1]
        g[start_gid] = 0.0
        size = _hpush(hf, hg, hc, hv, size, 0.0, 0.0, counter, start_gid)
        counter += 1
        while size > 0:
            u, size = _hpop(hf, hg, hc, hv, size)
            if closed[u]:
                continue
            closed[u] = True
            ordv = np.searchsorted(node_offsets, u, side="right") - 1
            local = u - node_offsets[ordv]
            indptr = indptr_l[ordv]
            s = np.int64(indptr[local])
            e = np.int64(indptr[local + 1])
            need = size + (e - s) + 8
            if need > cap:
                new_cap = cap * 2
                while new_cap < need:
                    new_cap *= 2
                nhf = np.empty(new_cap); nhf[:size] = hf[:size]; hf = nhf
                nhg = np.empty(new_cap); nhg[:size] = hg[:size]; hg = nhg
                nhc = np.empty(new_cap, np.int64); nhc[:size] = hc[:size]; hc = nhc
                nhv = np.empty(new_cap, np.int64); nhv[:size] = hv[:size]; hv = nhv
                cap = new_cap
            gu = g[u]
            codes = codes_l[ordv]
            locals_ = local_l[ordv]
            ws = weights_l[ordv]
            ctx = coords[ordv, 0]
            cty = coords[ordv, 1]
            for eidx in range(s, e):
                byte = codes[eidx >> 1]
                code = (byte >> 4) & 0x0F if (eidx & 1) else byte & 0x0F
                if code == 15:
                    continue
                tl = locals_[eidx]
                if tl < 0:
                    continue
                ix = ctx + code % 3 - 1 - tx0
                iy = cty + code // 3 - 1 - ty0
                if ix < 0 or ix >= lx or iy < 0 or iy >= ly:
                    continue
                nord = lookup[ix, iy]
                if nord < 0:
                    continue
                v = node_offsets[nord] + tl
                if closed[v]:
                    continue
                ng = gu + np.float64(ws[eidx])
                if ng < g[v] - 1e-12:
                    g[v] = ng
                    size = _hpush(hf, hg, hc, hv, size, ng, 0.0, counter, v)
                    counter += 1
        return g


def tile_native_dijkstra_all(provider: ResidentTileProvider, start: TileNode) -> tuple[np.ndarray, "TileNativeKernelInputs"]:
    """Ulke grafinin TAMAMINDA tek-kaynak Dijkstra (ALT tablo uretimi)."""
    if not _NUMBA_RT:
        raise RuntimeError("numba yok")
    coords = [
        tuple(int(v) for v in key.split(","))
        for key in provider.manifest["tiles"].keys()
    ]
    inputs = tile_native_kernel_inputs(provider, coords)
    ord_of = {tuple(c): i for i, c in enumerate(inputs.coords.tolist())}
    o = ord_of[(int(start[0]), int(start[1]))]
    start_gid = int(inputs.node_offsets[o]) + int(start[2])

    def as_list(arrays, dtype):
        lst = _NumbaList()
        for a in arrays:
            lst.append(np.ascontiguousarray(a).view(np.ndarray).astype(dtype, copy=False))
        return lst

    g = _tile_native_dijkstra_all(
        np.ascontiguousarray(inputs.coords, np.int64),
        np.ascontiguousarray(inputs.lookup, np.int64),
        int(inputs.origin_tx), int(inputs.origin_ty),
        np.ascontiguousarray(inputs.node_offsets, np.int64),
        as_list(inputs.indptr, np.int64),
        as_list(inputs.target_local, np.int32),
        as_list(inputs.target_codes, np.uint8),
        as_list(inputs.weights, np.float32),
        start_gid,
    )
    return g, inputs


def tile_native_search_compiled(
    provider: ResidentTileProvider,
    cfg,
    coords: Iterable[tuple[int, int]],
    start: TileNode | int,
    goal: TileNode | int,
    *,
    max_expanded: int | None = None,
    extra_edges: dict[int, list[tuple[int, float]]] | None = None,
    virtual_h: dict[int, float] | None = None,
    n_virtual: int = 0,
    alt_ctx: tuple | None = None,
    goal_xyz: np.ndarray | None = None,
    zones: Sequence | None = None,
    guide_points_xy: Sequence[Sequence[float]] | None = None,
    guide_half_width_m: float | None = None,
    macro_cell_ids: Sequence[Sequence[int]] | None = None,
    macro_cell_step: int | None = None,
    macro_cell_halo: int = 1,
    epsilon: float = 1.0,
) -> tuple[list[int], float, int, "TileNativeKernelInputs"]:
    """Derlenmis tile-native A*: merge'siz, allowed_tiles = verilen coords.

    start/goal TileNode YA DA koridor-kompakt gid (sanal uclar icin
    n_real <= gid < n_real+n_virtual). extra_edges/virtual_h merged astar'in
    attach sozlesmesiyle ayni (id'ler koridor-kompakt uzayda). alt_ctx:
    (table, gids, A, sel, scale) — merged'dekiyle ayni disk-ALT baglami.
    zones: aktif InflatedZone listesi (bkz. ZoneMaskManager.active_zones) —
    verilirse tile-yerel kenarlar zone_masks_for_tile_native ile maskelenir
    (S3-Lite artik zone'lu gorevlerde de calisir).
    epsilon: heuristic carpani (varsayilan 1.0 = admissible, optimal rota
    garantisi belge §5 geregi korunur). epsilon > 1 "weighted A*" — daha az
    node genisletir (daha hizli) ama rota artik optimal OLMAYABILIR (en fazla
    ~epsilon kati pahali); guvenlik invariantlarini ETKILEMEZ (raw-path-gate/
    final-validation her zaman aynen calisir), sadece enerji-maliyet
    optimalligini. Deneysel/opt-in — varsayilan davranisi degistirmez.
    macro_cell_ids verilirse node maskesi guide_corridor_node_mask (segment
    mesafesi) yerine macro_cell_node_mask (hucre uyeligi, O(node)) ile
    hesaplanir; ikisi ayni cagrida birlikte kullanilmaz.
    Donus (path GID listesi, maliyet, expanded, inputs).
    """
    if not _NUMBA_RT:
        raise RuntimeError("numba yok — compiled tile-native cekirdek kullanilamaz")
    if provider.c_shaped_cost_per_m is None:
        raise ValueError("compiled tile-native A* icin c_shaped sidecar gerekli")
    from .energy import e_min_per_m

    inputs = tile_native_kernel_inputs(provider, coords)
    ord_of = {tuple(c): i for i, c in enumerate(inputs.coords.tolist())}
    n_real = int(inputs.node_offsets[-1])
    ntot = n_real + int(n_virtual)

    def gid(node) -> int:
        if isinstance(node, (int, np.integer)):
            return int(node)
        o = ord_of[(int(node[0]), int(node[1]))]
        return int(inputs.node_offsets[o]) + int(node[2])

    start_gid, goal_gid = gid(start), gid(goal)

    def as_list(arrays, dtype):
        lst = _NumbaList()
        for a in arrays:
            lst.append(np.ascontiguousarray(a).view(np.ndarray).astype(dtype, copy=False))
        return lst

    layers = np.asarray(provider.meta["alt_layers_m"], np.float64)
    spacing = float(provider.meta["grid_spacing_m"])
    ox, oy = float(provider.meta["origin_x"]), float(provider.meta["origin_y"])
    # goal xyz: sanal goal'de (int gid) caller METRIK koordinati goal_xyz ile
    # verir; gercek dugumde lattice'ten hesaplanir.
    if goal_xyz is not None:
        gx, gy, gz = (float(v) for v in goal_xyz)
    elif isinstance(goal, (int, np.integer)):
        raise ValueError("sanal goal (gid) icin goal_xyz zorunlu")
    else:
        goal_key = provider._tile((int(goal[0]), int(goal[1])))["keys"][int(goal[2])]
        gx = ox + float(goal_key[0]) * spacing
        gy = oy + float(goal_key[1]) * spacing
        gz = float(layers[int(goal_key[2])])

    # sanal uc kenarlari + H on-dolumu
    H = np.full(ntot, np.nan)
    for u, hval in (virtual_h or {}).items():
        H[int(u)] = float(hval)
    ex_indptr = np.zeros(ntot + 1, np.int64)
    for u, lst in (extra_edges or {}).items():
        ex_indptr[int(u) + 1] = len(lst)
    np.cumsum(ex_indptr, out=ex_indptr)
    k_total = int(ex_indptr[-1])
    ex_idx = np.empty(k_total, np.int64)
    ex_w = np.empty(k_total, np.float64)
    for u, lst in (extra_edges or {}).items():
        o = int(ex_indptr[int(u)])
        for j, (v, w) in enumerate(lst):
            ex_idx[o + j] = int(v)
            ex_w[o + j] = float(w)

    if alt_ctx is not None:
        alt_table, alt_gids, alt_A, alt_sel, alt_scale = alt_ctx
        use_alt = True
    else:
        alt_table = np.zeros((1, 1), np.float32)
        alt_gids = np.full(1, -1, np.int64)
        alt_A = np.zeros(0, np.float64)
        alt_sel = np.zeros(0, np.int64)
        alt_scale = 0.0
        use_alt = False

    profile_t0 = time.perf_counter()
    node_blocked = np.zeros(ntot, dtype=np.bool_)
    # Mission-ozel tavan (bkz. PlannerService.plan#mission_ceiling_m): cfg
    # her sorguda TAZE gelir (asla saklanmaz), ceiling_m aircraft tavaninin
    # ALTINDAYSA o katmanin ustundeki gercek dugumler bu sorgu icin maskelenir.
    # Sanal uc dugumleri (gid >= n_real) BURADA elenmez — start/goal irtifasi
    # caller'da (PlannerService.plan) zaten kontrol edildi.
    if float(cfg.ceiling_m) < float(layers.max()) - 1e-9:
        for ordv in range(len(inputs.keys)):
            layer_idx = inputs.keys[ordv][:, 2]
            too_high = layers[layer_idx] > cfg.ceiling_m + 1e-9
            if np.any(too_high):
                base = int(inputs.node_offsets[ordv])
                node_blocked[base:base + len(layer_idx)] |= too_high
    if macro_cell_ids is not None:
        guide_blocked = macro_cell_node_mask(
            inputs, macro_cell_ids, macro_cell_step, macro_cell_halo,
        )
    else:
        guide_blocked = guide_corridor_node_mask(
            provider, inputs, guide_points_xy, guide_half_width_m,
        )
    if guide_blocked is not None:
        node_blocked[:n_real] |= guide_blocked
    guide_mask_s = time.perf_counter() - profile_t0
    profile_t0 = time.perf_counter()
    edge_blocked = zone_masks_for_tile_native(
        provider, inputs, zones or (), guide_node_blocked=guide_blocked,
    )
    edge_mask_s = time.perf_counter() - profile_t0
    profile_t0 = time.perf_counter()
    tile_penalty = zone_soft_penalties_for_tile_native(
        provider, inputs, zones or (),
        guard_m=float(cfg.nfz_soft_guard_m),
        multiplier=float(cfg.nfz_soft_cost_multiplier),
    )
    soft_overlay_s = time.perf_counter() - profile_t0

    parent, cost, expanded, found = _tile_native_kernel(
        np.ascontiguousarray(inputs.coords, np.int64),
        np.ascontiguousarray(inputs.lookup, np.int64),
        int(inputs.origin_tx), int(inputs.origin_ty),
        np.ascontiguousarray(inputs.node_offsets, np.int64),
        as_list(inputs.keys, np.int32),
        as_list(inputs.indptr, np.int64),
        as_list(inputs.target_local, np.int32),
        as_list(inputs.target_codes, np.uint8),
        as_list(inputs.weights, np.float32),
        ex_indptr, ex_idx, ex_w, H,
        start_gid, goal_gid,
        ox, oy, spacing, layers,
        gx, gy, gz,
        float(e_min_per_m(cfg)), float(provider.c_shaped_cost_per_m),
        float(cfg.weight_n), float(cfg.descent_credit_eta),
        int(max_expanded) if max_expanded else 0,
        use_alt, alt_table, alt_gids, alt_A, alt_sel, float(alt_scale),
        node_blocked, as_list(edge_blocked, np.bool_),
        np.ascontiguousarray(tile_penalty, np.float32),
        float(epsilon),
    )
    provider._last_tile_native_profile = {
        "guide_mask_s": round(guide_mask_s, 4),
        "edge_mask_s": round(edge_mask_s, 4),
        "soft_overlay_s": round(soft_overlay_s, 4),
    }
    if found == -2:
        raise RuntimeError(f"tile-native A* expansion butcesini asti ({max_expanded})")
    if found != 1:
        raise RuntimeError("tile-native A* hedefe ulasamadi")

    path_g = [goal_gid]
    u = path_g[0]
    while parent[u] >= 0:
        u = int(parent[u])
        path_g.append(u)
    path_g.reverse()
    return path_g, float(cost), int(expanded), inputs
