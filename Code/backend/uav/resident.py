"""R0 packed resident binary icin demo TileProvider.

`ResidentTileProvider` static tile dizilerini tek bir memory-map'ten okur. Mevcut
`PlannerService` sozlesmesini korumak icin secilmis karolari gecici bir
`GridGraph`ta birlestirir. Bu nedenle sinif bir **demo/S3-kopru**dur: R0
artifact'inin rota zinciriyle uyumunu gosterir, fakat henuz tile-native A*'in
nihai 16 GiB runtime'i degildir.
"""
from __future__ import annotations

import json
import heapq
import math
from collections import OrderedDict
from pathlib import Path
from typing import Sequence

import numpy as np
from shapely.geometry import LineString, box
from scipy.spatial import cKDTree

from .attach import _z_scale
from .energy import heuristic
from .store import CSRStore


_MISSING_CODE = np.uint8(15)


def _unpack_nibbles(packed: np.ndarray, count: int) -> np.ndarray:
    codes = np.empty(count, dtype=np.uint8)
    codes[0::2] = packed[: (count + 1) // 2] & 0x0F
    codes[1::2] = (packed[: count // 2] >> 4) & 0x0F
    return codes


class ResidentTileProvider:
    """Tek bir binary memory-map uzerinden tile secimi ve demo merge yuzeyi."""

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
        self.derived_cache_tiles: int = 96  # ~1 GB tavan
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
            self._derived_cache.move_to_end(coord)
            return cached
        n_edges = len(tile["target_local"])
        degrees = np.diff(tile["indptr"]).astype(np.int64, copy=False)
        codes = _unpack_nibbles(tile["target_tile_code_packed"], n_edges)
        src_local = np.repeat(np.arange(len(degrees), dtype=np.int64), degrees)
        # gecersiz hedefli (missing/eksik) kenarlar kod 15'te toplanir; lut'ta -1
        d = {"codes": codes, "src_local": src_local, "n_edges": n_edges}
        self._derived_cache[coord] = d
        while len(self._derived_cache) > self.derived_cache_tiles:
            self._derived_cache.popitem(last=False)
        return d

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
        return self._graph_for_coords(self._coords_for_bbox(bbox), bbox)

    def get_tiles_for_coords(self, coords: Sequence[tuple[int, int]], bbox):
        return self._graph_for_coords(coords, bbox)

    def get_tiles_for_corridor(self, points_xy: Sequence[Sequence[float]], half_width_m: float):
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

    def __init__(self, provider: ResidentTileProvider, cfg):
        if provider.c_shaped_cost_per_m is None:
            raise ValueError("tile-native A* icin dogrulanmis c_shaped sidecar gerekli")
        self.provider = provider
        self.cfg = cfg
        self.layers = np.asarray(provider.meta["alt_layers_m"], dtype=np.float64)
        self.spacing = float(provider.meta["grid_spacing_m"])
        self.ox, self.oy = float(provider.meta["origin_x"]), float(provider.meta["origin_y"])

    def xyz(self, node: TileNode) -> np.ndarray:
        tx, ty, local = node
        key = self.provider._tile((tx, ty))["keys"][local]
        return np.array((self.ox + key[0] * self.spacing, self.oy + key[1] * self.spacing, self.layers[key[2]]), dtype=np.float64)

    def neighbors(self, node: TileNode):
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
            target_tile = self.provider._tile((tx + dtx, ty + dty))
            if target_tile is None or target_local >= len(target_tile["keys"]):
                continue
            yield (tx + dtx, ty + dty, target_local), float(tile["weights"][edge])

    def _heuristic(self, node: TileNode, goal_xyz: np.ndarray) -> float:
        point = self.xyz(node)
        base = float(heuristic(point, goal_xyz, self.cfg))
        dz = float(goal_xyz[2] - point[2])
        potential = self.cfg.weight_n * dz if dz > 0 else self.cfg.descent_credit_eta * self.cfg.weight_n * dz
        shaped = self.provider.c_shaped_cost_per_m * float(np.linalg.norm(point - goal_xyz)) + potential
        return max(base, shaped, 0.0)

    def search(self, start: TileNode, goal: TileNode) -> tuple[list[TileNode], float, int]:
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
