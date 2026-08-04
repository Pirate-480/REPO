"""CSR SQLite tile store, v1/v2 reader and v1 -> v2 migration.

v1 stores every edge target as a global lattice ``(i, j, k)`` int32 triple.
v2 keeps a tile's nodes local and stores each target as ``int32 local_index``
plus a signed neighbouring-tile ``(dtx, dty)`` pair.  v2 blobs use zstd level 3.
The in-memory graph remains unchanged, so the search/safety path is identical.
"""
from __future__ import annotations

import json
import math
import sqlite3
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from console_logging import log_event
try:
    from compression import zstd  # stdlib (Python 3.14+)
except ImportError:
    import zstandard as zstd  # pip fallback (Python < 3.14); compress/decompress API-compatible

from .config import PlannerConfig
from .errors import UnvalidatedStoreError
from .gridgraph import GridGraph

_REQUIRED_FLAGS = ("validated_static", "csr_static_validated")
_V1, _V2 = 1, 2
_V2_TABLE = "tiles_v2"
_MISSING_LOCAL = -1
_MISSING_DELTA = 127

# i/j NEGATIF olabilir (origin'in guneyi/batisi) — bias ile non-negatife
# kaydirilmadan OR'lamak yuksek bitleri kirletip FARKLI node'lari AYNI anahtara
# esletiyordu (Adana lazy-store vakasi: y<0 -> tum edge hedefleri yanlisti).
_KEY_BIAS = 1 << 22  # i,j ∈ [-2^22, 2^22) desteklenir (±~2e6 hucre)


def pack_keys(keys: np.ndarray) -> np.ndarray:
    """(n,3) int32 lattice -> int64 tekil anahtar."""
    k = np.asarray(keys, dtype=np.int64)
    return ((k[:, 0] + _KEY_BIAS) << 40) | ((k[:, 1] + _KEY_BIAS) << 16) | k[:, 2]


def _compress(array: np.ndarray, dtype) -> bytes:
    return zstd.compress(np.ascontiguousarray(array, dtype=dtype).tobytes(), level=3)


def _decompress(blob: bytes, dtype, shape: tuple[int, ...]) -> np.ndarray:
    return np.frombuffer(zstd.decompress(blob), dtype=dtype).reshape(shape)


@dataclass(frozen=True)
class TileBlob:
    """Bir tile'in SQLite'dan okunmus, henuz birlesik graph'a acilmamis kaydi."""

    tx: int
    ty: int
    row: tuple

    @property
    def nbytes(self) -> int:
        return sum(len(value) for value in self.row if isinstance(value, bytes))


class CSRStore:
    """Bir bolgenin tum tile'larini SQLite'ta CSR (Compressed Sparse Row) formatinda tutan depo.

    Offline `offline.py#build_store` bunu doldurur; runtime'da `tileprovider.py`nin
    `SQLiteTileProvider`'i buradan tile'lari okuyup birlestirir — yani bu sinif
    "merged/eski" arama yolunun (`search.py`) tek veri kaynagidir. v1 (global
    lattice anahtarli) ve v2 (tile-yerel index + zstd sikistirma, cok daha
    kompakt) formatlarini okuyabilir; `migrate_v1_to_v2` ikisi arasinda
    lossless donusum yapar.
    """

    def __init__(self, db_path: str | Path):
        self.db_path = str(db_path)
        console_path = (
            self.db_path
            if self.db_path == ":memory:"
            else str(Path(self.db_path).expanduser().resolve())
        )
        # Backend planlama lock'u sorgulari serilestirir; FastAPI threadpool'u ise
        # ayni store'u farkli worker'dan kullanabilir.
        self.conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._console_path = console_path
        log_event(
            "INFO",
            "database",
            "connection.opened",
            "A planner tile-store SQLite connection was opened.",
            role="planner_tile_store",
            engine="sqlite",
            path=self._console_path,
        )

    # ---------- schema / metadata ----------

    def init_schema(self, cfg: PlannerConfig, origin_xy: tuple[float, float]):
        """SQLite semasini ve `meta` satirlarini kurar; store zaten doluysa no-op'tur.

        Idempotent olmasi onemlidir: lazy provider mevcut production store'a
        tekrar baglandiginda format/meta geri v1'e dusurulmemelidir.
        """
        # Lazy provider mevcut production store'a tekrar baglandiginda format/meta
        # geri v1'e dusurulmez.
        exists = self.conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='meta'"
        ).fetchone()
        if exists and self.conn.execute("SELECT 1 FROM meta LIMIT 1").fetchone() is not None:
            return
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS tiles (
                tx INTEGER, ty INTEGER,
                n_nodes INTEGER, n_edges INTEGER,
                keys BLOB, indptr BLOB, tkeys BLOB, weights BLOB,
                PRIMARY KEY (tx, ty)
            );
            """
        )
        meta = {
            "format_version": _V1,
            "grid_spacing_m": cfg.grid_spacing_m,
            "alt_layers_m": list(cfg.alt_layers_m),
            "tile_size_m": cfg.tile_size_m,
            "metric_crs": cfg.metric_crs,
            "origin_x": origin_xy[0],
            "origin_y": origin_xy[1],
            "validated_static": True,
            "csr_static_validated": True,
        }
        self._set_meta(meta)

    def _set_meta(self, values: dict) -> None:
        for key, value in values.items():
            self.conn.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (key, json.dumps(value))
            )
        self.conn.commit()

    def read_meta(self) -> dict:
        rows = self.conn.execute("SELECT key, value FROM meta").fetchall()
        meta = {key: json.loads(value) for key, value in rows}
        for flag in _REQUIRED_FLAGS:
            if not meta.get(flag):
                raise UnvalidatedStoreError(
                    f"store '{self.db_path}' '{flag}' bayragi tasimiyor — production'da kullanilamaz"
                )
        version = int(meta.get("format_version", _V1))
        if version not in (_V1, _V2):
            raise UnvalidatedStoreError(f"desteklenmeyen store format_version={version}")
        meta["format_version"] = version
        return meta

    # ---------- v1 write (offline staging / backward compatibility) ----------

    def write_tile(
        self, tx: int, ty: int, keys: np.ndarray, indptr: np.ndarray,
        tkeys: np.ndarray, weights: np.ndarray,
    ) -> None:
        """v1 tile yazar. Yeni build'ler bitince ``migrate_v1_to_v2`` cagrilir."""
        self.conn.execute(
            "INSERT OR REPLACE INTO tiles (tx, ty, n_nodes, n_edges, keys, indptr, tkeys, weights) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                tx, ty, len(keys), len(tkeys),
                np.ascontiguousarray(keys, np.int32).tobytes(),
                np.ascontiguousarray(indptr, np.int64).tobytes(),
                np.ascontiguousarray(tkeys, np.int32).tobytes(),
                np.ascontiguousarray(weights, np.float32).tobytes(),
            ),
        )
        self.conn.commit()

    # ---------- v2 write / migration ----------

    def _create_v2_table(self) -> None:
        self.conn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS {_V2_TABLE} (
                tx INTEGER, ty INTEGER,
                n_nodes INTEGER, n_edges INTEGER,
                keys BLOB, indptr BLOB, target_local BLOB, target_tile_delta BLOB, weights BLOB,
                PRIMARY KEY (tx, ty)
            )
            """
        )
        self.conn.commit()

    def _write_tile_v2(
        self, tx: int, ty: int, keys: np.ndarray, indptr: np.ndarray,
        target_local: np.ndarray, target_tile_delta: np.ndarray, weights: np.ndarray,
    ) -> None:
        source_local = np.repeat(np.arange(len(keys), dtype=np.int32), np.diff(indptr))
        # Kaynak-yerel farki, sirali CSR komsuluklarinda cok daha dusuk entropili.
        # Semantik yine int32 tile-local hedef indeksidir; sadece blob kodlamasi
        # zstd'nin tekrar eden lattice yapisini kullanabilmesi icin delta'dir.
        target_local_delta = target_local - source_local
        self.conn.execute(
            f"INSERT OR REPLACE INTO {_V2_TABLE} "
            "(tx, ty, n_nodes, n_edges, keys, indptr, target_local, target_tile_delta, weights) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                tx, ty, len(keys), len(target_local),
                _compress(keys, np.int32), _compress(indptr, np.int64),
                _compress(target_local_delta, np.int32), _compress(target_tile_delta, np.int8),
                _compress(weights, np.float32),
            ),
        )
        self.conn.commit()

    _TILE_STATS_TABLE = "tile_stats"

    def _create_tile_stats_table(self) -> None:
        self.conn.execute(
            f"CREATE TABLE IF NOT EXISTS {self._TILE_STATS_TABLE} "
            "(tx INTEGER, ty INTEGER, c_shaped_min REAL, PRIMARY KEY (tx, ty))"
        )

    def _write_tile_shaped_min(self, tx, ty, keys, indptr, tkeys, weights, meta, cfg) -> None:
        """min((w - Phi(dz)) / L) — kaynak/hedef xyz global lattice'ten kurulur."""
        self._create_tile_stats_table()
        if len(weights) == 0:
            value = float("inf")
        else:
            spacing = float(meta["grid_spacing_m"])
            ox, oy = float(meta["origin_x"]), float(meta["origin_y"])
            layers = np.asarray(meta["alt_layers_m"], np.float64)

            def to_xyz(kk):
                return np.column_stack((
                    ox + kk[:, 0].astype(np.float64) * spacing,
                    oy + kk[:, 1].astype(np.float64) * spacing,
                    layers[kk[:, 2]],
                ))

            src_xyz = to_xyz(keys)[np.repeat(np.arange(len(keys)), np.diff(indptr))]
            dst_xyz = to_xyz(tkeys)
            diff = dst_xyz - src_xyz
            seg = np.linalg.norm(diff, axis=1)
            ok = seg > 1e-9
            W, eta = cfg.weight_n, cfg.descent_credit_eta
            dh = diff[ok, 2]
            pot = np.where(dh > 0, W * dh, eta * W * dh)
            shaped = weights[ok].astype(np.float64) - pot
            value = float(np.min(shaped / seg[ok])) if ok.any() else float("inf")
        self.conn.execute(
            f"INSERT OR REPLACE INTO {self._TILE_STATS_TABLE} (tx, ty, c_shaped_min) VALUES (?, ?, ?)",
            (tx, ty, value),
        )
        self.conn.commit()

    def shaped_min_for_tiles(self, coords, meta: dict | None = None):
        """Yuklu karolarin onceden hesaplanmis sekillendirilmis min'i (varsa).

        Donus: {"value", "weight_n", "descent_credit_eta"} ya da None (stats
        eksikse — eski db'ler icin search kendi lazy taramasina duser)."""
        meta = meta or self.read_meta()
        params = meta.get("c_shaped_params")
        if not params or not coords:
            return None
        try:
            placeholders = ",".join(["(?,?)"] * len(coords))
            flat = [v for c in coords for v in c]
            rows = self.conn.execute(
                f"SELECT c_shaped_min FROM {self._TILE_STATS_TABLE} "
                f"WHERE (tx, ty) IN (VALUES {placeholders})", flat,
            ).fetchall()
        except sqlite3.OperationalError:
            return None
        if len(rows) != len(coords):
            return None  # en az bir karonun stats'i yok — guvenli taraf: kullanma
        return {"value": min(r[0] for r in rows), **params}

    def migrate_v1_to_v2(self, progress=None, shaped_cfg=None) -> None:
        """Ayni DB'deki v1 tile'lari lossless v2 formatina cevirir ve v1'i kaldirir.

        Hedef node'un local index'i komsu tile'in ``keys`` dizisinden bulunur. Halo
        disina tasan, zaten v1 loader'in da attigi edge'ler ``-1`` sentinel'i ile
        isaretlenir. Bu nedenle v1/v2 yuklu graph'i aynidir.
        """
        meta = self.read_meta()
        if meta["format_version"] == _V2:
            return
        shaped_cfg = shaped_cfg or PlannerConfig()
        self._create_v2_table()
        self.conn.execute(f"DELETE FROM {_V2_TABLE}")
        tile_size_cells = meta["tile_size_m"] / meta["grid_spacing_m"]
        if not math.isclose(tile_size_cells, round(tile_size_cells), abs_tol=1e-9):
            raise ValueError("v2 local-index formati icin tile_size/grid_spacing tam kat olmali")
        tile_size_cells = int(round(tile_size_cells))
        key_cache: OrderedDict[tuple[int, int], tuple[np.ndarray, np.ndarray]] = OrderedDict()

        def local_lookup(tx: int, ty: int) -> tuple[np.ndarray, np.ndarray] | None:
            key = (tx, ty)
            cached = key_cache.get(key)
            if cached is not None:
                key_cache.move_to_end(key)
                return cached
            row = self.conn.execute(
                "SELECT keys, n_nodes FROM tiles WHERE tx=? AND ty=?", key
            ).fetchone()
            if row is None:
                return None
            keys_b, n_nodes = row
            packed = pack_keys(np.frombuffer(keys_b, np.int32).reshape(n_nodes, 3))
            order = np.argsort(packed)
            cached = (packed[order], order.astype(np.int32))
            key_cache[key] = cached
            if len(key_cache) > 16:
                key_cache.popitem(last=False)
            return cached

        rows = self.conn.execute(
            "SELECT tx, ty, keys, indptr, tkeys, weights, n_nodes, n_edges FROM tiles ORDER BY tx, ty"
        )
        for tx, ty, keys_b, indptr_b, tkeys_b, weights_b, n_nodes, n_edges in rows:
            keys = np.frombuffer(keys_b, np.int32).reshape(n_nodes, 3)
            indptr = np.frombuffer(indptr_b, np.int64)
            tkeys = np.frombuffer(tkeys_b, np.int32).reshape(n_edges, 3)
            weights = np.frombuffer(weights_b, np.float32)
            target_tx = np.floor_divide(tkeys[:, 0], tile_size_cells)
            target_ty = np.floor_divide(tkeys[:, 1], tile_size_cells)
            delta64 = np.column_stack((target_tx - tx, target_ty - ty))
            target_local = np.full(n_edges, _MISSING_LOCAL, dtype=np.int32)
            delta = np.full((n_edges, 2), _MISSING_DELTA, dtype=np.int8)
            for dtx, dty in np.unique(delta64, axis=0):
                mask = (delta64[:, 0] == dtx) & (delta64[:, 1] == dty)
                if not (-126 <= dtx <= 126 and -126 <= dty <= 126):
                    continue
                lookup = local_lookup(int(tx + dtx), int(ty + dty))
                if lookup is None:
                    continue
                sorted_keys, ordered_local = lookup
                packed = pack_keys(tkeys[mask])
                pos = np.searchsorted(sorted_keys, packed)
                pos_clip = np.clip(pos, 0, len(sorted_keys) - 1)
                found = sorted_keys[pos_clip] == packed
                indices = np.nonzero(mask)[0]
                target_local[indices[found]] = ordered_local[pos_clip[found]]
                delta[indices[found]] = (dtx, dty)
            self._write_tile_v2(tx, ty, keys, indptr, target_local, delta, weights)
            # Karo basina sekillendirilmis min maliyet/metre (bkz.
            # search._min_shaped_cost_per_m) — burada global tkeys mevcutken
            # hesaplamak sorgu yolundaki 2-4 sn'lik kenar taramasini kaldirir.
            self._write_tile_shaped_min(tx, ty, keys, indptr, tkeys, weights, meta, shaped_cfg)
            if progress:
                progress(f"v2 tile ({tx},{ty}): {n_nodes} node, {n_edges} edge")

        self.conn.execute("DROP TABLE tiles")
        self._set_meta({
            "format_version": _V2, "compression": "zstd", "zstd_level": 3,
            "target_local_encoding": "source_delta_i32",
            "c_shaped_params": {"weight_n": shaped_cfg.weight_n,
                                "descent_credit_eta": shaped_cfg.descent_credit_eta},
        })
        self.conn.execute("VACUUM")
        if progress:
            progress("v2 migration complete; v1 blobs dropped and database vacuumed")

    # ---------- runtime read / merge ----------

    @staticmethod
    def _tile_bounds(bbox, meta: dict) -> tuple[int, int, int, int]:
        s, tile = meta["grid_spacing_m"], meta["tile_size_m"]
        ox, oy = meta["origin_x"], meta["origin_y"]
        xmin, ymin, xmax, ymax = bbox
        return (
            int(np.floor((xmin - ox) / tile)), int(np.floor((xmax - ox) / tile)),
            int(np.floor((ymin - oy) / tile)), int(np.floor((ymax - oy) / tile)),
        )

    def tile_coords_for_bbox(self, bbox, meta: dict | None = None) -> list[tuple[int, int]]:
        """Bbox'i kesen tile koordinatlari (LRU provider icin tekil secim yuzeyi)."""
        meta = meta or self.read_meta()
        tx0, tx1, ty0, ty1 = self._tile_bounds(bbox, meta)
        return [(tx, ty) for tx in range(tx0, tx1 + 1) for ty in range(ty0, ty1 + 1)]

    def read_tile_blob(self, tx: int, ty: int, meta: dict | None = None) -> TileBlob | None:
        """Tile'i decode etmeden oku; cache RAM'de sikistirilmis blob'u tutar."""
        meta = meta or self.read_meta()
        if meta["format_version"] == _V1:
            row = self.conn.execute(
                "SELECT keys, indptr, tkeys, weights, n_nodes, n_edges FROM tiles WHERE tx=? AND ty=?",
                (tx, ty),
            ).fetchone()
        else:
            row = self.conn.execute(
                f"SELECT tx, ty, keys, indptr, target_local, target_tile_delta, weights, n_nodes, n_edges "
                f"FROM {_V2_TABLE} WHERE tx=? AND ty=?",
                (tx, ty),
            ).fetchone()
        return TileBlob(tx, ty, row) if row is not None else None

    def merge_tile_blobs(self, blobs: list[TileBlob], bbox, meta: dict | None = None) -> GridGraph:
        """LRU'daki tile bloblarini sorguya ozel tek CSR graph'a birlestirir."""
        meta = meta or self.read_meta()
        rows = [blob.row for blob in sorted(blobs, key=lambda blob: (blob.tx, blob.ty))]
        if meta["format_version"] == _V1:
            return self._load_v1(meta, bbox, 0, 0, 0, 0, rows=rows)
        return self._load_v2(meta, bbox, 0, 0, 0, 0, rows=rows)

    def load_bbox(self, bbox: tuple[float, float, float, float]) -> GridGraph:
        """bbox'i kesen tile'lari v1 veya v2'den tek CSR graph'a birlestirir."""
        meta = self.read_meta()
        tx0, tx1, ty0, ty1 = self._tile_bounds(bbox, meta)
        if meta["format_version"] == _V1:
            return self._load_v1(meta, bbox, tx0, tx1, ty0, ty1)
        return self._load_v2(meta, bbox, tx0, tx1, ty0, ty1)

    @staticmethod
    def _empty_graph(meta: dict, bbox) -> GridGraph:
        graph = GridGraph(
            xyz=np.zeros((0, 3)), indptr=np.zeros(1, np.int64),
            indices=np.zeros(0, np.int64), weights=np.zeros(0), keys=np.zeros((0, 3), np.int32),
        )
        graph.meta = dict(meta, bbox=list(bbox))
        return graph

    @staticmethod
    def _graph_from_edges(meta: dict, bbox, keys: np.ndarray, src: np.ndarray, dst: np.ndarray, weights: np.ndarray) -> GridGraph:
        n = len(keys)
        # src, kurulus geregi ZATEN sirali: her tile icinde repeat(arange(n_nodes))
        # nondecreasing, tile'lar artan base ile eklenir ve `keep` maskesi sirayi
        # korur. 10M+ kenarda argsort cold-load'un en pahali tek adimiydi (P0
        # olcumu) — siralamayi atla, degismezi ucuza dogrula, bozulursa (yeni bir
        # cagiran sirasiz beslerse) guvenli yola dus.
        if len(src) > 1 and np.any(np.diff(src) < 0):
            order = np.argsort(src, kind="stable")
            src, dst, weights = src[order], dst[order], weights[order]
        counts = np.bincount(src, minlength=n) if len(src) else np.zeros(n, np.int64)
        indptr = np.zeros(n + 1, np.int64)
        np.cumsum(counts, out=indptr[1:])
        layers = np.asarray(meta["alt_layers_m"], np.float64)
        xyz = np.column_stack((
            meta["origin_x"] + keys[:, 0].astype(np.float64) * meta["grid_spacing_m"],
            meta["origin_y"] + keys[:, 1].astype(np.float64) * meta["grid_spacing_m"],
            layers[keys[:, 2]],
        ))
        graph = GridGraph(xyz=xyz, indptr=indptr, indices=dst, weights=weights, keys=keys)
        graph.meta = dict(meta, bbox=list(bbox))
        return graph

    def _load_v1(self, meta, bbox, tx0, tx1, ty0, ty1, rows=None) -> GridGraph:
        if rows is None:
            rows = self.conn.execute(
                "SELECT keys, indptr, tkeys, weights, n_nodes, n_edges FROM tiles "
                "WHERE tx BETWEEN ? AND ? AND ty BETWEEN ? AND ? ORDER BY tx, ty",
                (tx0, tx1, ty0, ty1),
            ).fetchall()
        if not rows or not any(row[4] for row in rows):
            return self._empty_graph(meta, bbox)
        keys = np.concatenate([np.frombuffer(row[0], np.int32).reshape(row[4], 3) for row in rows])
        degrees = np.concatenate([np.diff(np.frombuffer(row[1], np.int64)) for row in rows])
        target_keys = np.concatenate([np.frombuffer(row[2], np.int32).reshape(row[5], 3) for row in rows])
        weights = np.concatenate([np.frombuffer(row[3], np.float32) for row in rows]).astype(np.float64)
        packed = pack_keys(keys)
        order = np.argsort(packed)
        sorted_packed = packed[order]
        target_packed = pack_keys(target_keys)
        pos = np.searchsorted(sorted_packed, target_packed)
        pos_clip = np.clip(pos, 0, len(sorted_packed) - 1)
        found = sorted_packed[pos_clip] == target_packed
        dst = np.where(found, order[pos_clip], -1)
        src = np.repeat(np.arange(len(keys), dtype=np.int64), degrees)
        keep = dst >= 0
        return self._graph_from_edges(meta, bbox, keys, src[keep], dst[keep], weights[keep])

    def _load_v2(self, meta, bbox, tx0, tx1, ty0, ty1, rows=None) -> GridGraph:
        if rows is None:
            rows = self.conn.execute(
                f"SELECT tx, ty, keys, indptr, target_local, target_tile_delta, weights, n_nodes, n_edges "
                f"FROM {_V2_TABLE} WHERE tx BETWEEN ? AND ? AND ty BETWEEN ? AND ? ORDER BY tx, ty",
                (tx0, tx1, ty0, ty1),
            ).fetchall()
        if not rows or not any(row[7] for row in rows):
            return self._empty_graph(meta, bbox)
        keys_by_row = [_decompress(row[2], np.int32, (row[7], 3)) for row in rows]
        keys = np.concatenate(keys_by_row)
        offsets: dict[tuple[int, int], tuple[int, int]] = {}
        cursor = 0
        for row in rows:
            offsets[(row[0], row[1])] = (cursor, row[7])
            cursor += row[7]
        src_parts, dst_parts, weight_parts = [], [], []
        base = 0
        for row in rows:
            tx, ty, _, indptr_b, local_b, delta_b, weights_b, n_nodes, n_edges = row
            degrees = np.diff(_decompress(indptr_b, np.int64, (n_nodes + 1,)))
            local_encoded = _decompress(local_b, np.int32, (n_edges,))
            if meta.get("target_local_encoding") == "source_delta_i32":
                local = local_encoded + np.repeat(np.arange(n_nodes, dtype=np.int32), degrees)
            else:  # v2'nin ilk gelistirme snapshot'i icin okuyucu uyumlulugu
                local = local_encoded
            delta = _decompress(delta_b, np.int8, (n_edges, 2))
            weights = _decompress(weights_b, np.float32, (n_edges,)).astype(np.float64)
            # Halo en fazla KOMSU tile'a tasar (|delta| <= 1, bkz. migration) —
            # 3x3'luk kucuk LUT ile hedef-taban tek vektor gecisinde bulunur.
            # (Eski hali TUM yuklu tile'lar uzerinde tile-basina maske geziyordu:
            # O(T^2) — 39 karoluk koridorda cold-load'un baskin kalemiydi, P0.)
            valid = local >= 0
            lut_offset = np.full(9, -1, dtype=np.int64)
            lut_count = np.zeros(9, dtype=np.int64)
            for dtx in (-1, 0, 1):
                for dty in (-1, 0, 1):
                    hit = offsets.get((tx + dtx, ty + dty))
                    if hit is not None:
                        lut_offset[(dtx + 1) * 3 + (dty + 1)] = hit[0]
                        lut_count[(dtx + 1) * 3 + (dty + 1)] = hit[1]
            d0 = delta[:, 0].astype(np.int64)
            d1 = delta[:, 1].astype(np.int64)
            in_lut = valid & (np.abs(d0) <= 1) & (np.abs(d1) <= 1)
            code = np.where(in_lut, (d0 + 1) * 3 + (d1 + 1), 0)
            target_base = np.where(in_lut, lut_offset[code], -1)
            # yuklu ama eksik/uyumsuz hedef: local, hedef tile'in node sayisini
            # asamaz (eski `local < count` korumasiyla birebir ayni semantik)
            target_base = np.where(in_lut & (local < lut_count[code]), target_base, -1)
            dst = target_base + local
            src = base + np.repeat(np.arange(n_nodes, dtype=np.int64), degrees)
            keep = target_base >= 0
            src_parts.append(src[keep])
            dst_parts.append(dst[keep])
            weight_parts.append(weights[keep])
            base += n_nodes
        graph = self._graph_from_edges(
            meta, bbox, keys, np.concatenate(src_parts), np.concatenate(dst_parts), np.concatenate(weight_parts)
        )
        # On-hesapli sekillendirilmis min (varsa) — search sorgu yolunda kenar
        # taramasi yapmadan kullanir (config parmak izini kendisi dogrular).
        info = self.shaped_min_for_tiles([(row[0], row[1]) for row in rows], meta)
        if info is not None:
            graph._shaped_min_info = info
        return graph

    def close(self):
        """Alttaki SQLite baglantisini kapatir."""
        self.conn.close()
        log_event(
            "INFO",
            "database",
            "connection.closed",
            "A planner tile-store SQLite connection was closed.",
            role="planner_tile_store",
            engine="sqlite",
            path=self._console_path,
        )
