from __future__ import annotations

"""Isolated, LoS-safe adaptive re-sampling experiment for one CSR tile.

This intentionally writes an NPZ overlay and a report, never the production
store.  It is a feasibility probe for difficult terrain pockets, not a tile
builder replacement.
"""

import argparse
import json
import math
import sqlite3
import time
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from global_corridor_loader import unpack_csr
from global_terrain import GlobalTerrainMosaic


DEFAULT_TILE = "N35E043_3x3_Copernicus_DSM_30_N36_00_E044_00_DEM"
DEFAULT_FINDINGS = "planning/benchmark_outputs/macro_collision_inspection/findings.json"


class UnionFind:
    def __init__(self, size: int) -> None:
        self.parent = np.arange(size, dtype=np.int32)
        self.rank = np.zeros(size, dtype=np.int8)

    def find(self, item: int) -> int:
        while self.parent[item] != item:
            self.parent[item] = self.parent[self.parent[item]]
            item = int(self.parent[item])
        return item

    def union(self, a: int, b: int) -> None:
        a = self.find(a)
        b = self.find(b)
        if a == b:
            return
        if self.rank[a] < self.rank[b]:
            a, b = b, a
        self.parent[b] = a
        if self.rank[a] == self.rank[b]:
            self.rank[a] += 1


def _metrics(node_count: int, edge_u: np.ndarray, edge_v: np.ndarray) -> dict:
    degree = np.zeros(node_count, dtype=np.int32)
    if len(edge_u):
        np.add.at(degree, edge_u, 1)
        np.add.at(degree, edge_v, 1)
    uf = UnionFind(node_count)
    for u, v in zip(edge_u, edge_v):
        uf.union(int(u), int(v))
    components = len({uf.find(index) for index in range(node_count)})
    return {
        "node_count": int(node_count),
        "undirected_edge_count": int(len(edge_u)),
        "average_degree": float(degree.mean()) if node_count else 0.0,
        "isolated_nodes": int(np.count_nonzero(degree == 0)),
        "low_degree_nodes_le_2": int(np.count_nonzero(degree <= 2)),
        "connected_components": int(components),
    }


def _component_labels(node_count: int, edge_u: np.ndarray, edge_v: np.ndarray) -> np.ndarray:
    uf = UnionFind(node_count)
    for u, v in zip(edge_u, edge_v):
        uf.union(int(u), int(v))
    return np.asarray([uf.find(index) for index in range(node_count)], dtype=np.int32)


def _failure_leg_probe(coords, safe_u, safe_v, after_coords, after_u, after_v, failure_points):
    """Check whether the actual rejected M12 leg endpoints have a safe local detour."""
    if len(failure_points) < 2:
        return []
    base_tree = cKDTree(coords[:, :2])
    before_labels = _component_labels(len(coords), safe_u, safe_v)
    after_labels = _component_labels(len(after_coords), after_u, after_v)
    output = []
    for index in range(0, len(failure_points) - 1, 2):
        start, goal = failure_points[index], failure_points[index + 1]
        start_distance, start_node = base_tree.query(start)
        goal_distance, goal_node = base_tree.query(goal)
        start_node, goal_node = int(start_node), int(goal_node)
        output.append({
            "leg_index": index // 2,
            "direct_distance_m": float(np.linalg.norm(goal - start)),
            "nearest_node_distance_m": [float(start_distance), float(goal_distance)],
            "nearest_node_indices": [start_node, goal_node],
            "same_safe_component_before": bool(before_labels[start_node] == before_labels[goal_node]),
            "same_safe_component_after": bool(after_labels[start_node] == after_labels[goal_node]),
        })
    return output


def _undirected_edges(offsets: np.ndarray, targets: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    degrees = np.diff(offsets)
    sources = np.repeat(np.arange(len(degrees), dtype=np.int32), degrees)
    keep = sources < targets
    return sources[keep].astype(np.int32), targets[keep].astype(np.int32)


def _edge_is_safe(terrain: GlobalTerrainMosaic, a: np.ndarray, b: np.ndarray) -> bool:
    return bool(terrain.check_climb_rate(a, b) and terrain.line_of_sight_3d(a, b))


def _safe_existing_edges(terrain, coords, edge_u, edge_v) -> tuple[np.ndarray, np.ndarray, dict]:
    valid = np.zeros(len(edge_u), dtype=bool)
    rejected_climb = rejected_los = 0
    started = time.perf_counter()
    for index, (u, v) in enumerate(zip(edge_u, edge_v)):
        a, b = coords[int(u)], coords[int(v)]
        if not terrain.check_climb_rate(a, b):
            rejected_climb += 1
            continue
        if not terrain.line_of_sight_3d(a, b):
            rejected_los += 1
            continue
        valid[index] = True
    return edge_u[valid], edge_v[valid], {
        "elapsed_s": time.perf_counter() - started,
        "input_undirected_edges": int(len(edge_u)),
        "accepted_undirected_edges": int(np.count_nonzero(valid)),
        "rejected_climb": int(rejected_climb),
        "rejected_los_or_terrain": int(rejected_los),
    }


def _failure_points(findings: Path, tile_id: str) -> np.ndarray:
    if not findings.exists():
        return np.empty((0, 2), dtype=float)
    data = json.loads(findings.read_text(encoding="utf-8"))
    points = []
    for item in data.get("missions", {}).values():
        if item.get("last_failed_waypoint_tile") != tile_id:
            continue
        for segment in item.get("segments", []):
            for point in segment.get("coordinates_xyz", []):
                points.append(point[:2])
    return np.asarray(points, dtype=float) if points else np.empty((0, 2), dtype=float)


def _select_pockets(coords, safe_u, safe_v, failure_points, cell_size_m, max_pockets):
    degree = np.zeros(len(coords), dtype=np.int32)
    np.add.at(degree, safe_u, 1)
    np.add.at(degree, safe_v, 1)
    x0, y0 = coords[:, 0].min(), coords[:, 1].min()
    cell_x = np.floor((coords[:, 0] - x0) / cell_size_m).astype(int)
    cell_y = np.floor((coords[:, 1] - y0) / cell_size_m).astype(int)
    cells: dict[tuple[int, int], list[int]] = {}
    for index, cell in enumerate(zip(cell_x, cell_y)):
        if degree[index] <= 2:
            cells.setdefault(cell, []).append(index)
    ranked = []
    for cell, indices in cells.items():
        center = np.array([x0 + (cell[0] + .5) * cell_size_m, y0 + (cell[1] + .5) * cell_size_m])
        distance = float(np.min(np.linalg.norm(failure_points - center, axis=1))) if len(failure_points) else math.inf
        ranked.append((distance, -len(indices), cell, indices))
    ranked.sort()
    return [(cell, indices) for _distance, _count, cell, indices in ranked[:max_pockets]], degree, (x0, y0)


def _sample_nodes(terrain, coords, pockets, origin, cell_size_m, per_pocket, ceiling, seed):
    rng = np.random.default_rng(seed)
    output = []
    for cell, _indices in pockets:
        xmin = origin[0] + cell[0] * cell_size_m
        ymin = origin[1] + cell[1] * cell_size_m
        accepted = 0
        attempts = 0
        while accepted < per_pocket and attempts < per_pocket * 30:
            attempts += 1
            x = float(rng.uniform(xmin, xmin + cell_size_m))
            y = float(rng.uniform(ymin, ymin + cell_size_m))
            ground = float(terrain.get_height(x, y))
            if not math.isfinite(ground):
                continue
            z = min(ground + terrain.clearance_margin + 100.0, ceiling - 1.0)
            if z <= ground + terrain.clearance_margin or terrain.is_colliding(x, y, z):
                continue
            output.append((x, y, z))
            accepted += 1
    return np.asarray(output, dtype=np.float32).reshape((-1, 3)) if output else np.empty((0, 3), dtype=np.float32)


def _connect_new_nodes(terrain, base_coords, new_coords, max_neighbors, radius_m):
    if not len(new_coords):
        return np.empty(0, dtype=np.int32), np.empty(0, dtype=np.int32), {"tested": 0, "accepted": 0}
    all_coords = np.vstack((base_coords, new_coords)).astype(np.float32)
    tree = cKDTree(all_coords[:, :2])
    edge_set: set[tuple[int, int]] = set()
    tested = accepted = 0
    for new_index in range(len(base_coords), len(all_coords)):
        distances, targets = tree.query(all_coords[new_index, :2], k=min(max_neighbors + 1, len(all_coords)), distance_upper_bound=radius_m)
        for distance, target in zip(np.atleast_1d(distances), np.atleast_1d(targets)):
            target = int(target)
            if not math.isfinite(float(distance)) or target >= len(all_coords) or target == new_index:
                continue
            key = (min(target, new_index), max(target, new_index))
            if key in edge_set:
                continue
            tested += 1
            if _edge_is_safe(terrain, all_coords[key[0]], all_coords[key[1]]):
                edge_set.add(key)
                accepted += 1
    if not edge_set:
        return np.empty(0, dtype=np.int32), np.empty(0, dtype=np.int32), {"tested": tested, "accepted": accepted}
    pairs = np.asarray(sorted(edge_set), dtype=np.int32)
    return pairs[:, 0], pairs[:, 1], {"tested": tested, "accepted": accepted}


def _write_report(path: Path, result: dict) -> None:
    path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    raw = result["before_raw"]
    safe = result["before_los_safe"]
    after = result["after_los_safe"]
    projection = result["projection"]
    lines = [
        "# Isolated Adaptive Tile Re-Sampling Experiment", "",
        f"Tile: `{result['tile_id']}`", "",
        "## Before", "",
        f"- Raw CSR: `{raw['node_count']}` nodes, `{raw['undirected_edge_count']}` undirected local edges, average degree `{raw['average_degree']:.2f}`, `{raw['connected_components']}` components.",
        f"- After applying LoS + climb to existing edges: `{safe['undirected_edge_count']}` safe edges, average degree `{safe['average_degree']:.2f}`, `{safe['isolated_nodes']}` isolated nodes, `{safe['connected_components']}` components.",
        "",
        "## Adaptive Overlay", "",
        f"- Selected `{result['resampling']['selected_pockets']}` low-safe-degree pockets; added `{result['resampling']['new_nodes']}` safe nodes and `{result['resampling']['new_safe_edges']}` safe local edges.",
        f"- Zone filtering: `{result['resampling']['zone_filter']}`. Mission 12's diagnosed failure segments do not intersect an active zone, so this experiment used no runtime zone mask.",
        "",
        "## After", "",
        f"- `{after['node_count']}` nodes, `{after['undirected_edge_count']}` safe edges, average degree `{after['average_degree']:.2f}`, `{after['isolated_nodes']}` isolated nodes, `{after['connected_components']}` components.",
        "",
        "## Timing Projection", "",
        f"- Single tile wall time: `{result['elapsed_s']:.2f}s`; LoS validation: `{result['existing_edge_validation']['elapsed_s']:.2f}s`; re-sample/connect: `{result['resampling']['elapsed_s']:.2f}s`.",
        f"- The five known persistent-mission tiles would take `{projection['five_known_difficult_tiles_minutes']:.1f} min` at this measured cost. A deliberately conservative all-193-tile upper bound is `{projection['all_193_tiles_upper_bound_minutes']:.1f} min`; neither number is a rollout estimate because a count-only trigger scan must precede rollout.",
        "",
        "## Mission 12 Leg Probe", "",
    "",
    ]
    for item in result["mission_12_local_leg_probe"]:
        lines.append(
            f"- Leg {item['leg_index']}: nearest PRM endpoints are {item['nearest_node_distance_m'][0]:.1f}m / {item['nearest_node_distance_m'][1]:.1f}m away; "
            f"safe local connectivity before/after = `{item['same_safe_component_before']}` / `{item['same_safe_component_after']}`."
        )
    lines.extend([
        "",
        "## Scope", "",
        "- This is an isolated overlay. It does not modify the running full LoS validation store or production CSR. A full Mission 12 replay is deferred until the validated store is complete, because remaining LoS-off tiles would otherwise make an end-to-end result ambiguous.",
    ])
    path.with_suffix(".md").write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", required=True)
    parser.add_argument("--tile-id", default=DEFAULT_TILE)
    parser.add_argument("--findings", default=DEFAULT_FINDINGS)
    parser.add_argument("--output", default="planning/benchmark_outputs/adaptive_tile_resample_m12")
    parser.add_argument("--cell-size-m", type=float, default=4000.0)
    parser.add_argument("--max-pockets", type=int, default=8)
    parser.add_argument("--nodes-per-pocket", type=int, default=20)
    parser.add_argument("--neighbors", type=int, default=24)
    parser.add_argument("--radius-m", type=float, default=6000.0)
    parser.add_argument("--seed", type=int, default=20260713)
    args = parser.parse_args()

    started = time.perf_counter()
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(args.store) as conn:
        row = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (args.tile_id,)).fetchone()
    if row is None:
        raise ValueError(f"tile not found: {args.tile_id}")
    ids, coords, lons, lats, offsets, targets, weights, _bu, _bv, _bw = unpack_csr(row[0])
    raw_u, raw_v = _undirected_edges(offsets, targets)
    terrain = GlobalTerrainMosaic(args.store, cache_size=2)
    terrain.altitude_ceiling = 2400.0
    terrain.clear_mission_safe_cruise_ceiling()
    safe_u, safe_v, validation = _safe_existing_edges(terrain, coords, raw_u, raw_v)
    failures = _failure_points(Path(args.findings), args.tile_id)
    pockets, degree, origin = _select_pockets(coords, safe_u, safe_v, failures, args.cell_size_m, args.max_pockets)
    resample_started = time.perf_counter()
    new_coords = _sample_nodes(terrain, coords, pockets, origin, args.cell_size_m, args.nodes_per_pocket, 2400.0, args.seed)
    new_u, new_v, connection = _connect_new_nodes(terrain, coords, new_coords, args.neighbors, args.radius_m)
    resample_elapsed = time.perf_counter() - resample_started
    all_safe_u = np.concatenate((safe_u, new_u))
    all_safe_v = np.concatenate((safe_v, new_v))
    all_coords = np.vstack((coords, new_coords)).astype(np.float32)
    leg_probe = _failure_leg_probe(coords, safe_u, safe_v, all_coords, all_safe_u, all_safe_v, failures)
    new_ids = np.arange(2_000_000_000, 2_000_000_000 + len(new_coords), dtype=np.int32)
    np.savez_compressed(output / "overlay.npz", node_ids=np.concatenate((ids, new_ids)), coords=all_coords, safe_edge_u=all_safe_u, safe_edge_v=all_safe_v)
    result = {
        "tile_id": args.tile_id,
        "store": str(args.store),
        "before_raw": _metrics(len(coords), raw_u, raw_v),
        "before_los_safe": _metrics(len(coords), safe_u, safe_v),
        "existing_edge_validation": validation,
        "resampling": {
            "selected_pockets": len(pockets),
            "pockets": [{"cell": [int(cell[0]), int(cell[1])], "low_safe_degree_nodes": int(len(indices))} for cell, indices in pockets],
            "new_nodes": int(len(new_coords)),
            "new_safe_edges": int(len(new_u)),
            "candidate_edges_tested": int(connection["tested"]),
            "candidate_edges_accepted": int(connection["accepted"]),
            "elapsed_s": resample_elapsed,
            "zone_filter": "no active zone intersects Mission 12 failure corridor",
        },
        "after_los_safe": _metrics(len(all_coords), all_safe_u, all_safe_v),
        "mission_12_local_leg_probe": leg_probe,
        "failed_segment_points_used": failures.tolist(),
        "elapsed_s": time.perf_counter() - started,
        "projection": {
            "five_known_difficult_tiles_minutes": (time.perf_counter() - started) * 5.0 / 60.0,
            "all_193_tiles_upper_bound_minutes": (time.perf_counter() - started) * 193.0 / 60.0,
        },
        "artifacts": {"overlay": str(output / "overlay.npz")},
    }
    _write_report(output / "summary.json", result)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
