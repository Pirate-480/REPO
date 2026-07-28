"""Tile giriş/çıkış portal profilleri için offline, kesin maliyet çekirdeği.

Bir profil ``(tile, giriş yönü, çıkış yönü)`` için gerçek tile-içi CSR
kenarlarında en düşük maliyeti tutar. Bu, tile-merkez yaklaşımından farklı
olarak tırmanış/iniş maliyetini içerir. Runtime'a bağlanmadan önce offline
artefakt ve korpus kabul testleriyle doğrulanmalıdır.
"""
from __future__ import annotations

import heapq

import numpy as np


def multi_source_dijkstra(indptr: np.ndarray, indices: np.ndarray, weights: np.ndarray,
                          initial: dict[int, float]) -> np.ndarray:
    """Küçük tile CSR'ında kesin yönlü Dijkstra; offline builder içindir."""
    n = len(indptr) - 1
    dist = np.full(n, np.inf, dtype=np.float64)
    heap: list[tuple[float, int]] = []
    for node, cost in initial.items():
        if 0 <= int(node) < n and float(cost) < dist[int(node)]:
            dist[int(node)] = float(cost)
            heapq.heappush(heap, (float(cost), int(node)))
    while heap:
        cost, u = heapq.heappop(heap)
        if cost != dist[u]:
            continue
        for edge in range(int(indptr[u]), int(indptr[u + 1])):
            v = int(indices[edge])
            candidate = cost + float(weights[edge])
            if candidate < dist[v]:
                dist[v] = candidate
                heapq.heappush(heap, (candidate, v))
    return dist


def internal_edges(tile: dict[str, np.ndarray], codes: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Sadece tile içinde kalan gerçek yönlü CSR kenarlarını çıkar."""
    degrees = np.diff(tile["indptr"]).astype(np.int64, copy=False)
    source = np.repeat(np.arange(len(degrees), dtype=np.int64), degrees)
    target = tile["target_local"].astype(np.int64, copy=False)
    mask = (codes == 4) & (target >= 0)
    src, dst, w = source[mask], target[mask], tile["weights"][mask]
    n = len(degrees)
    order = np.argsort(src, kind="stable")
    src, dst, w = src[order], dst[order], w[order]
    indptr = np.zeros(n + 1, np.int64)
    np.add.at(indptr, src + 1, 1)
    np.cumsum(indptr, out=indptr)
    return indptr, dst, w
