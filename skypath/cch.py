"""Yönlü enerji graphı için doğruluk-öncelikli Contraction Hierarchy spike.

ONEMLI: Bu modul HICBIR ZAMAN production'a baglanmadi ve baglanma plani
yoktur — 300 dugumluk resident alt-grafta olculdugunde duz Dijkstra'dan
~5.3x DAHA YAVAS cikti (witness-search/nested-dissection eksikligi
yuzunden CCH'in teorik avantaji bu haliyle gerceklesmiyor). Sadece
tarihsel referans/spike kod olarak tutulur (bkz. docs/MIMARI.md §5 ve
docs/history/HIZLANDIRMA_HIYERARSI_PLANI.md); yeni gelistirme icin
`search.py` (merged A*) veya `resident.py` (tile-native, uretimde asil
kullanilan) kullanilmalidir.

Bu mod henüz Türkiye resident graphına bağlı değildir. Ama shortcut üretimi,
iki yönlü upward query ve shortcut açılımının maliyet eşdeğerliğini küçük/orta
graphlarda kanıtlamak için gerçek CCH semantiğini uygular. Witness search
bilerek sonraki optimizasyon adımıdır; onsuz build daha fazla shortcut üretir
ama maliyeti değiştirmez.
"""
from __future__ import annotations

import heapq
import math
from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class CCHArc:
    """Tek bir contracted kenar/shortcut: maliyet + acilinca hangi orijinal
    dugum dizisine karsilik geldigi (dogruluk dogrulamasi icin saklanir;
    gercek bir production artifact'inda bunun yerine child edge id'leri
    tutulurdu, bkz. `_contract` icindeki not)."""

    cost: float
    path: tuple[int, ...]  # açılmış orijinal düğüm dizisi; spike doğruluk yüzeyi


@dataclass(frozen=True)
class CCHResult:
    """`ContractionHierarchy.query` sonucu: toplam maliyet, acilmis tam yol,
    ileri/geri aramada acilan dugum sayilari (performans karsilastirmasi icin)."""

    cost: float
    path: tuple[int, ...]
    expanded_forward: int
    expanded_backward: int


class ContractionHierarchy:
    """Kucuk/orta olcekli graflar icin CCH spike'i (yalniz dogruluk kaniti; performans icin degil).

    Insa sirasinda dugumler verilen `order`e gore (varsayilan: dereceye
    gore artan) tek tek "contract" edilir: bir dugum cikarilirken komsulari
    arasinda dogrudan bir kenar yoksa (ya da witness search bulamazsa) bir
    "shortcut" eklenir. Bu, sorguda sadece rank'i artan (forward) veya
    azalan (backward) kenarlarda iki-yonlu arama yapmayi mumkun kilar.
    """

    def __init__(self, n_nodes: int, edges: Iterable[tuple[int, int, float]],
                 order: Iterable[int] | None = None, witness_settle_limit: int = 0):
        self.n_nodes = int(n_nodes)
        self.witness_settle_limit = max(0, int(witness_settle_limit))
        if self.n_nodes <= 0:
            raise ValueError("n_nodes pozitif olmalı")
        self._edges: dict[tuple[int, int], CCHArc] = {}
        self._out: dict[int, set[int]] = {}
        for u, v, cost in edges:
            self._add_edge(int(u), int(v), CCHArc(float(cost), (int(u), int(v))))
        if order is None:
            degree = [0] * self.n_nodes
            for u, v in self._edges:
                degree[u] += 1; degree[v] += 1
            order = sorted(range(self.n_nodes), key=lambda x: (degree[x], x))
        order = tuple(int(v) for v in order)
        if set(order) != set(range(self.n_nodes)):
            raise ValueError("order her düğümü tam bir kez içermeli")
        self.rank = [0] * self.n_nodes
        for r, node in enumerate(order):
            self.rank[node] = r
        self.shortcut_count = 0
        self.witness_pruned = 0
        self._contract(order)
        self._build_upward()

    def _add_edge(self, u: int, v: int, arc: CCHArc) -> bool:
        if u == v:
            return False
        old = self._edges.get((u, v))
        if old is None or arc.cost < old.cost - 1e-12:
            self._edges[(u, v)] = arc
            self._out.setdefault(u, set()).add(v)
            return old is not None
        return False

    def _has_witness(self, source: int, target: int, limit: float, banned: int,
                     active: set[int]) -> bool:
        """Return whether an active path avoids ``banned`` within ``limit``."""
        direct = self._edges.get((source, target))
        if direct is not None and direct.cost <= limit + 1e-12:
            return True
        if self.witness_settle_limit == 0:
            return False
        heap = [(0.0, source)]
        dist = {source: 0.0}
        settled = 0
        while heap:
            cost, u = heapq.heappop(heap)
            if cost != dist.get(u):
                continue
            if cost > limit + 1e-12:
                return False
            settled += 1
            if settled > self.witness_settle_limit:
                return False
            if u == target:
                return True
            for b in self._out.get(u, ()):
                if b == banned or b not in active:
                    continue
                arc = self._edges[(u, b)]
                candidate = cost + arc.cost
                candidate = cost + arc.cost
                if candidate <= limit + 1e-12 and candidate < dist.get(b, math.inf):
                    dist[b] = candidate
                    heapq.heappush(heap, (candidate, b))
        return False

    def _contract(self, order: tuple[int, ...]) -> None:
        active = set(range(self.n_nodes))
        for v in order:
            incoming = [(u, arc) for (u, w), arc in self._edges.items() if w == v and u in active]
            outgoing = [(w, arc) for (u, w), arc in self._edges.items() if u == v and w in active]
            for u, left in incoming:
                for w, right in outgoing:
                    if u == w:
                        continue
                    # u -> v -> w shortcut'ı. path saklanır; runtime artifact
                    # sürümünde bu tuple yerine child edge id'leri tutulacaktır.
                    arc = CCHArc(left.cost + right.cost, left.path[:-1] + right.path)
                    if self._has_witness(u, w, arc.cost, v, active):
                        self.witness_pruned += 1
                        continue
                    old = self._edges.get((u, w))
                    if old is None or arc.cost < old.cost - 1e-12:
                        self._edges[(u, w)] = arc
                        self._out.setdefault(u, set()).add(w)
                        self.shortcut_count += 1
            active.remove(v)

    def _build_upward(self) -> None:
        self.forward: list[list[tuple[int, CCHArc]]] = [[] for _ in range(self.n_nodes)]
        self.backward: list[list[tuple[int, CCHArc]]] = [[] for _ in range(self.n_nodes)]
        for (u, v), arc in self._edges.items():
            if self.rank[u] < self.rank[v]:
                self.forward[u].append((v, arc))
            elif self.rank[u] > self.rank[v]:
                # Backward query v'den u'ya, orijinal arc u->v'nin tersinde
                # ilerler; path açılımı yine u->v yönünde saklı kalır.
                self.backward[v].append((u, arc))

    @staticmethod
    def _search(start: int, adjacency):
        dist = {start: 0.0}
        parent: dict[int, tuple[int, CCHArc]] = {}
        heap = [(0.0, start)]
        expanded = 0
        while heap:
            cost, u = heapq.heappop(heap)
            if cost != dist.get(u):
                continue
            expanded += 1
            for v, arc in adjacency[u]:
                candidate = cost + arc.cost
                if candidate < dist.get(v, math.inf):
                    dist[v] = candidate
                    parent[v] = (u, arc)
                    heapq.heappush(heap, (candidate, v))
        return dist, parent, expanded

    def query(self, source: int, target: int) -> CCHResult | None:
        """Iki-yonlu upward CCH sorgusu: source'tan forward, target'tan backward arar,
        en dusuk toplam maliyetli "meet" dugumunde birlestirir ve shortcut'lari
        orijinal dugum dizisine acar."""
        source, target = int(source), int(target)
        if source == target:
            return CCHResult(0.0, (source,), 0, 0)
        df, pf, ef = self._search(source, self.forward)
        db, pb, eb = self._search(target, self.backward)
        common = set(df).intersection(db)
        if not common:
            return None
        meet = min(common, key=lambda node: (df[node] + db[node], node))
        # forward parent: child -> (önceki, önceki->child arc)
        left = []
        u = meet
        while u != source:
            prev, arc = pf[u]
            left.append(arc.path)
            u = prev
        path = [source]
        for arc_path in reversed(left):
            path.extend(arc_path[1:])
        # backward parent: child -> (önceki(target tarafı), child->önceki arc)
        u = meet
        while u != target:
            nxt, arc = pb[u]
            path.extend(arc.path[1:])
            u = nxt
        return CCHResult(df[meet] + db[meet], tuple(path), ef, eb)
