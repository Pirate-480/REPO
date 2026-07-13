import argparse
import heapq
import json
import math
import time
from dataclasses import replace
from pathlib import Path

import networkx as nx
import numpy as np
import pandas as pd
from pyproj import CRS, Transformer
from scipy.spatial import KDTree
from shapely.geometry import LineString, shape
from shapely.ops import transform as shapely_transform, unary_union
from shapely.strtree import STRtree

import benchmark_turkey_tiled_vs_monolithic as bench
import fast_create_path
import pipeline_config
from hierarchical_roadmap import corridor_node_ids, macro_astar_path, nearest_macro_cell
from TerrainMap3D import TerrainMap3D
from pipeline_config import CONFIG, derive_roadmap_settings
from roadmap_store import DEFAULT_TILE_ID, load_roadmap_payload, unpack_roadmap_payload


def make_dynamic_config(output_dir):
    return replace(
        CONFIG,
        map_path="turkey.tif",
        roadmap_path=str(Path(output_dir) / "monolithic_roadmap.sqlite"),
        tiled_planning_enabled=False,
        num_samples=30000,
        roadmap_max_neighbors=56,
        macro_corridor_radius_cells=2,
        macro_nearest_cell_candidates=512,
        endpoint_connection_initial_candidates=48,
        endpoint_connection_min_edges=8,
        endpoint_connection_max_candidates=None,
        shortcut_max_passes=4,
        shortcut_enable_climb_over=False,
        roadmap_energy_c_climb_extra=CONFIG.energy_c_climb_extra,
        launch_visualizer=False,
    )


def apply_config(config):
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    bench.apply_config(config)


class Timer:
    def __init__(self):
        self.t0 = time.perf_counter()
        self.last = self.t0
        self.items = {}

    def mark(self, name):
        now = time.perf_counter()
        self.items[name] = self.items.get(name, 0.0) + (now - self.last)
        self.last = now

    def total(self):
        return time.perf_counter() - self.t0


def _macro_edge_key(cell_a, cell_b):
    if cell_a is None or cell_b is None or cell_a == cell_b:
        return None
    return tuple(sorted((tuple(cell_a), tuple(cell_b))))


class DisabledAwareGraph:
    def __init__(self, nodes, graph, macro_roadmap=None):
        self.nodes = nodes
        self.adj = [[] for _ in nodes]
        self.edge_geometries = []
        self.edge_pairs = []
        self.edge_to_macro_edge = []
        self.macro_edge_to_edges = {}
        node_to_cell = (macro_roadmap or {}).get("node_to_cell") or []

        for u, v, data in graph.edges(data=True):
            if not isinstance(u, int) or not isinstance(v, int):
                continue
            u = int(u)
            v = int(v)
            if u < 0 or v < 0 or u >= len(nodes) or v >= len(nodes):
                continue
            edge_id = len(self.edge_pairs)
            weight = float(data.get("weight", 1.0))
            self.edge_pairs.append((u, v))
            self.adj[u].append((v, weight, edge_id))
            self.adj[v].append((u, weight, edge_id))
            a = nodes[u]
            b = nodes[v]
            self.edge_geometries.append(LineString([(float(a[0]), float(a[1])), (float(b[0]), float(b[1]))]))
            cell_u = node_to_cell[u] if 0 <= u < len(node_to_cell) else None
            cell_v = node_to_cell[v] if 0 <= v < len(node_to_cell) else None
            macro_key = _macro_edge_key(cell_u, cell_v)
            self.edge_to_macro_edge.append(macro_key)
            if macro_key is not None:
                self.macro_edge_to_edges.setdefault(macro_key, []).append(edge_id)

        self.edge_tree = STRtree(self.edge_geometries)

    def disabled_edges_for_geometry(self, geom):
        if geom is None or geom.is_empty:
            return set()
        raw = self.edge_tree.query(geom)
        disabled = set()
        for item in raw:
            if isinstance(item, (int, np.integer)):
                idx = int(item)
            else:
                # Shapely 1.x fallback; Shapely 2.x returns indices.
                idx = self.edge_geometries.index(item)
            if self.edge_geometries[idx].intersects(geom):
                disabled.add(idx)
        return disabled

    def macro_disable_summary(self, disabled_edges, block_ratio=0.80, penalty_ratio=0.30):
        disabled_counts = {}
        for edge_id in disabled_edges:
            if 0 <= int(edge_id) < len(self.edge_to_macro_edge):
                macro_key = self.edge_to_macro_edge[int(edge_id)]
                if macro_key is not None:
                    disabled_counts[macro_key] = disabled_counts.get(macro_key, 0) + 1

        blocked = set()
        penalized = {}
        for macro_key, disabled_count in disabled_counts.items():
            total = len(self.macro_edge_to_edges.get(macro_key, ()))
            if total <= 0:
                continue
            ratio = float(disabled_count) / float(total)
            if ratio >= block_ratio:
                blocked.add(macro_key)
            elif ratio >= penalty_ratio:
                penalized[macro_key] = ratio
        return disabled_counts, blocked, penalized

    def dijkstra(self, start_edges, goal_edges, disabled_edges=None, allowed_ids=None):
        disabled_edges = disabled_edges or set()
        allowed = None if allowed_ids is None else set(int(node_id) for node_id in allowed_ids)
        goal_cost = {int(node_id): float(weight) for node_id, weight in goal_edges}
        if not goal_cost:
            return None, math.inf

        heap = []
        dist = {}
        parent = {}
        for node_id, cost in start_edges:
            node_id = int(node_id)
            if allowed is not None and node_id not in allowed:
                continue
            cost = float(cost)
            if cost < dist.get(node_id, math.inf):
                dist[node_id] = cost
                parent[node_id] = None
                heapq.heappush(heap, (cost, node_id))

        best_node = None
        best_total = math.inf
        while heap:
            cost, node = heapq.heappop(heap)
            if cost != dist.get(node):
                continue
            if cost >= best_total:
                break
            if node in goal_cost:
                total = cost + goal_cost[node]
                if total < best_total:
                    best_total = total
                    best_node = node
            for nbr, weight, edge_id in self.adj[node]:
                if edge_id in disabled_edges:
                    continue
                if allowed is not None and nbr not in allowed and nbr not in goal_cost:
                    continue
                new_cost = cost + weight
                if new_cost < dist.get(nbr, math.inf):
                    dist[nbr] = new_cost
                    parent[nbr] = node
                    heapq.heappush(heap, (new_cost, nbr))

        if best_node is None:
            return None, math.inf

        path = []
        node = best_node
        while node is not None:
            path.append(node)
            node = parent[node]
        path.reverse()
        return path, best_total


def geojson_to_metric_geometry(path, dst_crs):
    if not path:
        return None
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    source_crs = CRS.from_epsg(4326)
    crs_info = data.get("crs")
    if isinstance(crs_info, dict):
        name = crs_info.get("properties", {}).get("name")
        if name:
            source_crs = CRS.from_user_input(name)

    geometries = []
    if data.get("type") == "FeatureCollection":
        features = data.get("features", [])
    elif data.get("type") == "Feature":
        features = [data]
    else:
        features = [{"geometry": data}]
    for feature in features:
        geom_data = feature.get("geometry")
        if not geom_data:
            continue
        geom = shape(geom_data)
        if not geom.is_empty:
            geometries.append(geom)
    if not geometries:
        return None

    union = unary_union(geometries)
    transformer = Transformer.from_crs(source_crs, dst_crs, always_xy=True)
    return shapely_transform(transformer.transform, union)


class GlobalDynamicPlanner:
    def __init__(self, config):
        self.config = config
        apply_config(config)
        self.terrain = None
        self.nodes = None
        self.graph = None
        self.metadata = None
        self.macro_roadmap = None
        self.spatial_index = None
        self.dynamic_graph = None
        self.dynamic_macro_graph = None
        self.disabled_macro_edge_counts = {}
        self.blocked_macro_edges = set()
        self.penalized_macro_edges = {}
        self.load_profile = {}

    def load(self):
        timer = Timer()
        self.terrain = TerrainMap3D(
            tiff_path=self.config.map_path,
            clearance_margin=self.config.clearance_margin,
            gamma_max_deg=self.config.gamma_max_deg,
            horizontal_safety_distance=self.config.effective_horizontal_safety_distance_m,
            restricted_geojson_path=self.config.restricted_geojson_path,
            restricted_area_height=(
                self.config.absolute_altitude_ceiling_msl + self.config.restricted_area_height_buffer
                if self.config.absolute_altitude_ceiling_msl is not None
                else None
            ),
        )
        self.terrain.altitude_ceiling = self.config.absolute_altitude_ceiling_msl
        settings = derive_roadmap_settings(self.terrain, self.config)
        self.terrain.safe_cruise_ceiling = settings["safe_cruise_ceiling"]
        timer.mark("terrain_load_s")

        payload = load_roadmap_payload(self.config.roadmap_path, tile_id=DEFAULT_TILE_ID)
        self.nodes, self.graph, self.metadata, self.macro_roadmap = unpack_roadmap_payload(payload)
        timer.mark("roadmap_load_s")

        self.spatial_index = KDTree(np.asarray(self.nodes, dtype=float))
        timer.mark("kdtree_build_s")

        self.dynamic_graph = DisabledAwareGraph(self.nodes, self.graph, self.macro_roadmap)
        timer.mark("dynamic_graph_index_build_s")

        self.install_fast_globals()
        self.load_profile = {**timer.items, "startup_total_s": timer.total()}
        return self.load_profile

    def _build_dynamic_macro_graph(self, blocked_macro_edges=None, penalized_macro_edges=None):
        if not self.macro_roadmap:
            return None
        graph = self.macro_roadmap["graph"].copy()
        blocked_macro_edges = blocked_macro_edges or set()
        penalized_macro_edges = penalized_macro_edges or {}
        for cell_a, cell_b in list(graph.edges()):
            key = _macro_edge_key(cell_a, cell_b)
            if key in blocked_macro_edges:
                graph.remove_edge(cell_a, cell_b)
                continue
            ratio = penalized_macro_edges.get(key)
            if ratio is not None:
                graph[cell_a][cell_b]["weight"] = float(graph[cell_a][cell_b].get("weight", 1.0)) * (1.0 + 5.0 * float(ratio))
        return graph

    def _dynamic_hierarchical_search_context(self, start, goal, radius_cells=None):
        if not self.macro_roadmap:
            return self.spatial_index, None, {}, {
                "macro_path": None,
                "corridor_cells": set(),
                "fallback_reason": "no_macro",
            }

        macro_graph = self.dynamic_macro_graph or self.macro_roadmap["graph"]
        node_to_cell = self.macro_roadmap.get("node_to_cell") or []
        start_cell = nearest_macro_cell(
            start,
            self.spatial_index,
            node_to_cell,
            max_candidates=self.config.macro_nearest_cell_candidates,
        )
        goal_cell = nearest_macro_cell(
            goal,
            self.spatial_index,
            node_to_cell,
            max_candidates=self.config.macro_nearest_cell_candidates,
        )
        dynamic_macro_roadmap = dict(self.macro_roadmap)
        dynamic_macro_roadmap["graph"] = macro_graph
        macro_path = macro_astar_path(dynamic_macro_roadmap, start_cell, goal_cell)
        if not macro_path:
            return self.spatial_index, None, {}, {
                "start_cell": start_cell,
                "goal_cell": goal_cell,
                "macro_path": None,
                "corridor_cells": set(),
                "fallback_reason": "macro_path_missing",
            }

        if radius_cells is None:
            radius_cells = self.config.macro_corridor_radius_cells
        radius_cells = max(0, int(radius_cells))

        corridor_ids, corridor_cells = corridor_node_ids(
            self.macro_roadmap,
            macro_path,
            radius_cells,
        )
        corridor_ids = sorted(int(node_id) for node_id in corridor_ids if self.graph.has_node(int(node_id)))
        if len(corridor_ids) < 2:
            return self.spatial_index, None, {}, {
                "start_cell": start_cell,
                "goal_cell": goal_cell,
                "macro_path": macro_path,
                "corridor_cells": corridor_cells,
                "fallback_reason": "corridor_too_sparse",
            }
        local_coords = np.asarray([self.nodes[node_id] for node_id in corridor_ids], dtype=float)
        local_index = KDTree(local_coords)
        macro_path_blocked_edges = sum(
            1
            for a, b in zip(macro_path[:-1], macro_path[1:])
            if _macro_edge_key(a, b) in self.blocked_macro_edges
        )
        macro_path_disabled_support = sum(
            self.disabled_macro_edge_counts.get(_macro_edge_key(a, b), 0)
            for a, b in zip(macro_path[:-1], macro_path[1:])
        )
        return local_index, np.asarray(corridor_ids, dtype=int), {"allowed_node_ids": set(corridor_ids)}, {
            "start_cell": start_cell,
            "goal_cell": goal_cell,
            "macro_path": macro_path,
            "corridor_cells": corridor_cells,
            "fallback_reason": "",
            "macro_path_blocked_edges": macro_path_blocked_edges,
            "macro_path_disabled_support": macro_path_disabled_support,
            "corridor_node_count": len(corridor_ids),
            "corridor_cell_count": len(corridor_cells),
            "corridor_radius_cells": radius_cells,
        }

    def install_fast_globals(self):
        apply_config(self.config)
        fast_create_path.NODES_COORDS = self.nodes
        fast_create_path.GLOBAL_GRAPH = self.graph
        fast_create_path.SPATIAL_INDEX = self.spatial_index
        fast_create_path.ROADMAP_METADATA = self.metadata
        fast_create_path.MACRO_ROADMAP = self.macro_roadmap
        fast_create_path.MACRO_HUB_LABELS = None
        fast_create_path.TEMP_VIRTUAL_COORDS.clear()

    def endpoint_edges(self, coord, index, index_node_ids, dynamic_restricted_geom=None):
        total_nodes = len(index_node_ids) if index_node_ids is not None else len(self.nodes)
        checked = set()
        edges = []
        stats = {"candidate_count": 0, "los_checks": 0, "accepted_edges": 0}
        min_edges = max(1, int(self.config.endpoint_connection_min_edges))
        for k in fast_create_path._endpoint_candidate_counts(total_nodes):
            candidate_ids = fast_create_path._query_spatial_node_ids(coord, k, index, index_node_ids)
            for node_id in np.atleast_1d(candidate_ids):
                node_id = int(node_id)
                if node_id in checked:
                    continue
                checked.add(node_id)
                stats["candidate_count"] += 1
                node_coord = self.nodes[node_id]
                if not self.terrain.check_climb_rate(coord, node_coord):
                    continue
                stats["los_checks"] += 1
                if not self.terrain.line_of_sight_3d(np.asarray(coord), np.asarray(node_coord)):
                    continue
                if dynamic_restricted_geom is not None:
                    line = LineString([(float(coord[0]), float(coord[1])), (float(node_coord[0]), float(node_coord[1]))])
                    if line.intersects(dynamic_restricted_geom):
                        continue
                weight = fast_create_path._segment_energy(coord, node_coord, self.config.v_cruise, self.config.energy_params)
                edges.append((node_id, weight))
            if len(edges) >= min_edges:
                break
        stats["accepted_edges"] = len(edges)
        return edges, stats

    def query(self, start, goal, disabled_edges=None, dynamic_restricted_geom=None):
        timer = Timer()
        self.install_fast_globals()
        local_index, index_node_ids, macro_context, macro_stats = self._dynamic_hierarchical_search_context(start, goal)
        timer.mark("macro_context_s")

        fallback_used = False
        fallback_level = 0
        macro_widened_to_radius = None
        attempts = []
        if macro_context and macro_context.get("allowed_node_ids") is not None:
            attempts.append((
                f"macro_r{macro_stats.get('corridor_radius_cells', self.config.macro_corridor_radius_cells)}",
                local_index,
                index_node_ids,
                macro_context.get("allowed_node_ids"),
                macro_stats,
            ))
            current_radius = int(macro_stats.get("corridor_radius_cells", self.config.macro_corridor_radius_cells))
            max_radius = max(current_radius, int(getattr(self.config, "macro_corridor_max_radius_cells", current_radius)))
            for radius in range(current_radius + 1, max_radius + 1):
                t_context = time.perf_counter()
                wider_index, wider_ids, wider_context, wider_stats = self._dynamic_hierarchical_search_context(
                    start,
                    goal,
                    radius_cells=radius,
                )
                timer.items["macro_context_s"] = timer.items.get("macro_context_s", 0.0) + (time.perf_counter() - t_context)
                if wider_context.get("allowed_node_ids") is None:
                    break
                attempts.append((
                    f"macro_r{radius}",
                    wider_index,
                    wider_ids,
                    wider_context.get("allowed_node_ids"),
                    wider_stats,
                ))
        else:
            attempts.append(("macro", local_index if local_index is not None else self.spatial_index, index_node_ids, None, macro_stats))
        attempts.append(("full", self.spatial_index, None, None, macro_stats))

        last_error = None
        start_stats = goal_stats = {"candidate_count": 0, "los_checks": 0, "accepted_edges": 0}
        path_ids = None
        cost = math.inf
        for attempt_index, (attempt_name, active_index, active_ids, allowed_ids, attempt_macro_stats) in enumerate(attempts):
            if attempt_name == "full" and path_ids is not None:
                break
            if attempt_name == "full":
                fallback_used = True
                fallback_level = max(fallback_level, 4)
            elif attempt_index > 0:
                fallback_level = max(fallback_level, attempt_index)
            t0 = time.perf_counter()
            start_edges, start_stats = self.endpoint_edges(start, active_index, active_ids, dynamic_restricted_geom)
            goal_edges, goal_stats = self.endpoint_edges(goal, active_index, active_ids, dynamic_restricted_geom)
            timer.items[f"{attempt_name}_endpoint_connect_s"] = time.perf_counter() - t0
            if not start_edges or not goal_edges:
                last_error = nx.NetworkXNoPath({"start_edges": len(start_edges), "goal_edges": len(goal_edges)})
                continue

            t0 = time.perf_counter()
            path_ids, cost = self.dynamic_graph.dijkstra(
                start_edges,
                goal_edges,
                disabled_edges=disabled_edges,
                allowed_ids=allowed_ids,
            )
            timer.items[f"{attempt_name}_disabled_aware_dijkstra_s"] = time.perf_counter() - t0
            if path_ids is not None:
                macro_stats = attempt_macro_stats
                if attempt_name.startswith("macro_r") and attempt_index > 0:
                    macro_widened_to_radius = attempt_macro_stats.get("corridor_radius_cells")
                break
            last_error = nx.NetworkXNoPath(f"{attempt_name} disabled-aware graph path not found")

        timer.mark("route_search_s")
        timer.items["endpoint_connect_s"] = sum(
            value for key, value in timer.items.items() if key.endswith("_endpoint_connect_s")
        )
        timer.items["disabled_aware_dijkstra_s"] = sum(
            value for key, value in timer.items.items() if key.endswith("_disabled_aware_dijkstra_s")
        )
        if path_ids is None:
            raise last_error or nx.NetworkXNoPath("disabled-aware graph path not found")

        raw_path = [start] + [self.nodes[node_id] for node_id in path_ids] + [goal]
        valid = fast_create_path.validate_path_against_terrain(raw_path, self.terrain, label="dynamic raw")
        if valid and dynamic_restricted_geom is not None:
            for a, b in zip(raw_path[:-1], raw_path[1:]):
                if LineString([(float(a[0]), float(a[1])), (float(b[0]), float(b[1]))]).intersects(dynamic_restricted_geom):
                    valid = False
                    break
        timer.mark("validation_s")
        metrics = fast_create_path.calculate_metrics(raw_path, self.config.v_cruise, self.config.energy_params)
        timer.mark("metrics_s")
        return {
            **timer.items,
            "query_total_s": timer.total(),
            "raw_nodes": len(path_ids),
            "segments": metrics["segments"],
            "energy_j": metrics["energy"],
            "length_2d_m": metrics["length_2d"],
            "graph_cost": cost,
            "safe": bool(valid),
            "fallback_used": bool(fallback_used),
            "fallback_level": int(fallback_level),
            "macro_corridor_widened_to_radius": macro_widened_to_radius,
            "macro_path_len": len(macro_stats.get("macro_path") or []),
            "corridor_node_count": macro_stats.get("corridor_node_count", 0),
            "corridor_cell_count": macro_stats.get("corridor_cell_count", 0),
            "macro_path_blocked_edges": macro_stats.get("macro_path_blocked_edges", 0),
            "macro_path_disabled_support": macro_stats.get("macro_path_disabled_support", 0),
            "macro_fallback_reason": macro_stats.get("fallback_reason", ""),
            "start_edges": len(start_edges),
            "goal_edges": len(goal_edges),
            "endpoint_candidate_count": start_stats["candidate_count"] + goal_stats["candidate_count"],
            "endpoint_los_checks": start_stats["los_checks"] + goal_stats["los_checks"],
            "endpoint_accepted_edges": start_stats["accepted_edges"] + goal_stats["accepted_edges"],
            "path": raw_path,
        }

    def customize_restricted(self, restricted_geojson_path):
        timer = Timer()
        geom = geojson_to_metric_geometry(restricted_geojson_path, self.terrain.dst_crs)
        timer.mark("restricted_load_transform_s")
        disabled_edges = self.dynamic_graph.disabled_edges_for_geometry(geom)
        timer.mark("edge_mask_query_s")
        (
            self.disabled_macro_edge_counts,
            self.blocked_macro_edges,
            self.penalized_macro_edges,
        ) = self.dynamic_graph.macro_disable_summary(disabled_edges)
        self.dynamic_macro_graph = self._build_dynamic_macro_graph(
            blocked_macro_edges=self.blocked_macro_edges,
            penalized_macro_edges=self.penalized_macro_edges,
        )
        timer.mark("macro_customization_s")
        return geom, disabled_edges, {
            **timer.items,
            "customization_total_s": timer.total(),
            "disabled_macro_edge_count": len(self.disabled_macro_edge_counts),
            "blocked_macro_edge_count": len(self.blocked_macro_edges),
            "penalized_macro_edge_count": len(self.penalized_macro_edges),
        }


def load_or_generate_missions(config, count, seed, missions_csv=None):
    if missions_csv and Path(missions_csv).exists():
        df = pd.read_csv(missions_csv).head(count)
        missions = []
        for _, row in df.iterrows():
            missions.append(
                {
                    "mission_id": int(row["mission_id"]),
                    "start": [float(row["start_x"]), float(row["start_y"]), float(row["start_z"])],
                    "goal": [float(row["goal_x"]), float(row["goal_y"]), float(row["goal_z"])],
                }
            )
        return missions
    return bench.generate_missions(config, count, seed)


def main():
    parser = argparse.ArgumentParser(description="Global dynamic restricted-edge planner prototype.")
    parser.add_argument("--output-dir", default="benchmark_turkey")
    parser.add_argument("--missions", type=int, default=30)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--missions-csv", default="benchmark_turkey/missions.csv")
    parser.add_argument("--restricted", default="restricted_areas.example.geojson")
    parser.add_argument("--out", default="dynamic_restricted_results.csv")
    args = parser.parse_args()

    config = make_dynamic_config(args.output_dir)
    planner = GlobalDynamicPlanner(config)
    load_profile = planner.load()
    print(f"[STARTUP] {load_profile}")

    geom, disabled_edges, customization = planner.customize_restricted(args.restricted)
    print(
        f"[CUSTOMIZE] disabled_edges={len(disabled_edges)}/{len(planner.dynamic_graph.edge_pairs)} "
        f"profile={customization}"
    )

    missions = load_or_generate_missions(config, args.missions, args.seed, args.missions_csv)
    rows = []
    for mission in missions:
        try:
            row = planner.query(
                mission["start"],
                mission["goal"],
                disabled_edges=disabled_edges,
                dynamic_restricted_geom=geom,
            )
            status = "ok" if row["safe"] else "violation"
            error = ""
        except Exception as exc:
            row = {"query_total_s": math.nan, "safe": False}
            status = "failed"
            error = repr(exc)
        row.update(
            {
                "mission_id": mission["mission_id"],
                "status": status,
                "error": error,
                "disabled_edge_count": len(disabled_edges),
                **customization,
                **load_profile,
            }
        )
        rows.append(row)
        print(
            f"[MISSION {mission['mission_id']}] {status} "
            f"query={row.get('query_total_s', math.nan):.6f}s error={error[:100]}"
        )

    out_path = Path(args.output_dir) / args.out
    pd.DataFrame(rows).to_csv(out_path, index=False)
    df = pd.DataFrame(rows)
    print(df.groupby("status").size())
    ok = df[df["status"] == "ok"]
    if not ok.empty:
        print(ok[["customization_total_s", "query_total_s", "endpoint_connect_s", "disabled_aware_dijkstra_s", "validation_s"]].median())
    print(f"[OK] Yazildi: {out_path}")


if __name__ == "__main__":
    main()
