from __future__ import annotations

import tempfile
from pathlib import Path

import numpy as np

import pipeline_config
from global_array_graph import ArrayGraph
from global_corridor_loader import CSRCorridorGraph
from landmark_alt import build_landmark_index, load_landmark_index


def line_graph(node_count=20):
    node_ids = np.arange(node_count, dtype=np.int32)
    coords = np.column_stack(
        (
            np.arange(node_count, dtype=np.float32) * 100.0,
            np.zeros(node_count, dtype=np.float32),
            np.zeros(node_count, dtype=np.float32),
        )
    )
    offsets = np.zeros(node_count + 1, dtype=np.int32)
    targets = []
    weights = []
    for node in range(node_count):
        if node > 0:
            targets.append(node - 1)
            weights.append(10.0)
        if node + 1 < node_count:
            targets.append(node + 1)
            weights.append(10.0)
        offsets[node + 1] = len(targets)
    return CSRCorridorGraph(
        node_ids,
        coords,
        offsets,
        np.asarray(targets, dtype=np.int32),
        np.asarray(weights, dtype=np.float32),
        np.zeros(node_count),
        np.zeros(node_count),
    )


def test_alt_path_cost_parity():
    graph = line_graph()
    with tempfile.TemporaryDirectory() as temp_dir:
        built = build_landmark_index(graph, Path(temp_dir), landmark_count=4, selected_tile_ids=["test"])
        loaded = load_landmark_index(Path(temp_dir), graph, selected_tile_ids=["test"])
        assert np.array_equal(built.landmark_local_ids, loaded.landmark_local_ids)
        plain = ArrayGraph(graph, config=pipeline_config.CONFIG)
        alt = ArrayGraph(graph, config=pipeline_config.CONFIG, landmark_distances=loaded.distances)
        start_edges = [(0, 0.0)]
        goal_edges = [(19, 0.0)]
        goal_coord = graph.coords[19]
        plain_path, plain_cost = plain.dijkstra(start_edges, goal_edges)
        alt_path, alt_cost = alt.astar(start_edges, goal_edges, goal_coord)
        assert alt_path == plain_path
        assert alt_cost == plain_cost == 190.0
        assert alt.get_last_stats()["expanded_nodes"] <= plain.get_last_stats()["expanded_nodes"]


if __name__ == "__main__":
    test_alt_path_cost_parity()
    print("[ALT TEST] path/cost parity ok")
