import math
import time
from collections import defaultdict

import networkx as nx
import numpy as np


def _cell_for_coord(x, y, bounds, cell_size):
    left, right, bottom, top = bounds
    col = int(math.floor((float(x) - left) / cell_size))
    row = int(math.floor((float(y) - bottom) / cell_size))
    max_col = max(0, int(math.ceil((right - left) / cell_size)) - 1)
    max_row = max(0, int(math.ceil((top - bottom) / cell_size)) - 1)
    return (max(0, min(col, max_col)), max(0, min(row, max_row)))


def _cell_center(cell, bounds, cell_size):
    left, _, bottom, _ = bounds
    col, row = cell
    return (
        left + (col + 0.5) * cell_size,
        bottom + (row + 0.5) * cell_size,
    )


def macro_cell_for_coord(macro_roadmap, coord):
    return _cell_for_coord(
        coord[0],
        coord[1],
        macro_roadmap["bounds"],
        float(macro_roadmap["cell_size"]),
    )


def _edge_weight(nodes, u, v, data):
    if data and "weight" in data:
        return float(data["weight"])
    a = np.asarray(nodes[int(u)], dtype=float)
    b = np.asarray(nodes[int(v)], dtype=float)
    return float(np.linalg.norm(b - a))


def build_macro_roadmap(nodes, micro_graph, terrain_map, config):
    """Build a coarse cell graph from the dense PRM graph.

    Macro nodes are occupied grid cells. Macro edges exist only where the PRM has
    at least one edge crossing those cells, so the high-level route remains tied
    to corridors that are actually reachable by the micro graph.
    """
    cell_size = float(config.macro_grid_cell_size_m)
    bounds = (
        float(terrain_map.utm_left),
        float(terrain_map.utm_right),
        float(terrain_map.utm_bottom),
        float(terrain_map.utm_top),
    )

    nodes_by_cell = defaultdict(list)
    node_to_cell = [None] * len(nodes)

    for node_id, coord in enumerate(nodes):
        if not micro_graph.has_node(node_id):
            continue
        cell = _cell_for_coord(coord[0], coord[1], bounds, cell_size)
        node_to_cell[node_id] = cell
        nodes_by_cell[cell].append(node_id)

    macro_graph = nx.Graph()
    for cell, node_ids in nodes_by_cell.items():
        coords = np.asarray([nodes[node_id] for node_id in node_ids], dtype=float)
        center_x, center_y = _cell_center(cell, bounds, cell_size)
        representative = np.mean(coords, axis=0)
        macro_graph.add_node(
            cell,
            center=(float(center_x), float(center_y)),
            representative=tuple(float(v) for v in representative),
            node_count=len(node_ids),
        )

    for u, v, data in micro_graph.edges(data=True):
        if not isinstance(u, (int, np.integer)) or not isinstance(v, (int, np.integer)):
            continue
        u = int(u)
        v = int(v)
        cell_u = node_to_cell[u] if 0 <= u < len(node_to_cell) else None
        cell_v = node_to_cell[v] if 0 <= v < len(node_to_cell) else None
        if cell_u is None or cell_v is None or cell_u == cell_v:
            continue

        weight = _edge_weight(nodes, u, v, data)
        if macro_graph.has_edge(cell_u, cell_v):
            current = macro_graph[cell_u][cell_v]
            current["weight"] = min(float(current["weight"]), weight)
            current["micro_edges"] += 1
        else:
            macro_graph.add_edge(cell_u, cell_v, weight=weight, micro_edges=1)

    return {
        "version": 1,
        "cell_size": cell_size,
        "bounds": bounds,
        "graph": macro_graph,
        "nodes_by_cell": dict(nodes_by_cell),
        "node_to_cell": node_to_cell,
    }


def macro_roadmap_is_compatible(macro_roadmap, terrain_map, config):
    if not macro_roadmap:
        return False
    if not math.isclose(
        float(macro_roadmap.get("cell_size", 0.0)),
        float(config.macro_grid_cell_size_m),
        rel_tol=1e-9,
        abs_tol=1e-6,
    ):
        return False

    expected_bounds = (
        float(terrain_map.utm_left),
        float(terrain_map.utm_right),
        float(terrain_map.utm_bottom),
        float(terrain_map.utm_top),
    )
    stored_bounds = macro_roadmap.get("bounds")
    if not stored_bounds or len(stored_bounds) != 4:
        return False
    diag = max(
        math.hypot(expected_bounds[1] - expected_bounds[0], expected_bounds[3] - expected_bounds[2]),
        1.0,
    )
    return all(
        math.isclose(float(a), float(b), abs_tol=max(1.0, diag * 1e-6))
        for a, b in zip(stored_bounds, expected_bounds)
    )


def nearest_macro_cell(coord, spatial_index, node_to_cell, max_candidates=256):
    if spatial_index is None or not node_to_cell:
        return None

    k = min(max_candidates, len(node_to_cell))
    _, ids = spatial_index.query(coord, k=k)
    for node_id in np.atleast_1d(ids):
        node_id = int(node_id)
        if 0 <= node_id < len(node_to_cell) and node_to_cell[node_id] is not None:
            return node_to_cell[node_id]
    return None


def _hub_candidate_score(graph, cell):
    data = graph.nodes[cell]
    return graph.degree(cell) * 1000 + int(data.get("node_count", 0))


def _select_macro_hubs(graph, hub_count, min_grid_separation):
    if graph.number_of_nodes() == 0 or hub_count <= 0:
        return []

    candidates = sorted(graph.nodes, key=lambda cell: _hub_candidate_score(graph, cell), reverse=True)
    hubs = []
    min_sep = max(0, int(min_grid_separation))
    for cell in candidates:
        if min_sep > 0:
            too_close = any(max(abs(cell[0] - h[0]), abs(cell[1] - h[1])) < min_sep for h in hubs)
            if too_close:
                continue
        hubs.append(cell)
        if len(hubs) >= hub_count:
            return hubs

    for cell in candidates:
        if cell not in hubs:
            hubs.append(cell)
            if len(hubs) >= hub_count:
                break
    return hubs


def build_macro_hub_labels(macro_roadmap, config):
    """Precompute ALT-style hub distances on the macro graph.

    This is intentionally lighter than full Contraction Hierarchies: it keeps
    the existing PRM graph untouched, but gives A* a much tighter admissible
    lower bound through triangle inequalities on the preprocessed macro graph.
    """
    graph = macro_roadmap["graph"]
    hubs = _select_macro_hubs(
        graph,
        int(config.macro_hub_count),
        int(config.macro_hub_min_cell_separation),
    )
    distances = {}
    hub_t0 = time.perf_counter()
    for hub in hubs:
        distances[hub] = nx.single_source_dijkstra_path_length(graph, hub, weight="weight")
    hub_distances_ms = (time.perf_counter() - hub_t0) * 1000.0

    all_pairs = None
    all_pairs_ms = 0.0
    if bool(getattr(config, "macro_hub_all_pairs_enabled", True)):
        max_nodes = int(getattr(config, "macro_hub_all_pairs_max_nodes", 5000))
        if graph.number_of_nodes() <= max_nodes:
            all_pairs_t0 = time.perf_counter()
            all_pairs = {
                source: dict(lengths)
                for source, lengths in nx.all_pairs_dijkstra_path_length(graph, weight="weight")
            }
            all_pairs_ms = (time.perf_counter() - all_pairs_t0) * 1000.0

    labels = {
        "version": 1,
        "hub_count": len(hubs),
        "hubs": hubs,
        "distances": distances,
        "all_pairs": all_pairs,
        "all_pairs_node_count": graph.number_of_nodes() if all_pairs is not None else 0,
        "hub_distances_ms": hub_distances_ms,
        "all_pairs_ms": all_pairs_ms,
    }
    return labels


def macro_hub_labels_are_compatible(macro_roadmap, config):
    if not macro_roadmap:
        return False
    labels = macro_roadmap.get("hub_labels")
    if not labels or labels.get("version") != 1:
        return False
    return int(labels.get("hub_count", 0)) >= min(int(config.macro_hub_count), len(macro_roadmap["graph"]))


def macro_hub_lower_bound(hub_labels, source_cell, target_cell):
    if not hub_labels or source_cell is None or target_cell is None:
        return 0.0
    if source_cell == target_cell:
        return 0.0

    all_pairs = hub_labels.get("all_pairs")
    if all_pairs:
        dist = all_pairs.get(source_cell)
        if dist is not None and target_cell in dist:
            return float(dist[target_cell])

    best = 0.0
    for dist in hub_labels.get("distances", {}).values():
        da = dist.get(source_cell)
        db = dist.get(target_cell)
        if da is None or db is None:
            continue
        best = max(best, abs(float(da) - float(db)))
    return best


def macro_astar_path(macro_roadmap, start_cell, goal_cell):
    graph = macro_roadmap["graph"]
    if start_cell not in graph or goal_cell not in graph:
        return None
    if start_cell == goal_cell:
        return [start_cell]

    def heuristic(a, b):
        hub_lb = macro_hub_lower_bound(macro_roadmap.get("hub_labels"), a, b)
        if hub_lb > 0.0:
            return hub_lb
        ax, ay = graph.nodes[a]["center"]
        bx, by = graph.nodes[b]["center"]
        return math.hypot(bx - ax, by - ay)

    try:
        return nx.astar_path(graph, start_cell, goal_cell, heuristic=heuristic, weight="weight")
    except nx.NetworkXNoPath:
        return None


def corridor_node_ids(macro_roadmap, macro_path, radius_cells):
    nodes_by_cell = macro_roadmap["nodes_by_cell"]
    radius = max(0, int(radius_cells))
    corridor_cells = set()

    for col, row in macro_path:
        for dc in range(-radius, radius + 1):
            for dr in range(-radius, radius + 1):
                cell = (col + dc, row + dr)
                if cell in nodes_by_cell:
                    corridor_cells.add(cell)

    node_ids = set()
    for cell in corridor_cells:
        node_ids.update(nodes_by_cell[cell])
    return node_ids, corridor_cells


def build_tile_overlay_graph(tile_roadmap, max_edges_per_border_node=None):
    """Build an overlay graph from precomputed shortest paths between border nodes."""
    nodes = tile_roadmap["nodes"]
    graph = tile_roadmap["graph"]
    tile_id = tuple(tile_roadmap.get("tile_id", (0, 0)))
    border_nodes = [
        int(node_id)
        for node_id, data in graph.nodes(data=True)
        if data.get("is_border")
    ]

    overlay = nx.Graph()
    for node_id in border_nodes:
        coord = nodes[node_id]
        overlay.add_node(
            (tile_id, node_id),
            tile_id=tile_id,
            local_node_id=node_id,
            coords=tuple(float(v) for v in coord),
            center=(float(coord[0]), float(coord[1])),
        )

    for source in border_nodes:
        lengths, paths = nx.single_source_dijkstra(graph, source, weight="weight")
        targets = [
            target for target in border_nodes
            if target != source and target in lengths
        ]
        targets.sort(key=lambda target: float(lengths[target]))
        if max_edges_per_border_node is not None:
            targets = targets[:max(1, int(max_edges_per_border_node))]
        for target in targets:
            if source >= target:
                continue
            overlay.add_edge(
                (tile_id, source),
                (tile_id, target),
                weight=float(lengths[target]),
                kind="intra_tile_overlay",
                tile_id=tile_id,
                local_path=[int(v) for v in paths[target]],
            )

    return {
        "version": 1,
        "tile_id": tile_id,
        "graph": overlay,
        "border_nodes": border_nodes,
    }


def build_global_tile_graph(tile_overlays, adjacency):
    """Combine tile overlays and cross-tile border links into a global overlay graph."""
    global_graph = nx.Graph()
    for overlay in tile_overlays:
        global_graph = nx.compose(global_graph, overlay["graph"])

    if isinstance(adjacency, dict):
        physical_edges = adjacency.get("physical_edges", [])
    else:
        physical_edges = adjacency

    for edge in physical_edges:
        u = edge["u"]
        v = edge["v"]
        weight = float(edge["weight"])
        attrs = {key: value for key, value in edge.items() if key not in {"u", "v", "weight"}}
        attrs.setdefault("kind", "inter_tile_physical")
        global_graph.add_edge(u, v, weight=weight, **attrs)

    return {
        "version": 1,
        "graph": global_graph,
        "tile_count": len(tile_overlays),
    }
