# kinematik/tests/test_uav_graph_cache.py
# uav/tileprovider.py#SQLiteTileProvider._graph_for_coords'un assembled-graph
# cache'i icin regresyon guvencesi (root cause: her cagri, tile blob'lari
# %100 cache-hit olsa bile merge_tile_blobs/_load_v2'nin tam decompress+CSR
# birlestirme islemini sifirdan tekrarliyordu — bu oturumun /plan gecikmesi
# (139-647 saniye) kok-neden incelemesinin en buyuk tek katkisi). Gercek bir
# SQLite store kurmadan, CSRStore'un YERINE sahte (fake) bir nesne enjekte
# ederek SADECE bu cache katmanini test eder (store.py'nin kendi dogrulugu
# ayri bir konu, bu dosyanin kapsami degil).
import numpy as np
import pytest

from skypath.gridgraph import GridGraph
from skypath.tileprovider import SQLiteTileProvider


class _FakeTileBlob:
    def __init__(self, tx, ty):
        self.tx, self.ty = tx, ty
        self.row = (tx, ty)

    @property
    def nbytes(self):
        return 16


class _FakeStore:
    """merge_tile_blobs cagrisini SAYAR — cache dogru calisiyorsa bu, ayni
    tile kumesi icin ikinci kez ARTMAMALI."""

    def __init__(self):
        self.merge_calls = 0

    def read_tile_blob(self, tx, ty, meta=None):
        return _FakeTileBlob(tx, ty)

    def merge_tile_blobs(self, blobs, bbox, meta=None):
        self.merge_calls += 1
        n = 3
        graph = GridGraph(
            xyz=np.zeros((n, 3)),
            indptr=np.array([0, 1, 2, 3], dtype=np.int64),
            indices=np.array([1, 2, 0], dtype=np.int64),
            weights=np.array([1.0, 1.0, 1.0]),
            keys=np.zeros((n, 3), dtype=np.int32),
        )
        graph.meta = {"bbox": list(bbox)}
        graph._shaped_min_info = {"call": self.merge_calls}
        return graph


def _make_provider(graph_cache_budget_bytes=1024**3):
    # __init__ gercek bir SQLite dosyasi acar — bu testler SADECE cache
    # sarmalayicisini hedefledigi icin __init__'i atlayip alanlari elle
    # kuruyoruz (fake store dahil).
    provider = object.__new__(SQLiteTileProvider)
    provider.store = _FakeStore()
    provider.meta = {}
    provider.cache_budget_bytes = 1024**3
    import threading
    from collections import OrderedDict
    provider._cache = OrderedDict()
    provider._cache_bytes = 0
    provider.graph_cache_budget_bytes = graph_cache_budget_bytes
    provider._graph_cache = OrderedDict()
    provider._graph_cache_bytes = 0
    provider._graph_hits = provider._graph_misses = provider._graph_evictions = 0
    provider._lock = threading.RLock()
    provider._hits = provider._misses = provider._evictions = 0
    return provider


def test_repeated_same_tile_set_hits_the_graph_cache_not_the_merge():
    provider = _make_provider()
    coords = [(1, 2), (1, 3), (2, 2)]
    provider._graph_for_coords(coords, bbox=(0, 0, 10, 10))
    provider._graph_for_coords(coords, bbox=(0, 0, 10, 10))
    assert provider.store.merge_calls == 1
    stats = provider.graph_cache_stats()
    assert stats["hits_total"] == 1
    assert stats["misses_total"] == 1


def test_tile_order_does_not_matter_for_cache_identity():
    provider = _make_provider()
    provider._graph_for_coords([(1, 2), (1, 3), (2, 2)], bbox=(0, 0, 10, 10))
    provider._graph_for_coords([(2, 2), (1, 3), (1, 2)], bbox=(0, 0, 10, 10))
    assert provider.store.merge_calls == 1


def test_cache_hit_reflects_the_new_calls_own_bbox_not_a_stale_one():
    provider = _make_provider()
    coords = [(1, 2), (1, 3)]
    first = provider._graph_for_coords(coords, bbox=(0, 0, 10, 10))
    second = provider._graph_for_coords(coords, bbox=(5, 5, 20, 20))
    assert first.meta["bbox"] == [0, 0, 10, 10]
    assert second.meta["bbox"] == [5, 5, 20, 20]
    # Aynı ring paylaşılan (cache'lenen) numpy dizileri MUTASYONA UGRAMADI —
    # sadece meta farklı.
    assert first.indices is second.indices
    assert first.weights is second.weights


def test_cache_hit_preserves_shaped_min_info_for_the_astar_heuristic():
    # Regresyon: dataclasses.replace() bildirilmemis (dinamik) alanlari
    # tasimaz — bu satir olmadan cache-hit'ler search.py'nin A* sezgi
    # sikilastirmasini sessizce kaybederdi (bkz. tileprovider.py'nin yorumu).
    provider = _make_provider()
    coords = [(1, 2)]
    first = provider._graph_for_coords(coords, bbox=(0, 0, 10, 10))
    second = provider._graph_for_coords(coords, bbox=(0, 0, 10, 10))
    assert first._shaped_min_info is not None
    assert second._shaped_min_info == first._shaped_min_info


def test_different_tile_sets_are_cached_independently():
    provider = _make_provider()
    provider._graph_for_coords([(1, 2)], bbox=(0, 0, 10, 10))
    provider._graph_for_coords([(3, 4)], bbox=(0, 0, 10, 10))
    assert provider.store.merge_calls == 2
    provider._graph_for_coords([(1, 2)], bbox=(0, 0, 10, 10))
    provider._graph_for_coords([(3, 4)], bbox=(0, 0, 10, 10))
    assert provider.store.merge_calls == 2  # both now cached


def test_graph_cache_evicts_oldest_entry_once_budget_is_exceeded():
    # Her sahte graph ~ (3*3*8) xyz + (4*8) indptr + (3*8) indices + (3*8) weights
    # + (3*3*4) keys bayt tasir — butceyi bilerek tam iki graf sigacak kadar
    # kucuk kesiyoruz, boylece ucuncu graf ilkini kesin olarak tahliye eder.
    provider = _make_provider()
    per_graph = 0
    provider._graph_for_coords([(1, 1)], bbox=(0, 0, 1, 1))
    from skypath.tileprovider import _graph_nbytes
    per_graph = _graph_nbytes(next(iter(provider._graph_cache.values())))
    provider.graph_cache_budget_bytes = int(per_graph * 2.5)
    provider._graph_for_coords([(2, 2)], bbox=(0, 0, 1, 1))
    provider._graph_for_coords([(3, 3)], bbox=(0, 0, 1, 1))
    assert provider._graph_evictions >= 1
    # Cache keys are tuple(sorted(coords)) — a tuple-of-tuples, e.g. ((3, 3),)
    # for a single-tile request, not the bare (3, 3) coordinate pair.
    assert ((1, 1),) not in provider._graph_cache
    assert ((3, 3),) in provider._graph_cache


def test_graph_larger_than_budget_is_returned_but_never_cached():
    provider = _make_provider(graph_cache_budget_bytes=1)
    coords = [(1, 2)]

    provider._graph_for_coords(coords, bbox=(0, 0, 10, 10))
    provider._graph_for_coords(coords, bbox=(0, 0, 10, 10))

    assert provider.store.merge_calls == 2
    assert provider._graph_cache == {}
    assert provider._graph_cache_bytes == 0
