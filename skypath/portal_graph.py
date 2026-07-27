"""Offline tile/portal rehberi.

Bu modül bir rota çözmez. Statik resident CSR'daki gerçek cross-tile
kenarlardan küçük bir tile graph üretir ve yalnızca tile-native A*'ın bakacağı
koridoru önerir. Asıl rota hâlâ gerçek 3B kenarlarda aranır ve Validator'dan
geçer; rehber bulunamazsa çağıran mevcut koridora geri dönmelidir.
"""
from __future__ import annotations

import hashlib
import heapq
import json
import math
from dataclasses import dataclass
from pathlib import Path


ARTIFACT_VERSION = 1
Tile = tuple[int, int]


@dataclass(frozen=True)
class PortalGuideResult:
    """`TilePortalGraph.tile_path` sonucu: onerilen tile dizisi ve acilan tile sayisi."""

    tiles: tuple[Tile, ...]
    expanded: int


class TilePortalGraph:
    """Sadece gerçek tile geçişlerinden oluşan yönlü üst graph."""

    def __init__(self, payload: dict):
        if int(payload.get("artifact_version", -1)) != ARTIFACT_VERSION:
            raise ValueError("desteklenmeyen portal artifact sürümü")
        self.payload = payload
        self.graph_version = str(payload.get("graph_version", ""))
        self.tile_size_m = float(payload["tile_size_m"])
        self.cost_per_m = float(payload.get("guide_cost_model", {}).get("c_shaped_cost_per_m", 0.0))
        self._adj: dict[Tile, tuple[tuple[Tile, float], ...]] = {}
        for key, edges in payload["adjacency"].items():
            tx, ty = (int(v) for v in key.split(","))
            self._adj[(tx, ty)] = tuple(((int(e[0]), int(e[1])), float(e[2])) for e in edges)

    @staticmethod
    def _key(tile: Tile) -> str:
        return f"{tile[0]},{tile[1]}"

    @classmethod
    def load(cls, path: str | Path, *, expected_graph_version: str | None = None) -> "TilePortalGraph":
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
        out = cls(payload)
        if expected_graph_version is not None and out.graph_version != expected_graph_version:
            raise ValueError("portal artifact farklı resident graph sürümüne ait")
        return out

    def tile_path(self, start: Tile, goal: Tile, *, max_expanded: int = 100_000) -> PortalGuideResult | None:
        """Yönlü tile graph üzerinde A*; maliyet yalnızca koridor rehberidir."""
        if start == goal:
            return PortalGuideResult((start,), 0)
        if start not in self._adj or goal not in self._adj:
            return None

        def h(tile: Tile) -> float:
            # Aynı enerji birimi. Eski/deneysel artefakt cost_per_m taşımıyorsa
            # 0 ile Dijkstra davranışı güvenli fallback'tir.
            return math.hypot(tile[0] - goal[0], tile[1] - goal[1]) * self.tile_size_m * self.cost_per_m

        g = {start: 0.0}
        parent: dict[Tile, Tile] = {}
        closed: set[Tile] = set()
        heap = [(h(start), 0.0, 0, start)]
        counter = 1
        expanded = 0
        while heap:
            _, _, _, u = heapq.heappop(heap)
            if u in closed:
                continue
            closed.add(u)
            expanded += 1
            if expanded > max_expanded:
                return None
            if u == goal:
                path = [u]
                while u in parent:
                    u = parent[u]
                    path.append(u)
                return PortalGuideResult(tuple(reversed(path)), expanded)
            for v, weight in self._adj.get(u, ()):
                if v in closed:
                    continue
                cand = g[u] + weight
                if cand < g.get(v, math.inf):
                    g[v] = cand
                    parent[v] = u
                    heapq.heappush(heap, (cand + h(v), cand, counter, v))
                    counter += 1
        return None

    def expand_with_halo(self, path: tuple[Tile, ...], halo: int = 1) -> frozenset[Tile]:
        """Portal yolu çevresindeki gerçek graph tile'larını döndürür."""
        if halo < 0:
            raise ValueError("halo negatif olamaz")
        known = set(self._adj)
        return frozenset(
            (tx + dx, ty + dy)
            for tx, ty in path
            for dx in range(-halo, halo + 1)
            for dy in range(-halo, halo + 1)
            if (tx + dx, ty + dy) in known
        )


def graph_version_from_manifest(manifest: dict) -> str:
    """Resident binary SHA + schema ile deterministic uyumluluk anahtarı."""
    raw = json.dumps({
        "binary_sha256": manifest.get("binary_sha256"),
        "format_version": manifest.get("format_version"),
        "tile_count": len(manifest.get("tiles", {})),
    }, sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def artifact_payload(*, graph_version: str, tile_size_m: float,
                     adjacency: dict[Tile, dict[Tile, float]]) -> dict:
    """Builder'ın yazacağı JSON-uyumlu, deterministic payload."""
    return {
        "artifact_version": ARTIFACT_VERSION,
        "graph_version": graph_version,
        "tile_size_m": float(tile_size_m),
        "adjacency": {
            f"{tile[0]},{tile[1]}": [
                [target[0], target[1], round(float(cost), 6)]
                for target, cost in sorted(edges.items())
            ]
            for tile, edges in sorted(adjacency.items())
        },
    }
