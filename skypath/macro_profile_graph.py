"""Directed macro-cell profile graph used only to propose a search corridor.

The profiles are deliberately not a route.  A transition represents the cost
from a cell entry boundary to an exit boundary (including the exit cross-edge).
The fine 3-D search and its validation gates remain authoritative.
"""
from __future__ import annotations

import heapq
import json
import math
from dataclasses import dataclass
from pathlib import Path


Cell = tuple[int, int]
State = tuple[int, int, int]
ARTIFACT_VERSION = 1


def reverse_direction(direction: int) -> int:
    """3x3 komsuluk yon kodunu (0-8) komsu hucredeki karsiligina cevirir."""
    return 8 - int(direction)


@dataclass(frozen=True)
class MacroProfileResult:
    """`MacroProfileGraph.query` sonucu: gecilen hucre dizisi, toplam maliyet, acilan state sayisi."""

    cells: tuple[Cell, ...]
    cost: float
    expanded: int


class MacroProfileGraph:
    """A* over ``(cell, incoming_direction)`` states.

    `macro_guide.py`'deki basit hucre-komsuluk grafigin daha zengin bir
    surumu: hucreler arasi gecis maliyeti sadece hucre merkezleri arasi
    mesafe degil, giris/cikis sinir yonune bagli gercek profil maliyetidir.
    Su an "shadow mode"da — sadece ince 3B aramaya koridor onerir, kendisi
    hicbir zaman nihai rota olarak kullanilmaz (bkz. docs/MIMARI.md §2.4).
    """

    def __init__(self, payload: dict):
        if int(payload.get("artifact_version", -1)) != ARTIFACT_VERSION:
            raise ValueError("unsupported macro profile artifact version")
        if not payload.get("complete", False):
            raise ValueError("incomplete macro profile artifact")
        self.graph_version = str(payload.get("graph_version", ""))
        self.cell_m = float(payload["cell_m"])
        self.cost_per_m = float(payload.get("cost_per_m", 0.0))
        self._rows: dict[State, tuple[tuple[int, float], ...]] = {}
        for key, rows in payload.get("profiles", {}).items():
            x, y = (int(v) for v in key.split(","))
            grouped: dict[int, list[tuple[int, float]]] = {}
            for incoming, outgoing, cost in rows:
                grouped.setdefault(int(incoming), []).append((int(outgoing), float(cost)))
            for incoming, values in grouped.items():
                self._rows[(x, y, incoming)] = tuple(values)

    @classmethod
    def load(cls, path: str | Path, *, expected_graph_version: str | None = None) -> "MacroProfileGraph":
        graph = cls(json.loads(Path(path).read_text(encoding="utf-8")))
        if expected_graph_version is not None and graph.graph_version != expected_graph_version:
            raise ValueError("macro profile belongs to a different resident graph")
        return graph

    def states_for_cell(self, cell: Cell) -> tuple[State, ...]:
        """Verilen makro hucre icin bilinen tum (giris yonu) state'lerini doner."""
        return tuple(state for state in self._rows if state[:2] == cell)

    def query(self, start: Cell, goal: Cell, *, max_expanded: int = 250_000) -> MacroProfileResult | None:
        """start->goal hucreleri arasinda A* ile koridor hucre dizisi arar.

        Baslangic hucresinin fiziksel bir "giris sinirir" olmadigi icin, o
        hucrenin butun gecerli giris siniflari 0 maliyetle tohumlanir — bu
        graf sadece bir koridor ipucu oldugundan bu muhafazakar (fazla
        iyimser olmayan) bir yaklasimdir. `max_expanded` asilirsa arama
        vazgecer ve `None` doner (koridor onerisi olmadan devam edilir).
        """
        if start == goal:
            return MacroProfileResult((start,), 0.0, 0)
        starts = self.states_for_cell(start)
        goals = set(self.states_for_cell(goal))
        if not starts or not goals:
            return None
        # Start has no physical incoming boundary.  Seeding all valid entry
        # classes is conservative because this graph is only a corridor hint.
        dist = {state: 0.0 for state in starts}
        parent: dict[State, State] = {}
        counter = 0
        heap: list[tuple[float, float, int, State]] = []

        def heuristic(state: State) -> float:
            if self.cost_per_m <= 0:
                return 0.0
            return math.hypot(state[0] - goal[0], state[1] - goal[1]) * self.cell_m * self.cost_per_m

        for state in starts:
            heapq.heappush(heap, (heuristic(state), 0.0, counter, state))
            counter += 1
        expanded = 0
        while heap:
            _, cost, _, state = heapq.heappop(heap)
            if cost != dist.get(state):
                continue
            expanded += 1
            if expanded > max_expanded:
                return None
            if state in goals:
                states = [state]
                while state in parent:
                    state = parent[state]
                    states.append(state)
                states.reverse()
                return MacroProfileResult(tuple(dict.fromkeys((s[0], s[1]) for s in states)), cost, expanded)
            for outgoing, weight in self._rows.get(state, ()):
                dx, dy = outgoing % 3 - 1, outgoing // 3 - 1
                if dx == 0 and dy == 0:
                    continue
                nxt = (state[0] + dx, state[1] + dy, reverse_direction(outgoing))
                candidate = cost + weight
                if candidate < dist.get(nxt, math.inf):
                    dist[nxt] = candidate
                    parent[nxt] = state
                    heapq.heappush(heap, (candidate + heuristic(nxt), candidate, counter, nxt))
                    counter += 1
        return None
