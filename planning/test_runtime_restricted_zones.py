from __future__ import annotations

import numpy as np
from shapely.geometry import Polygon

import pipeline_config
from global_array_graph import ArrayGraph
from global_corridor_loader import CSRCorridorGraph
from runtime_restricted_zones import RuntimeRestrictedZoneManager


def make_graph():
    # Two equal-cost routes: 0-1-3 and 0-2-3.
    coords = np.asarray(
        [[0.0, 0.0, 100.0], [10.0, 0.0, 100.0], [0.0, 10.0, 100.0], [10.0, 10.0, 100.0]],
        dtype=np.float32,
    )
    adjacency = [[1, 2], [0, 3], [0, 3], [1, 2]]
    offsets = [0]
    targets = []
    for values in adjacency:
        targets.extend(values)
        offsets.append(len(targets))
    graph = CSRCorridorGraph(
        np.arange(4, dtype=np.int32),
        coords,
        np.asarray(offsets, dtype=np.int32),
        np.asarray(targets, dtype=np.int32),
        np.full(len(targets), 10.0, dtype=np.float32),
        np.zeros(4),
        np.zeros(4),
    )
    graph.csr_sources = np.repeat(np.arange(4, dtype=np.int32), np.diff(graph.csr_offsets))
    graph.node_tile_indices = np.zeros(4, dtype=np.int16)
    graph.tile_metric_bounds = [(-1.0, -1.0, 11.0, 11.0)]
    return graph


def test_refcounts_and_masked_search():
    graph = make_graph()
    manager = RuntimeRestrictedZoneManager()
    manager.apply_all(graph)
    array_graph = ArrayGraph(graph, config=pipeline_config.CONFIG)
    start_edges = [(0, 0.0)]
    goal_edges = [(3, 0.0)]
    base_path, base_cost = array_graph.astar(start_edges, goal_edges, graph.coords[3])
    assert base_cost == 20.0
    assert base_path in ([0, 1, 3], [0, 2, 3])

    bottom_zone = Polygon([(4.0, -1.0), (6.0, -1.0), (6.0, 1.0), (4.0, 1.0)])
    manager.add("one", bottom_zone, graph)
    manager.add("two", bottom_zone, graph)
    masked_path, masked_cost = array_graph.astar(start_edges, goal_edges, graph.coords[3])
    dijkstra_path, dijkstra_cost = array_graph.dijkstra(start_edges, goal_edges)
    assert masked_path == dijkstra_path == [0, 2, 3]
    assert masked_cost == dijkstra_cost == 20.0

    manager.remove("one", graph)
    still_masked_path, still_masked_cost = array_graph.astar(start_edges, goal_edges, graph.coords[3])
    assert still_masked_path == [0, 2, 3]
    assert still_masked_cost == 20.0

    manager.remove("two", graph)
    restored_path, restored_cost = array_graph.astar(start_edges, goal_edges, graph.coords[3])
    assert restored_cost == 20.0
    assert restored_path in ([0, 1, 3], [0, 2, 3])


if __name__ == "__main__":
    test_refcounts_and_masked_search()
    print("[RESTRICTED ZONES TEST] refcount/mask/A* parity ok")
