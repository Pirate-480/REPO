from __future__ import annotations

import heapq
import math
import numpy as np
import pipeline_config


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
        landmark_reverse_distances=None,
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
        self.landmark_reverse_distances = None
        if landmark_reverse_distances is not None:
            reverse_distances = np.asarray(landmark_reverse_distances, dtype=np.float64)
            if self.landmark_distances is None or reverse_distances.shape != self.landmark_distances.shape:
                raise ValueError("landmark_reverse_distances must match landmark_distances")
            self.landmark_reverse_distances = reverse_distances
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
            self.virtual_adj = graph.virtual_adj
            self.virtual_coords = graph.virtual_coords
            if self.landmark_distances is not None and self.landmark_distances.shape[1] != len(self.node_ids):
                raise ValueError("landmark_distances node dimension does not match CSR graph")
            return

        self.is_csr = False
        self.node_ids = sorted(int(node) for node in graph.nodes if isinstance(node, (int, np.integer)))
        self.node_to_local = {node_id: idx for idx, node_id in enumerate(self.node_ids)}
        self.coords = None if coords is None else np.asarray([coords[node_id] for node_id in self.node_ids], dtype=float)
        self.adj = [[] for _ in self.node_ids]
        
        # Virtual placeholder maps for compatibility
        self.virtual_adj = {}
        self.virtual_coords = {}

        if self.landmark_distances is not None and self.landmark_distances.shape[1] != len(self.node_ids):
            raise ValueError("landmark_distances node dimension does not match graph")

        for u, v, data in graph.edges(data=True):
            if not isinstance(u, (int, np.integer)) or not isinstance(v, (int, np.integer)):
                continue
            lu = self.node_to_local.get(int(u))
            lv = self.node_to_local.get(int(v))
            if lu is None or lv is None:
                continue
            weight = float(data.get("weight", 1.0))
            self.adj[lu].append((lv, weight))
            self.adj[lv].append((lu, weight))

    def _reset_stats(self, backend, allowed_ids=None, blocked_nodes=None, blocked_edges=None):
        self.last_stats = {
            "backend": backend,
            "nodes": len(self.node_ids),
            "allowed_nodes": None if allowed_ids is None else len(allowed_ids),
            "blocked_nodes": 0 if blocked_nodes is None else len(blocked_nodes),
            "blocked_edges": 0 if blocked_edges is None else len(blocked_edges),
            "heap_pushes": 0,
            "heap_pops": 0,
            "expanded_nodes": 0,
            "edge_relaxations": 0,
        }

    def _push(self, heap, item):
        heapq.heappush(heap, item)
        self.last_stats["heap_pushes"] += 1

    def get_last_stats(self):
        return dict(self.last_stats)

    def _blocked_sets(self, blocked_nodes=None, blocked_edges=None):
        blocked_local_nodes = set()
        if blocked_nodes:
            blocked_local_nodes = {
                self.node_to_local[int(node_id)]
                for node_id in blocked_nodes
                if int(node_id) in self.node_to_local
            }
        blocked_local_edges = set()
        if blocked_edges:
            for u, v in blocked_edges:
                lu = self.node_to_local.get(int(u))
                lv = self.node_to_local.get(int(v))
                if lu is not None and lv is not None:
                    blocked_local_edges.add((min(lu, lv), max(lu, lv)))
        return blocked_local_nodes, blocked_local_edges

    def dijkstra(self, start_edges, goal_edges, allowed_ids=None, blocked_nodes=None, blocked_edges=None):
        self._reset_stats("dijkstra", allowed_ids=allowed_ids, blocked_nodes=blocked_nodes, blocked_edges=blocked_edges)
        targets = {self.node_to_local[int(node_id)] for node_id, _ in goal_edges if int(node_id) in self.node_to_local}
        if not targets:
            return None, math.inf
        blocked_local_nodes, blocked_local_edges = self._blocked_sets(blocked_nodes, blocked_edges)
        targets.difference_update(blocked_local_nodes)
        if not targets:
            return None, math.inf
        allowed = None
        if allowed_ids is not None:
            allowed = {self.node_to_local[int(node_id)] for node_id in allowed_ids if int(node_id) in self.node_to_local}

        goal_cost = {}
        for node_id, cost in goal_edges:
            local = self.node_to_local.get(int(node_id))
            if local is not None:
                goal_cost[local] = min(float(cost), goal_cost.get(local, math.inf))

        heap = []
        dist = {}
        parent = {}
        for node_id, cost in start_edges:
            local = self.node_to_local.get(int(node_id))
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

        best_node = None
        best_total = math.inf
        while heap:
            cost, node = heapq.heappop(heap)
            self.last_stats["heap_pops"] += 1
            if cost != dist.get(node):
                continue
            self.last_stats["expanded_nodes"] += 1
            if node in goal_cost:
                total = cost + goal_cost[node]
                if total < best_total:
                    best_total = total
                    best_node = node
                if cost >= best_total:
                    break
            
            # Fetch neighbors from either CSR or adj list
            neighbors_list = []
            if self.is_csr and isinstance(node, int):
                start_idx = self.csr_offsets[node]
                end_idx = self.csr_offsets[node + 1]
                for idx in range(start_idx, end_idx):
                    neighbors_list.append((int(self.csr_targets[idx]), float(self.csr_weights[idx])))
            elif not self.is_csr:
                neighbors_list = self.adj[node]
                
            # Add virtual neighbors if any
            if node in self.virtual_adj:
                for nbr_id, weight in self.virtual_adj[node]:
                    if isinstance(nbr_id, (int, np.integer)):
                        nbr_val = self.node_to_local.get(int(nbr_id))
                        if nbr_val is not None:
                            neighbors_list.append((nbr_val, weight))
                    else:
                        neighbors_list.append((nbr_id, weight))

            for nbr, weight in neighbors_list:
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
                    self._push(heap, (new_cost, nbr))

        if best_node is None:
            return None, math.inf

        path = []
        node = best_node
        while node is not None:
            path.append(node)
            node = parent[node]
        path.reverse()
        return path, best_total

    def _energy_lower_bound(self, a, b):
        dx = float(b[0]) - float(a[0])
        dy = float(b[1]) - float(a[1])
        dz = float(b[2]) - float(a[2])
        d3d = math.sqrt(dx * dx + dy * dy + dz * dz)
        if d3d < 1e-6:
            return 0.0

        d2d = math.hypot(dx, dy)
        t = d3d / self.config.v_cruise
        vh = d2d / t if t > 1e-9 else 0.0
        p_induced_min = self.config.energy_c_induced / max(vh, 0.5)
        return p_induced_min * t

    def _macro_hub_lower_bound(self, local, goal_cell):
        if not self.hub_labels or goal_cell is None or not self.node_to_cell:
            return 0.0
        local = int(local)
        if self.is_csr and len(self.node_to_cell) == len(self.node_ids):
            source_cell = self.node_to_cell[local]
        else:
            node_id = self.node_ids[local]
            if node_id < 0 or node_id >= len(self.node_to_cell):
                return 0.0
            source_cell = self.node_to_cell[node_id]
        if source_cell is None or source_cell == goal_cell:
            return 0.0

        all_pairs = self.hub_labels.get("all_pairs")
        if all_pairs:
            dist = all_pairs.get(source_cell)
            if dist is not None and goal_cell in dist:
                return float(dist[goal_cell])

        best = 0.0
        for dist in self.hub_labels.get("distances", {}).values():
            da = dist.get(source_cell)
            db = dist.get(goal_cell)
            if da is None or db is None:
                continue
            best = max(best, abs(float(da) - float(db)))
        return best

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
            return None, math.inf

        targets = {self.node_to_local[int(node_id)] for node_id, _ in goal_edges if int(node_id) in self.node_to_local}
        # Include virtual target IDs directly
        for node_id, _ in goal_edges:
            if not isinstance(node_id, (int, np.integer)):
                targets.add(node_id)

        if not targets:
            return None, math.inf
        blocked_local_nodes, blocked_local_edges = self._blocked_sets(blocked_nodes, blocked_edges)
        targets.difference_update(blocked_local_nodes)
        if not targets:
            return None, math.inf
        allowed = None
        if allowed_ids is not None:
            allowed = {self.node_to_local[int(node_id)] for node_id in allowed_ids if int(node_id) in self.node_to_local}

        goal_cost = {}
        for node_id, cost in goal_edges:
            local = self.node_to_local.get(int(node_id)) if isinstance(node_id, (int, np.integer)) else node_id
            if local is not None:
                goal_cost[local] = min(float(cost), goal_cost.get(local, math.inf))

        landmark_goal_distances = None
        landmark_reverse_goal_distances = None
        if self.landmark_distances is not None and goal_cost:
            landmark_goal_distances = np.full(self.landmark_distances.shape[0], np.inf, dtype=np.float64)
            if self.landmark_reverse_distances is not None:
                landmark_reverse_goal_distances = np.full(self.landmark_distances.shape[0], np.inf, dtype=np.float64)
            for local, connector_cost in goal_cost.items():
                if not isinstance(local, int):
                    continue
                candidate = self.landmark_distances[:, local].astype(np.float64) + float(connector_cost)
                landmark_goal_distances = np.minimum(landmark_goal_distances, candidate)
                if landmark_reverse_goal_distances is not None:
                    reverse_candidate = self.landmark_reverse_distances[:, local] + float(connector_cost)
                    landmark_reverse_goal_distances = np.minimum(landmark_reverse_goal_distances, reverse_candidate)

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
                if self.landmark_reverse_distances is None:
                    finite = np.isfinite(node_distances) & np.isfinite(landmark_goal_distances)
                    if np.any(finite):
                        alt_lb = float(np.max(np.abs(node_distances[finite] - landmark_goal_distances[finite])))
                else:
                    reverse_node_distances = self.landmark_reverse_distances[:, local]
                    for idx in range(len(landmark_goal_distances)):
                        forward_goal = landmark_goal_distances[idx]
                        forward_node = node_distances[idx]
                        if math.isfinite(forward_goal) and math.isfinite(forward_node):
                            alt_lb = max(alt_lb, float(forward_goal - forward_node))
                        reverse_node = reverse_node_distances[idx]
                        reverse_goal = landmark_reverse_goal_distances[idx]
                        if math.isfinite(reverse_node) and math.isfinite(reverse_goal):
                            alt_lb = max(alt_lb, float(reverse_node - reverse_goal))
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

            # Fetch neighbors from either CSR or adj list
            neighbors_list = []
            if self.is_csr and isinstance(node, int):
                start_idx = self.csr_offsets[node]
                end_idx = self.csr_offsets[node + 1]
                for idx in range(start_idx, end_idx):
                    neighbors_list.append((int(self.csr_targets[idx]), float(self.csr_weights[idx])))
            elif not self.is_csr:
                neighbors_list = self.adj[node]
                
            # Add virtual neighbors if any
            if node in self.virtual_adj:
                for nbr_id, weight in self.virtual_adj[node]:
                    if isinstance(nbr_id, (int, np.integer)):
                        nbr_val = self.node_to_local.get(int(nbr_id))
                        if nbr_val is not None:
                            neighbors_list.append((nbr_val, weight))

            for nbr, weight in neighbors_list:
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

        if best_node is None:
            return None, math.inf

        path = []
        node = best_node
        while node is not None:
            path.append(node)
            node = parent[node]
        path.reverse()
        return path, best_total
