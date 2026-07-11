from __future__ import annotations

import argparse
import csv
import ctypes
import json
import os
import time
from dataclasses import replace
from pathlib import Path

import numpy as np

import pipeline_config
from benchmark_portal_macro import endpoint_edges, metric_coord
from global_array_graph import ArrayGraph
from global_corridor_loader import load_moving_window_graph, reset_runtime_caches
from global_terrain import GlobalTerrainMosaic


class ProcessMemoryCounters(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.c_ulong),
        ("PageFaultCount", ctypes.c_ulong),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
        ("PrivateUsage", ctypes.c_size_t),
    ]


def process_memory():
    counters = ProcessMemoryCounters()
    counters.cb = ctypes.sizeof(counters)
    kernel32 = ctypes.windll.kernel32
    psapi = ctypes.windll.psapi
    kernel32.GetCurrentProcess.restype = ctypes.c_void_p
    psapi.GetProcessMemoryInfo.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong]
    psapi.GetProcessMemoryInfo.restype = ctypes.c_int
    handle = kernel32.GetCurrentProcess()
    ok = psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb)
    if not ok:
        return {"working_set_bytes": None, "peak_working_set_bytes": None, "commit_bytes": None}
    return {
        "working_set_bytes": int(counters.WorkingSetSize),
        "peak_working_set_bytes": int(counters.PeakWorkingSetSize),
        "commit_bytes": int(counters.PagefileUsage),
    }


def local_horizon_target(position, mission_goal, horizon_m):
    position = np.asarray(position, dtype=float)
    mission_goal = np.asarray(mission_goal, dtype=float)
    delta = mission_goal[:2] - position[:2]
    distance = float(np.linalg.norm(delta))
    if distance <= float(horizon_m):
        return mission_goal.tolist()
    result = position.copy()
    result[:2] += delta / distance * float(horizon_m)
    return result.tolist()


def run(args):
    store = str(Path(args.store).resolve())
    output = Path(args.output_dir)
    output.mkdir(parents=True, exist_ok=True)
    terrain = GlobalTerrainMosaic(store)
    mission_goal = metric_coord(terrain, 34.5, 39.5)
    longitude_samples = np.linspace(28.5, 33.5, args.positions)
    profiles = [
        (20_000.0, 10_000.0, 10_000.0),
        (40_000.0, 15_000.0, 15_000.0),
        (60_000.0, 20_000.0, 20_000.0),
        (100_000.0, 25_000.0, 25_000.0),
    ]
    rows = []
    parity_rows = []
    for lookahead, lateral, trailing in profiles:
        reset_runtime_caches()
        config = replace(
            pipeline_config.CONFIG,
            global_roadmap_store=store,
            moving_window_enabled=True,
            hierarchical_planning_enabled=False,
            macro_hub_labels_enabled=False,
            tile_roadmap_cache_size=args.tile_cache_size,
            moving_window_lookahead_seconds=1.0,
            moving_window_min_lookahead_m=lookahead,
            moving_window_max_lookahead_m=lookahead,
            moving_window_lateral_margin_m=lateral,
            moving_window_trailing_margin_m=trailing,
            moving_window_max_pinned_tiles=args.max_pinned_tiles,
        )
        for position_index, lon in enumerate(longitude_samples):
            position = metric_coord(terrain, float(lon), 39.5)
            local_goal = local_horizon_target(position, mission_goal, lookahead * args.goal_fraction)
            cold_t0 = time.perf_counter()
            loaded = load_moving_window_graph(
                store,
                terrain,
                position,
                goal_coord=mission_goal,
                speed_mps=config.v_cruise,
                config=config,
            )
            cold_ms = (time.perf_counter() - cold_t0) * 1000.0
            warm_t0 = time.perf_counter()
            warm = load_moving_window_graph(
                store,
                terrain,
                position,
                goal_coord=mission_goal,
                speed_mps=config.v_cruise,
                config=config,
            )
            warm_ms = (time.perf_counter() - warm_t0) * 1000.0
            graph = warm["graph"]
            start_edges, goal_edges = endpoint_edges(config, graph, position, local_goal, args.endpoint_k)
            array_graph = ArrayGraph(graph, config=config)
            search_t0 = time.perf_counter()
            path, cost = array_graph.astar(start_edges, goal_edges, local_goal)
            search_ms = (time.perf_counter() - search_t0) * 1000.0
            stats = array_graph.get_last_stats()
            if path is None:
                raise RuntimeError(f"Moving-window path failed at profile={lookahead} position={lon}")
            if position_index == 0:
                dijkstra_graph = ArrayGraph(graph, config=config)
                _dijkstra_path, dijkstra_cost = dijkstra_graph.dijkstra(start_edges, goal_edges)
                parity_rows.append(
                    {
                        "lookahead_km": lookahead / 1000.0,
                        "astar_cost": float(cost),
                        "dijkstra_cost": float(dijkstra_cost),
                        "diff": float(cost - dijkstra_cost),
                    }
                )
            memory = process_memory()
            cache = warm["cache_stats"]
            working_set = memory["working_set_bytes"]
            commit = memory["commit_bytes"]
            rows.append(
                {
                    "lookahead_km": lookahead / 1000.0,
                    "lateral_km": lateral / 1000.0,
                    "trailing_km": trailing / 1000.0,
                    "position_index": position_index,
                    "position_lon": float(lon),
                    "selected_tiles": len(warm["selected_tile_ids"]),
                    "new_tiles": len(loaded["newly_loaded_tile_ids"]),
                    "evicted_tiles": len(loaded.get("evicted_tile_ids", [])),
                    "cached_tiles": int(cache["cached_tiles"]),
                    "decoded_cache_mib": float(cache["decoded_bytes"]) / (1024.0**2),
                    "cold_update_ms": cold_ms,
                    "tile_load_ms": float(loaded.get("tile_load_s", 0.0)) * 1000.0,
                    "merge_ms": float(loaded.get("merge_s", 0.0)) * 1000.0,
                    "warm_update_ms": warm_ms,
                    "search_ms": search_ms,
                    "expanded_nodes": int(stats["expanded_nodes"]),
                    "expanded_ratio": float(stats["expanded_nodes"]) / max(1, graph.number_of_nodes()),
                    "path_cost": float(cost),
                    "working_set_mib": None if working_set is None else working_set / (1024.0**2),
                    "commit_mib": None if commit is None else commit / (1024.0**2),
                }
            )
            print(
                f"[WINDOW] {lookahead/1000:.0f}km pos={position_index} tiles={len(warm['selected_tile_ids'])} "
                f"cold={cold_ms:.1f}ms warm={warm_ms:.1f}ms search={search_ms:.1f}ms",
                flush=True,
            )
        (output / "progress.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")

    with (output / "measurements.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    summaries = []
    for lookahead, _lateral, _trailing in profiles:
        sample = [row for row in rows if row["lookahead_km"] == lookahead / 1000.0]
        summaries.append(
            {
                "lookahead_km": lookahead / 1000.0,
                "mean_tiles": float(np.mean([row["selected_tiles"] for row in sample])),
                "max_tiles": int(max(row["selected_tiles"] for row in sample)),
                "max_cache_mib": float(max(row["decoded_cache_mib"] for row in sample)),
                "mean_cold_update_ms": float(np.mean([row["cold_update_ms"] for row in sample])),
                "p95_cold_update_ms": float(np.percentile([row["cold_update_ms"] for row in sample], 95)),
                "mean_warm_update_ms": float(np.mean([row["warm_update_ms"] for row in sample])),
                "mean_search_ms": float(np.mean([row["search_ms"] for row in sample])),
                "p95_search_ms": float(np.percentile([row["search_ms"] for row in sample], 95)),
                "peak_working_set_mib": (
                    None
                    if not any(row["working_set_mib"] is not None for row in sample)
                    else float(max(row["working_set_mib"] for row in sample if row["working_set_mib"] is not None))
                ),
            }
        )
    result = {"summaries": summaries, "parity": parity_rows, "measurements": rows}
    (output / "summary.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    lines = [
        "# Moving Window Production Benchmark",
        "",
        "Queries target a local horizon inside the active window; the distant mission goal is used only for heading.",
        "",
        "| lookahead km | mean/max tiles | cache MiB max | cold update mean/p95 ms | warm mean ms | search mean/p95 ms | peak WS MiB |",
        "|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for row in summaries:
        peak_ws = "" if row["peak_working_set_mib"] is None else f"{row['peak_working_set_mib']:.1f}"
        lines.append(
            f"| {row['lookahead_km']:.0f} | {row['mean_tiles']:.1f}/{row['max_tiles']} | {row['max_cache_mib']:.1f} | "
            f"{row['mean_cold_update_ms']:.1f}/{row['p95_cold_update_ms']:.1f} | {row['mean_warm_update_ms']:.1f} | "
            f"{row['mean_search_ms']:.1f}/{row['p95_search_ms']:.1f} | {peak_ws} |"
        )
    lines.extend(["", "## Cost Parity", "", "| lookahead km | A* cost | Dijkstra cost | diff |", "|---:|---:|---:|---:|"])
    for row in parity_rows:
        lines.append(
            f"| {row['lookahead_km']:.0f} | {row['astar_cost']:.6f} | {row['dijkstra_cost']:.6f} | {row['diff']:.6f} |"
        )
    (output / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/moving_window_production")
    parser.add_argument("--positions", type=int, default=6)
    parser.add_argument("--tile-cache-size", type=int, default=12)
    parser.add_argument("--max-pinned-tiles", type=int, default=12)
    parser.add_argument("--goal-fraction", type=float, default=0.75)
    parser.add_argument("--endpoint-k", type=int, default=48)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
