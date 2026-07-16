"""Array tabanli A* (any-angle genis komsuluk grid'i uzerinde; belge §8).

Zigzag kaynakta 16-yon komsulukla kesilir (§6 secenek a); Theta* yerine bu +
cok-gecisli visibility shortcut kullanilir. Heuristic: admissible enerji alt
siniri (energy.heuristic).
"""
from __future__ import annotations

import heapq

import numpy as np

from .config import PlannerConfig
from .energy import heuristic
from .errors import NoPathError
from .gridgraph import GridGraph


def astar(
    graph: GridGraph,
    cfg: PlannerConfig,
    start_id: int,
    goal_id: int,
    extra_edges: dict[int, list[tuple[int, float]]] | None = None,
    blocked: np.ndarray | None = None,
    edge_blocked: np.ndarray | None = None,
    blocked_edges: set[tuple[int, int]] | None = None,
    xyz_override: dict[int, np.ndarray] | None = None,
) -> tuple[list[int], float, int]:
    """CSR graph + opsiyonel dinamik edge'ler uzerinde A*.

    extra_edges: sanal node'lar (start/goal) icin u -> [(v, w)] ek komsuluklar.
      Sanal node id'leri n_nodes ve uzeri olabilir; koordinatlari xyz_override'da.
    blocked: bool(n) node maskesi (zone).
    edge_blocked: bool(m) CSR edge maskesi (zone; indices ile hizali).
    blocked_edges: {(u,v)} gecici bloke yonlu edge'ler (lazy-repair icin).
    Donus: (node id yolu, toplam maliyet, expanded sayisi).
    """
    n = graph.n_nodes
    extra_edges = extra_edges or {}
    n_virtual = 0
    for u, lst in extra_edges.items():
        n_virtual = max(n_virtual, u - n + 1)
        for v, _ in lst:
            n_virtual = max(n_virtual, v - n + 1)
    ntot = n + n_virtual

    def coords(u: int) -> np.ndarray:
        if u >= n or (xyz_override and u in xyz_override):
            return xyz_override[u]
        return graph.xyz[u]

    goal_xyz = coords(goal_id)

    # heuristic on-hesabi: tum gercek node'lar icin tek vektorize geciste
    # (sorgu basina bir kez; expansion basina Python cagrisi yerine dizi erisimi)
    H = np.empty(ntot)
    H[:n] = heuristic(graph.xyz, goal_xyz, cfg) if n else 0.0
    if xyz_override:
        for u, p in xyz_override.items():
            H[u] = heuristic(p, goal_xyz, cfg)

    g = np.full(ntot, np.inf)
    parent = np.full(ntot, -1, np.int64)
    closed = np.zeros(ntot, bool)
    g[start_id] = 0.0
    heap: list[tuple[float, int, int]] = [(float(H[start_id]), 0, start_id)]
    counter = 1
    expanded = 0
    push = heapq.heappush

    while heap:
        f, _, u = heapq.heappop(heap)
        if closed[u]:
            continue
        closed[u] = True
        expanded += 1
        if u == goal_id:
            path = [u]
            while parent[u] >= 0:
                u = parent[u]
                path.append(u)
            path.reverse()
            return path, float(g[goal_id]), expanded

        gu = float(g[u])
        # CSR komsulari — vektorize relax (edge pozisyonuyla; zone edge maskesi)
        if u < n:
            s, e = int(graph.indptr[u]), int(graph.indptr[u + 1])
            nbrs = graph.indices[s:e]
            ws = graph.weights[s:e]
            if edge_blocked is not None:
                keep = ~edge_blocked[s:e]
                nbrs, ws = nbrs[keep], ws[keep]
            mask = ~closed[nbrs]
            if blocked is not None:
                mask &= ~blocked[nbrs]
            if blocked_edges:
                mask &= np.fromiter(
                    ((u, int(v)) not in blocked_edges for v in nbrs),
                    bool, count=len(nbrs),
                )
            ng = gu + ws
            better = mask & (ng < g[nbrs] - 1e-12)
            if better.any():
                vs, ngs = nbrs[better], ng[better]
                g[vs] = ngs
                parent[vs] = u
                fs = ngs + H[vs]
                for v, fv in zip(vs.tolist(), fs.tolist()):
                    push(heap, (fv, counter, v))
                    counter += 1

        # dinamik komsular (start/goal edge'leri — kisa liste, Python yeterli)
        for v, w in extra_edges.get(u, ()):
            if closed[v]:
                continue
            if blocked is not None and v < n and blocked[v]:
                continue
            if blocked_edges and (u, v) in blocked_edges:
                continue
            ngv = gu + w
            if ngv < g[v] - 1e-12:
                g[v] = ngv
                parent[v] = u
                push(heap, (ngv + float(H[v]), counter, v))
                counter += 1

    raise NoPathError(f"A* hedefe ulasamadi (expanded={expanded})")
