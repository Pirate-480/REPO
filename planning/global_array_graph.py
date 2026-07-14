from __future__ import annotations

import heapq
import math
import numpy as np
import pipeline_config
from hierarchical_roadmap import macro_hub_lower_bound


class AStarResult(tuple):
    def __new__(cls, path, cost, status):
        obj = tuple.__new__(cls, (path, cost))
        obj.status = status
        return obj

    def __repr__(self):
        return f"AStarResult(path={self[0]}, cost={self[1]}, status={self.status!r})"


class ArrayGraph:
    """Compact adjacency-list search backend for the global PRM graph."""

    def __init__(
        self,
        graph,
        coords=None,
        config=None,
        node_to_cell=None,
        hub_labels=None,
        landmark_distances=None,
    ):
        self.config = config if config is not None else pipeline_config.CONFIG
        self.node_to_cell = node_to_cell
        self.hub_labels = hub_labels
        self.landmark_distances = None
        if landmark_distances is not None:
            distances = np.asarray(landmark_distances, dtype=np.float64)
            if distances.ndim != 2:
                raise ValueError("landmark_distances must have shape (landmarks, nodes)")
            self.landmark_distances = distances
        self.last_stats = {}

        # Duck-typing check for CSRCorridorGraph
        if hasattr(graph, "csr_offsets"):
            self.is_csr = True
            self.node_ids = graph.node_ids
            self.node_to_local = graph.node_to_local
            self.coords = graph.coords
            self.csr_offsets = graph.csr_offsets
            self.csr_targets = graph.csr_targets
            self.csr_weights = graph.csr_weights
            self.edge_mask = graph.edge_mask
            self.virtual_adj = graph.virtual_adj
            self.virtual_coords = graph.virtual_coords
            if self.landmark_distances is not None and self.landmark_distances.shape[1] != len(self.node_ids):
                raise ValueError("landmark_distances node dimension does not match CSR graph")
            return

        self.is_csr = False
        self.node_ids = sorted(int(node) for node in graph.nodes if isinstance(node, (int, np.integer)))
        self.node_to_local = {node_id: idx for idx, node_id in enumerate(self.node_ids)}
        self.coords = np.empty((len(self.node_ids), 3), dtype=float)
        for node_id, idx in self.node_to_local.items():
            self.coords[idx] = coords[node_id]

        self.adj = [[] for _ in range(len(self.node_ids))]
        for u_id in self.node_ids:
            u_local = self.node_to_local[u_id]
            for v_id, weight in graph.adj[u_id].items():
                if isinstance(v_id, (int, np.integer)) and int(v_id) in self.node_to_local:
                    v_local = self.node_to_local[int(v_id)]
                    self.adj[u_local].append((v_local, float(weight.get("weight", weight))))
        
        self.virtual_nodes = set()
        self.virtual_coords = {}
        self.virtual_adj = {}

    def add_virtual_node(self, node_id, coord):
        self.virtual_nodes.add(node_id)
        self.virtual_coords[node_id] = np.asarray(coord, dtype=float)

    def add_virtual_edge(self, u, v, weight):
        if u not in self.virtual_adj:
            self.virtual_adj[u] = []
        self.virtual_adj[u].append((v, float(weight)))
        if v not in self.virtual_adj:
            self.virtual_adj[v] = []
        self.virtual_adj[v].append((u, float(weight)))

    def clear_virtual_graph(self):
        self.virtual_nodes.clear()
        self.virtual_coords.clear()
        self.virtual_adj.clear()

    def _reset_stats(self, key, **kwargs):
        self.last_stats = {
            "search_key": key,
            "heap_pops": 0,
            "expanded_nodes": 0,
            "edge_relaxations": 0,
            "allowed_ids_count": len(kwargs["allowed_ids"]) if kwargs.get("allowed_ids") is not None else None,
            "blocked_nodes_count": len(kwargs["blocked_nodes"]) if kwargs.get("blocked_nodes") is not None else None,
            "blocked_edges_count": len(kwargs["blocked_edges"]) if kwargs.get("blocked_edges") is not None else None,
        }

    def _push(self, heap, item):
        heapq.heappush(heap, item)

    def _blocked_sets(self, blocked_nodes, blocked_edges):
        blocked_local_nodes = set()
        if blocked_nodes is not None:
            for node_id in blocked_nodes:
                if isinstance(node_id, (int, np.integer)) and int(node_id) in self.node_to_local:
                    blocked_local_nodes.add(self.node_to_local[int(node_id)])
                else:
                    blocked_local_nodes.add(node_id)

        blocked_local_edges = set()
        if blocked_edges is not None:
            for u, v in blocked_edges:
                u_local = self.node_to_local.get(int(u)) if isinstance(u, (int, np.integer)) else u
                v_local = self.node_to_local.get(int(v)) if isinstance(v, (int, np.integer)) else v
                if u_local is not None and v_local is not None:
                    blocked_local_edges.add((min(u_local, v_local), max(u_local, v_local)))
        return blocked_local_nodes, blocked_local_edges

    def dijkstra(
        self,
        start_edges,
        goal_edges=None,
        max_cost=math.inf,
        allowed_ids=None,
        blocked_nodes=None,
        blocked_edges=None,
    ):
        self._reset_stats("dijkstra", allowed_ids=allowed_ids, blocked_nodes=blocked_nodes, blocked_edges=blocked_edges)
        if self.coords is None:
            return {}, {}

        # Route-query mode: compute the exact shortest path between virtual
        # endpoint connector sets.  Older callers may omit goal_edges and keep
        # using this method as a distance-map primitive.
        route_query = goal_edges is not None and not isinstance(goal_edges, (int, float, np.number))
        if not route_query and isinstance(goal_edges, (int, float, np.number)):
            max_cost = float(goal_edges)
            goal_edges = None

        blocked_local_nodes, blocked_local_edges = self._blocked_sets(blocked_nodes, blocked_edges)
        allowed = None
        if allowed_ids is not None:
            allowed = {
                self.node_to_local[int(node_id)]
                for node_id in allowed_ids
                if isinstance(node_id, (int, np.integer)) and int(node_id) in self.node_to_local
            }

        goal_cost = {}
        if route_query:
            for node_id, cost in goal_edges:
                local = self.node_to_local.get(int(node_id)) if isinstance(node_id, (int, np.integer)) else node_id
                if local is None or local in blocked_local_nodes:
                    continue
                if allowed is not None and local not in allowed:
                    continue
                goal_cost[local] = min(float(cost), goal_cost.get(local, math.inf))
            if not goal_cost:
                return AStarResult(None, math.inf, "INVALID_ENDPOINT")

        heap = []
        dist = {}
        parent = {}
        best_node = None
        best_total = math.inf
        for node_id, cost in start_edges:
            local = self.node_to_local.get(int(node_id)) if isinstance(node_id, (int, np.integer)) else node_id
            if local is None:
                continue
            if local in blocked_local_nodes:
                continue
            if allowed is not None and local not in allowed:
                continue
            cost = float(cost)
            if cost < dist.get(local, math.inf):
                dist[local] = cost
                parent[local] = None
                self._push(heap, (cost, local))

        while heap:
            cost, node = heapq.heappop(heap)
            self.last_stats["heap_pops"] += 1
            if cost != dist.get(node):
                continue
            self.last_stats["expanded_nodes"] += 1
            if cost >= max_cost or (route_query and cost >= best_total):
                break

            if route_query and node in goal_cost:
                total = cost + goal_cost[node]
                if total < best_total:
                    best_total = total
                    best_node = node
                continue

            if self.is_csr and isinstance(node, int):
                start_idx = int(self.csr_offsets[node])
                end_idx = int(self.csr_offsets[node + 1])
                if self.edge_mask is None:
                    base_neighbors = (
                        (int(self.csr_targets[idx]), float(self.csr_weights[idx]))
                        for idx in range(start_idx, end_idx)
                    )
                else:
                    base_neighbors = (
                        (int(self.csr_targets[idx]), float(self.csr_weights[idx]))
                        for idx in range(start_idx, end_idx)
                        if self.edge_mask[idx]
                    )
            elif not self.is_csr and isinstance(node, int):
                base_neighbors = iter(self.adj[node])
            else:
                base_neighbors = iter(())

            for nbr, weight in base_neighbors:
                if nbr in blocked_local_nodes:
                    continue
                edge_key = (min(node, nbr), max(node, nbr)) if isinstance(node, int) and isinstance(nbr, int) else None
                if edge_key is not None and edge_key in blocked_local_edges:
                    continue
                if allowed is not None and nbr not in allowed:
                    continue
                new_cost = cost + weight
                if new_cost < dist.get(nbr, math.inf):
                    dist[nbr] = new_cost
                    parent[nbr] = node
                    self.last_stats["edge_relaxations"] += 1
                    self._push(heap, (new_cost, nbr))

            for nbr_id, weight in self.virtual_adj.get(node, ()):
                if isinstance(nbr_id, (int, np.integer)):
                    nbr = self.node_to_local.get(int(nbr_id))
                    if nbr is None:
                        continue
                else:
                    nbr = nbr_id
                    if nbr not in self.virtual_coords:
                        continue
                if nbr in blocked_local_nodes:
                    continue
                edge_key = (min(node, nbr), max(node, nbr)) if isinstance(node, int) and isinstance(nbr, int) else None
                if edge_key is not None and edge_key in blocked_local_edges:
                    continue
                if allowed is not None and nbr not in allowed:
                    continue
                new_cost = cost + float(weight)
                if new_cost < dist.get(nbr, math.inf):
                    dist[nbr] = new_cost
                    parent[nbr] = node
                    self.last_stats["edge_relaxations"] += 1
                    self._push(heap, (new_cost, nbr))

        if not route_query:
            return dist, parent
        if best_node is None:
            return AStarResult(None, math.inf, "NO_PATH")
        path = []
        node = best_node
        while node is not None:
            path.append(node)
            node = parent[node]
        path.reverse()
        return AStarResult(path, best_total, "FOUND")

    def _energy_lower_bound(self, a, b):
        dx = float(a[0]) - float(b[0])
        dy = float(a[1]) - float(b[1])
        horizontal = math.hypot(dx, dy)
        vertical = float(b[2]) - float(a[2])
        if vertical <= 0.0:
            return horizontal
        gamma = self.config.gamma_max_deg * math.pi / 180.0
        min_climb_dist = vertical / math.tan(gamma)
        if horizontal >= min_climb_dist:
            return horizontal
        return min_climb_dist

    def _macro_hub_lower_bound(self, local, goal_cell):
        if self.hub_labels is None or goal_cell is None:
            return 0.0
        # hub_labels, hierarchical_roadmap.build_macro_hub_labels'in ürettiği
        # DÜZ BİR DICT'tir ("version"/"hubs"/"distances"/"all_pairs" anahtarlı,
        # bkz. o modülün docstring'i) — bir .query_lower_bound() metoduna
        # sahip bir nesne DEĞİL. Eski kod burada öyle bir metodu çağırıyordu
        # ("'dict' object has no attribute 'query_lower_bound'" ile her
        # mission planlamasını çökertiyordu) — aynı hesaplamayı yapan
        # standalone fonksiyona yönlendirildi.
        return macro_hub_lower_bound(self.hub_labels, local, goal_cell)

    def astar(
        self,
        start_edges,
        goal_edges,
        goal_coord,
        allowed_ids=None,
        blocked_nodes=None,
        blocked_edges=None,
        goal_cell=None,
    ):
        self._reset_stats("astar", allowed_ids=allowed_ids, blocked_nodes=blocked_nodes, blocked_edges=blocked_edges)
        if self.coords is None:
            return AStarResult(None, math.inf, "GRAPH_NOT_READY")

        targets = {
            self.node_to_local[int(node_id)]
            for node_id, _ in goal_edges
            if isinstance(node_id, (int, np.integer)) and int(node_id) in self.node_to_local
        }
        for node_id, _ in goal_edges:
            if not isinstance(node_id, (int, np.integer)):
                targets.add(node_id)

        if not targets:
            return AStarResult(None, math.inf, "INVALID_ENDPOINT")
        blocked_local_nodes, blocked_local_edges = self._blocked_sets(blocked_nodes, blocked_edges)
        targets.difference_update(blocked_local_nodes)
        if not targets:
            return AStarResult(None, math.inf, "INVALID_ENDPOINT")
        allowed = None
        if allowed_ids is not None:
            allowed = {
                self.node_to_local[int(node_id)]
                for node_id in allowed_ids
                if isinstance(node_id, (int, np.integer)) and int(node_id) in self.node_to_local
            }

        goal_cost = {}
        for node_id, cost in goal_edges:
            local = self.node_to_local.get(int(node_id)) if isinstance(node_id, (int, np.integer)) else node_id
            if local is not None:
                goal_cost[local] = min(float(cost), goal_cost.get(local, math.inf))

        landmark_goal_distances = None
        if self.landmark_distances is not None and goal_cost:
            landmark_goal_distances = np.full(self.landmark_distances.shape[0], np.inf, dtype=np.float64)
            for local, connector_cost in goal_cost.items():
                if not isinstance(local, int):
                    continue
                candidate = self.landmark_distances[:, local].astype(np.float64) + float(connector_cost)
                landmark_goal_distances = np.minimum(landmark_goal_distances, candidate)

        goal_coord = np.asarray(goal_coord, dtype=float)

        def heuristic(local):
            if isinstance(local, int):
                node_coord = self.coords[local]
            else:
                node_coord = self.virtual_coords[local]
            energy_lb = self._energy_lower_bound(node_coord, goal_coord)
            hub_lb = self._macro_hub_lower_bound(local, goal_cell) if isinstance(local, int) else 0.0
            alt_lb = 0.0
            if isinstance(local, int) and landmark_goal_distances is not None:
                node_distances = self.landmark_distances[:, local]
                for idx in range(len(landmark_goal_distances)):
                    forward_goal = landmark_goal_distances[idx]
                    forward_node = node_distances[idx]
                    if math.isfinite(forward_goal) and math.isfinite(forward_node):
                        alt_lb = max(alt_lb, float(forward_goal - forward_node))
            return max(energy_lb, hub_lb, alt_lb)

        heap = []
        dist = {}
        parent = {}
        for node_id, cost in start_edges:
            local = self.node_to_local.get(int(node_id)) if isinstance(node_id, (int, np.integer)) else node_id
            if local is None:
                continue
            if local in blocked_local_nodes:
                continue
            if allowed is not None and local not in allowed:
                continue
            cost = float(cost)
            if cost < dist.get(local, math.inf):
                dist[local] = cost
                parent[local] = None
                self._push(heap, (cost + heuristic(local), cost, local))

        best_node = None
        best_total = math.inf
        while heap:
            priority, cost, node = heapq.heappop(heap)
            self.last_stats["heap_pops"] += 1
            if cost != dist.get(node):
                continue
            self.last_stats["expanded_nodes"] += 1
            if priority >= best_total:
                break
            if node in goal_cost:
                total = cost + goal_cost[node]
                if total < best_total:
                    best_total = total
                    best_node = node
                continue

            if self.is_csr and isinstance(node, int):
                start_idx = int(self.csr_offsets[node])
                end_idx = int(self.csr_offsets[node + 1])
                if self.edge_mask is None:
                    base_neighbors = (
                        (int(self.csr_targets[idx]), float(self.csr_weights[idx]))
                        for idx in range(start_idx, end_idx)
                    )
                else:
                    base_neighbors = (
                        (int(self.csr_targets[idx]), float(self.csr_weights[idx]))
                        for idx in range(start_idx, end_idx)
                        if self.edge_mask[idx]
                    )
            elif not self.is_csr and isinstance(node, int):
                base_neighbors = iter(self.adj[node])
            else:
                base_neighbors = iter(())

            for nbr, weight in base_neighbors:
                if nbr in blocked_local_nodes:
                    continue
                edge_key = (min(node, nbr), max(node, nbr)) if isinstance(node, int) and isinstance(nbr, int) else None
                if edge_key is not None and edge_key in blocked_local_edges:
                    continue
                if allowed is not None and nbr not in allowed and nbr not in targets:
                    continue
                new_cost = cost + weight
                if new_cost < dist.get(nbr, math.inf):
                    dist[nbr] = new_cost
                    parent[nbr] = node
                    self.last_stats["edge_relaxations"] += 1
                    self._push(heap, (new_cost + heuristic(nbr), new_cost, nbr))

            for nbr_id, weight in self.virtual_adj.get(node, ()):
                if isinstance(nbr_id, (int, np.integer)):
                    nbr = self.node_to_local.get(int(nbr_id))
                    if nbr is None:
                        continue
                else:
                    nbr = nbr_id
                    if nbr not in self.virtual_coords:
                        continue
                if nbr in blocked_local_nodes:
                    continue
                edge_key = (min(node, nbr), max(node, nbr)) if isinstance(node, int) and isinstance(nbr, int) else None
                if edge_key is not None and edge_key in blocked_local_edges:
                    continue
                if allowed is not None and nbr not in allowed and nbr not in targets:
                    continue
                new_cost = cost + float(weight)
                if new_cost < dist.get(nbr, math.inf):
                    dist[nbr] = new_cost
                    parent[nbr] = node
                    self.last_stats["edge_relaxations"] += 1
                    self._push(heap, (new_cost + heuristic(nbr), new_cost, nbr))

        if best_node is None:
            status = "NO_PATH" if dist else "INVALID_ENDPOINT"
            return AStarResult(None, math.inf, status)

        path = []
        node = best_node
        while node is not None:
            path.append(node)
            node = parent[node]
        path.reverse()
        return AStarResult(path, best_total, "FOUND")

    def get_last_stats(self):
        return dict(self.last_stats)
