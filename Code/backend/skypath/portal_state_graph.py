"""Gerçek tile giriş/çıkış profillerinden yönlü üst-seviye state graph.

State ``(tx, ty, incoming_code)`` şeklindedir. Bir state'ten çıkış yönüne
gitmenin ağırlığı, offline profile'ın ölçtüğü gerçek tile-içi enerji + iki
sınır geçişini içerir. Start/goal endpoint attach maliyetleri runtime
entegrasyonunda bu state graph'a ayrı sanal state olarak eklenecektir.
"""
from __future__ import annotations

import heapq
import json
import math
from dataclasses import dataclass
from pathlib import Path


State = tuple[int, int, int]


def reverse_code(code: int) -> int:
    """Bir tile kenar-gecis yon kodunu (0-8, 3x3 komsuluk) komsu tile'daki karsiligina cevirir."""
    return 8 - int(code)


@dataclass(frozen=True)
class PortalStateResult:
    """`PortalStateGraph.shortest_path` sonucu: state dizisi, toplam maliyet, acilan state sayisi."""

    states: tuple[State, ...]
    cost: float
    expanded: int


class PortalStateGraph:
    """Profile artefaktı üzerinde Dijkstra; maliyetler gerçek enerji biriminde.

    `macro_profile_graph.py`'nin tile-granülerlik seviyesindeki eşdeğeri:
    10km'lik makro hücreler yerine, offline `portal_profiles.py` tarafından
    ölçülen gerçek tile giriş/çıkış maliyetlerinden bir üst-seviye state
    graph kurar. Şu an "shadow mode"da — ince aramaya sadece koridor
    önerisi sunar, kendisi asla nihai rota değildir (bkz. docs/MIMARI.md §2.4).
    """

    def __init__(self, payload: dict):
        if int(payload.get("artifact_version", -1)) != 1:
            raise ValueError("desteklenmeyen portal profile artifact sürümü")
        self.graph_version = str(payload.get("graph_version", ""))
        self._rows: dict[tuple[int, int, int], tuple[tuple[int, float], ...]] = {}
        for key, rows in payload.get("profiles", {}).items():
            tx, ty = (int(v) for v in key.split(","))
            grouped: dict[int, list[tuple[int, float]]] = {}
            for inc, out, cost in rows:
                grouped.setdefault(int(inc), []).append((int(out), float(cost)))
            for inc, values in grouped.items():
                self._rows[(tx, ty, inc)] = tuple(values)

    @classmethod
    def load(cls, path: str | Path, *, expected_graph_version: str | None = None) -> "PortalStateGraph":
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
        graph = cls(payload)
        if expected_graph_version is not None and graph.graph_version != expected_graph_version:
            raise ValueError("portal profile farklı resident graph sürümüne ait")
        return graph

    def neighbors(self, state: State):
        """Bir state'ten (tx, ty, giris_yonu) ulasilabilir komsu state'leri ve maliyetlerini uretir."""
        tx, ty, incoming = state
        for outgoing, cost in self._rows.get((tx, ty, incoming), ()):
            dx, dy = outgoing % 3 - 1, outgoing // 3 - 1
            # Çıkış, komşu tile için ters yönden giriş olur.
            yield (tx + dx, ty + dy, reverse_code(outgoing)), cost

    def states_for_tile(self, tile: tuple[int, int]) -> tuple[State, ...]:
        """Verilen tile koordinati icin bilinen tum (giris yonu) state'lerini doner."""
        tx, ty = tile
        return tuple(state for state in self._rows if state[0] == tx and state[1] == ty)

    def shortest_path(self, starts: dict[State, float], goals: set[State], *,
                      max_expanded: int = 1_000_000) -> PortalStateResult | None:
        """Endpoint maliyeti eklenmiş bir veya çoklu start state'ten query."""
        if not starts or not goals:
            return None
        dist: dict[State, float] = {}
        parent: dict[State, State] = {}
        heap: list[tuple[float, int, State]] = []
        counter = 0
        for state, cost in starts.items():
            if cost < dist.get(state, math.inf):
                dist[state] = float(cost)
                heapq.heappush(heap, (float(cost), counter, state))
                counter += 1
        expanded = 0
        while heap:
            cost, _, state = heapq.heappop(heap)
            if cost != dist.get(state):
                continue
            expanded += 1
            if expanded > max_expanded:
                return None
            if state in goals:
                path = [state]
                while state in parent:
                    state = parent[state]
                    path.append(state)
                return PortalStateResult(tuple(reversed(path)), cost, expanded)
            for nxt, edge_cost in self.neighbors(state):
                candidate = cost + edge_cost
                if candidate < dist.get(nxt, math.inf):
                    dist[nxt] = candidate
                    parent[nxt] = state
                    heapq.heappush(heap, (candidate, counter, nxt))
                    counter += 1
        return None
