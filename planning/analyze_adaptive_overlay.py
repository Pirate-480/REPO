from __future__ import annotations

"""Measure local safe detours from an adaptive tile experiment overlay."""

import argparse
import json
from pathlib import Path

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree


def _graph(coords: np.ndarray, edge_u: np.ndarray, edge_v: np.ndarray):
    delta = coords[edge_u] - coords[edge_v]
    weights = np.linalg.norm(delta, axis=1)
    rows = np.concatenate((edge_u, edge_v))
    cols = np.concatenate((edge_v, edge_u))
    data = np.concatenate((weights, weights))
    return coo_matrix((data, (rows, cols)), shape=(len(coords), len(coords))).tocsr()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--experiment", default="planning/benchmark_outputs/adaptive_tile_resample_m12")
    args = parser.parse_args()
    directory = Path(args.experiment)
    summary_path = directory / "summary.json"
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    overlay = np.load(directory / "overlay.npz")
    coords = overlay["coords"]
    edge_u = overlay["safe_edge_u"].astype(np.int32)
    edge_v = overlay["safe_edge_v"].astype(np.int32)
    base_n = int(summary["before_los_safe"]["node_count"])
    base_mask = (edge_u < base_n) & (edge_v < base_n)
    base_graph = _graph(coords[:base_n], edge_u[base_mask], edge_v[base_mask])
    after_graph = _graph(coords, edge_u, edge_v)
    tree = cKDTree(coords[:base_n, :2])
    output = []
    for leg in summary["mission_12_local_leg_probe"]:
        points = np.asarray(summary["failed_segment_points_used"][leg["leg_index"] * 2 : leg["leg_index"] * 2 + 2], dtype=float)
        _dist, indices = tree.query(points)
        source, target = (int(indices[0]), int(indices[1]))
        before = float(dijkstra(base_graph, directed=False, indices=source, min_only=False)[target])
        after = float(dijkstra(after_graph, directed=False, indices=source, min_only=False)[target])
        direct = float(np.linalg.norm(points[1] - points[0]))
        output.append({
            "leg_index": int(leg["leg_index"]),
            "direct_distance_m": direct,
            "safe_detour_before_m": before,
            "safe_detour_after_m": after,
            "before_direct_ratio": before / direct if np.isfinite(before) and direct else None,
            "after_direct_ratio": after / direct if np.isfinite(after) and direct else None,
        })
    summary["mission_12_local_leg_probe"] = output
    summary_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    lines = (directory / "summary.md").read_text(encoding="utf-8").split("## Scope", 1)
    leg_lines = ["", "Safe local detour lengths (edge lengths):"]
    for item in output:
        leg_lines.append(
            f"- Leg {item['leg_index']}: `{item['safe_detour_before_m']:.1f}m` before / `{item['safe_detour_after_m']:.1f}m` after, "
            f"direct ratio `{item['before_direct_ratio']:.2f}` / `{item['after_direct_ratio']:.2f}`."
        )
    (directory / "summary.md").write_text(lines[0] + "\n".join(leg_lines) + "\n\n## Scope" + (lines[1] if len(lines) > 1 else ""), encoding="utf-8")
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
