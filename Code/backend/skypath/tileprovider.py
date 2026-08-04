"""Tile secimi, RAM-butceli LRU ve CSR merge yuzeyi.

`store.py`'deki `CSRStore` (SQLite tile deposu) ile arama katmani arasindaki
koprudur: sorgu icin gerekli tile'lari secer, RAM butcesi icinde LRU olarak
tutar ve secilen tile'lari tek bir `GridGraph`'a birlestirir — bu, tile-native
"resident" hizli yolun degil, production'daki "merged/eski" A* yolunun
(`search.py`) veri kaynagidir.
"""
from __future__ import annotations

import dataclasses
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Protocol, Sequence

import numpy as np
from shapely.geometry import LineString, box

from .gridgraph import GridGraph
from .store import CSRStore, TileBlob


class TileProvider(Protocol):
    """Bir bbox icin birlesik `GridGraph` doner — tile kaynagi soyutlamasi."""

    def get_tiles(self, bbox: tuple[float, float, float, float]) -> GridGraph:
        ...


def _graph_nbytes(graph: GridGraph) -> int:
    arrays = (value for value in vars(graph).values() if isinstance(value, np.ndarray))
    return sum(array.nbytes for array in arrays)


class SQLiteTileProvider:
    """SQLite tile'larini RAM'de ayri, zstd bloblari olarak tutan LRU provider.

    Her sorgu secilen tile'lardan yeni birlesik CSR graph kurar; boylece grafik
    sorguya ozgudur ama ortak tile'lar tekrar SQLite'dan okunmaz. Cache'in tum
    paylasilan durumu ayni kilit altindadir.

    ONEMLI (assembled-graph cache): `read_tile_blob`'un kendi LRU'su SADECE
    HALA-sikistirilmis bytes'i tutar (bkz. o metodun "decode etmeden oku"
    yorumu) — `merge_tile_blobs` -> `_load_v2`'nin zstd decompress + CSR
    birlestirme (np.concatenate, LUT hedef cozumleme, np.searchsorted, vb.)
    islemi HER `_graph_for_coords` cagrisinda, tile-blob'lari %100 cache-hit
    olsa BILE, sifirdan tekrarlaniyordu. Ayni koridorun ARDISIK bacaklari
    (waypoint-basina bir /plan cagrisi) ve TEK bir bacagin koridor-genisletme
    yeniden denemeleri (bkz. PlannerService — basarisiz A* sonrasi W, 2W, 4W,
    8W genisletir) genellikle ORTUSEN/AYNI tile kumesini defalarca ister —
    olculen gercek /plan gecikmelerinin (139-647 saniye, bkz. bu oturumun kok-
    neden incelemesi) en buyuk tek katkisi buydu. Bu cache, AYNI tile kumesi
    icin TAM birlestirilmis GridGraph'i (numpy dizileri paylasilir, salt-okunur
    kullanildiklari dogrulandi — service.py/search.py hicbir yerde graph
    dizilerine yazmiyor) saklar; sadece cagriya ozgu `meta` alanlari (bbox/
    tile_cache/tile_coords) HER donuste TAZE bir dict'e yazilir, boylece bir
    cache-hit onceki cagrinin bbox'ini asla sizdirmaz.
    """

    def __init__(
        self, db_path: str | Path, cache_budget_bytes: int = 2 * 1024**3,
        graph_cache_budget_bytes: int = 1 * 1024**3,
    ):
        if cache_budget_bytes <= 0:
            raise ValueError("cache_budget_bytes pozitif olmali")
        if graph_cache_budget_bytes <= 0:
            raise ValueError("graph_cache_budget_bytes pozitif olmali")
        self.store = CSRStore(db_path)
        self.meta = self.store.read_meta()
        self.cache_budget_bytes = int(cache_budget_bytes)
        self._cache: OrderedDict[tuple[int, int], TileBlob] = OrderedDict()
        self._cache_bytes = 0
        self.graph_cache_budget_bytes = int(graph_cache_budget_bytes)
        self._graph_cache: OrderedDict[tuple[tuple[int, int], ...], GridGraph] = OrderedDict()
        self._graph_cache_bytes = 0
        self._graph_hits = self._graph_misses = self._graph_evictions = 0
        self._lock = threading.RLock()
        self._hits = self._misses = self._evictions = 0

    def _cached_blobs(self, coords: Sequence[tuple[int, int]]) -> tuple[list[TileBlob], dict]:
        hits = misses = 0
        blobs: list[TileBlob] = []
        with self._lock:
            for coord in coords:
                blob = self._cache.get(coord)
                if blob is not None:
                    self._cache.move_to_end(coord)
                    self._hits += 1
                    hits += 1
                else:
                    blob = self.store.read_tile_blob(*coord, meta=self.meta)
                    self._misses += 1
                    misses += 1
                    if blob is not None and blob.nbytes <= self.cache_budget_bytes:
                        self._cache[coord] = blob
                        self._cache_bytes += blob.nbytes
                        while self._cache_bytes > self.cache_budget_bytes:
                            _, old = self._cache.popitem(last=False)
                            self._cache_bytes -= old.nbytes
                            self._evictions += 1
                if blob is not None:
                    blobs.append(blob)
            stats = {
                "hits": hits, "misses": misses, "cached_tiles": len(self._cache),
                "cached_bytes": self._cache_bytes, "budget_bytes": self.cache_budget_bytes,
                "evictions_total": self._evictions,
            }
        return blobs, stats

    def _graph_for_coords(self, coords: Sequence[tuple[int, int]], bbox) -> GridGraph:
        # Tile SETININ kimligi (siradan bagimsiz) — merge_tile_blobs zaten
        # (tx,ty) ile kendi icinde sirali birlestiriyor, bu yuzden ayni kume
        # farkli sirada gelse de AYNI birlestirilmis graph'a karsilik gelir.
        key = tuple(sorted(coords))
        with self._lock:
            cached = self._graph_cache.get(key)
            if cached is not None:
                self._graph_cache.move_to_end(key)
                self._graph_hits += 1
        if cached is not None:
            # TAZE meta dict — cache'teki paylasilan numpy dizileri (salt-
            # okunur) tekrar KULLANILIR, ama bbox/tile_cache/tile_coords bu
            # CAGRIYA ozgu olarak yeniden yazilir (bkz. sinif yorumu).
            graph = dataclasses.replace(cached, meta=dict(cached.meta))
            # dataclasses.replace() SADECE bildirilen alanlari tasir —
            # _load_v2'nin sonradan `graph._shaped_min_info = info` ile
            # dinamik olarak eklendigi bu alani (search.py'nin A* sezgi
            # sikilastirmasinda kullandigi shaped-min sinirini) KOPYALAMAZ.
            # Bu satir olmadan cache-hit'ler search.py:253'un getattr(...,
            # None) fallback'ine duserdi — hata vermez ama sezgiyi zayiflatip
            # bu on-belleklemenin kazancinin bir kismini SESSIZCE geri alirdi.
            shaped_min_info = getattr(cached, "_shaped_min_info", None)
            if shaped_min_info is not None:
                graph._shaped_min_info = shaped_min_info
            _, cache_stats = self._cached_blobs(coords)  # blob-LRU'yu da taze tut (istatistik/tahliye)
            graph.meta["bbox"] = list(bbox)
            graph.meta["tile_cache"] = cache_stats
            graph.meta["tile_coords"] = [list(coord) for coord in coords]
            return graph

        with self._lock:
            self._graph_misses += 1
        blobs, cache_stats = self._cached_blobs(coords)
        graph = self.store.merge_tile_blobs(blobs, bbox, meta=self.meta)
        graph.meta["tile_cache"] = cache_stats
        graph.meta["tile_coords"] = [list(coord) for coord in coords]
        graph_bytes = _graph_nbytes(graph)
        with self._lock:
            if graph_bytes <= self.graph_cache_budget_bytes:
                self._graph_cache[key] = graph
                self._graph_cache_bytes += graph_bytes
                while self._graph_cache_bytes > self.graph_cache_budget_bytes:
                    _, old = self._graph_cache.popitem(last=False)
                    self._graph_cache_bytes -= _graph_nbytes(old)
                    self._graph_evictions += 1
        return graph

    def get_tiles(self, bbox: tuple[float, float, float, float]) -> GridGraph:
        """Verilen bbox'i kesen tum tile'lari yukleyip birlesik graph doner."""
        return self._graph_for_coords(self.store.tile_coords_for_bbox(bbox, self.meta), bbox)

    def get_tiles_for_coords(self, coords: Sequence[tuple[int, int]], bbox) -> GridGraph:
        """Acik karo listesinden birlesik graf (PlannerService union yuklemesi)."""
        return self._graph_for_coords([tuple(c) for c in coords], bbox)

    def corridor_tile_coords(self, points_xy: Sequence[Sequence[float]], half_width_m: float) -> list[tuple[int, int]]:
        """Bir polyline etrafinda `half_width_m` yaricapinda tampon icindeki tile koordinatlarini doner.

        Kisa hatlarda (uzunluk <= 2*half_width_m) tampon zaten bbox'a yakin
        oldugu icin geometrik kesisim atlanir ve bbox-tabanli aday kume
        oldugu gibi donulur — bu, ardarda gelen benzer sorgularin tile
        setini gereksiz oynatmamasini ve sicak cache'i korumasini saglar.
        """
        if len(points_xy) < 2:
            raise ValueError("koridor icin en az iki nokta gerekir")
        if half_width_m <= 0:
            raise ValueError("koridor yarim genisligi pozitif olmali")
        line = LineString([(float(p[0]), float(p[1])) for p in points_xy])
        corridor = line.buffer(float(half_width_m), cap_style="square")
        candidates = self.store.tile_coords_for_bbox(corridor.bounds, self.meta)
        # Kisa gorevlerde W zaten mesafeden buyuktur. Tam geometrik secim, cok
        # benzer ardarda sorgularda tile setini gereksiz oynatir; bu rejimde
        # zarfin tum tile'lari hem ayni kapsami hem sicak servis davranisini verir.
        if line.length <= 2 * half_width_m:
            return candidates
        tile_size = float(self.meta["tile_size_m"])
        ox, oy = float(self.meta["origin_x"]), float(self.meta["origin_y"])
        # `intersects` KENAR TEMASINDA da True doner — koridor koseleri tam karo
        # sinirina degdiginde sete fazladan karo girer (icerigi koridor disinda,
        # cunku node'lar sinirin OBUR tarafinda) ve kaymis sorgularda ust-kume
        # yeniden kullanimini bozar. Pozitif alanli kesisim sart kosulur.
        return [
            (tx, ty) for tx, ty in candidates
            if corridor.intersection(box(ox + tx * tile_size, oy + ty * tile_size,
                                         ox + (tx + 1) * tile_size, oy + (ty + 1) * tile_size)).area > 1e-6
        ]

    def get_tiles_for_corridor(self, points_xy: Sequence[Sequence[float]], half_width_m: float) -> GridGraph:
        """`corridor_tile_coords` ile secilen tile'lari yukleyip birlesik graph doner."""
        coords = self.corridor_tile_coords(points_xy, half_width_m)
        line = LineString([(float(p[0]), float(p[1])) for p in points_xy])
        bbox = line.buffer(float(half_width_m), cap_style="square").bounds
        return self._graph_for_coords(coords, bbox)

    def cache_stats(self) -> dict:
        """LRU cache'in guncel hit/miss/eviction sayaclarini ve doluluk durumunu doner."""
        with self._lock:
            return {
                "hits_total": self._hits, "misses_total": self._misses,
                "cached_tiles": len(self._cache), "cached_bytes": self._cache_bytes,
                "budget_bytes": self.cache_budget_bytes, "evictions_total": self._evictions,
            }

    def graph_cache_stats(self) -> dict:
        """Assembled-graph cache — bkz. sinif yorumu. hits_total buyudukce her
        bir hit, `_load_v2`'nin tam decompress+CSR-birlestirme maliyetinin
        atlandigi anlamina gelir (planlama gecikmesindeki en buyuk tek katki)."""
        with self._lock:
            return {
                "hits_total": self._graph_hits, "misses_total": self._graph_misses,
                "cached_graphs": len(self._graph_cache), "cached_bytes": self._graph_cache_bytes,
                "budget_bytes": self.graph_cache_budget_bytes, "evictions_total": self._graph_evictions,
            }

    def close(self) -> None:
        with self._lock:
            self._cache.clear()
            self._graph_cache.clear()
            self._cache_bytes = 0
            self._graph_cache_bytes = 0
        self.store.close()
