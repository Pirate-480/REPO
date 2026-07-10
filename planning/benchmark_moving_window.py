from __future__ import annotations

import argparse
import json
import time
from dataclasses import replace
from pathlib import Path

from pyproj import Transformer

import pipeline_config
from global_corridor_loader import load_moving_window_graph
from global_terrain import GlobalTerrainMosaic


def metric_coord(terrain, lon, lat, alt=1800.0):
    transformer = Transformer.from_crs("EPSG:4326", terrain.dst_crs, always_xy=True)
    x, y = transformer.transform(float(lon), float(lat))
    return [float(x), float(y), float(alt)]


def run(args):
    store = str(Path(args.store).resolve())
    config = replace(
        pipeline_config.CONFIG,
        global_roadmap_store=store,
        moving_window_enabled=True,
        tile_roadmap_cache_size=int(args.tile_cache_size),
        moving_window_lookahead_seconds=float(args.lookahead_seconds),
        moving_window_lateral_margin_m=float(args.lateral_margin_m),
        moving_window_trailing_margin_m=float(args.trailing_margin_m),
        moving_window_min_lookahead_m=float(args.min_lookahead_m),
        moving_window_max_lookahead_m=None if args.max_lookahead_m is None else float(args.max_lookahead_m),
    )
    terrain = GlobalTerrainMosaic(store)
    start = metric_coord(terrain, 28.5, 39.5)
    mid = metric_coord(terrain, 30.5, 39.5)
    goal = metric_coord(terrain, 34.5, 39.5)

    rows = []
    for label, pos in [("start_window", start), ("mid_window", mid), ("mid_window_cached", mid)]:
        t0 = time.perf_counter()
        loaded = load_moving_window_graph(
            store,
            terrain,
            pos,
            goal_coord=goal,
            speed_mps=float(config.v_cruise),
            config=config,
        )
        rows.append(
            {
                "label": label,
                "elapsed_ms": (time.perf_counter() - t0) * 1000.0,
                "load_ms_reported": float(loaded["load_s"]) * 1000.0,
                "selected_tiles": len(loaded["selected_tile_ids"]),
                "newly_loaded_tiles": len(loaded["newly_loaded_tile_ids"]),
                "to_pin": len(loaded["pin_update"]["to_pin"]),
                "to_unpin": len(loaded["pin_update"]["to_unpin"]),
                "nodes": loaded["graph"].number_of_nodes(),
                "edges": loaded["graph"].number_of_edges(),
                "stitch_edges": int(loaded.get("stitch_edges", 0)),
                "selected_tile_ids": loaded["selected_tile_ids"],
            }
        )

    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "summary.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
    lines = ["# Moving Window Smoke", ""]
    lines.append("| step | tiles | new | pin | unpin | nodes | edges | ms |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|---:|")
    for row in rows:
        lines.append(
            f"| {row['label']} | {row['selected_tiles']} | {row['newly_loaded_tiles']} | "
            f"{row['to_pin']} | {row['to_unpin']} | {row['nodes']} | {row['edges']} | "
            f"{row['elapsed_ms']:.1f} |"
        )
    (out / "moving_window_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"[MOVING WINDOW] report: {out / 'moving_window_report.md'}")
    for row in rows:
        print(
            f"[MOVING WINDOW] {row['label']}: tiles={row['selected_tiles']} "
            f"new={row['newly_loaded_tiles']} pin={row['to_pin']} unpin={row['to_unpin']} "
            f"nodes={row['nodes']} edges={row['edges']} ms={row['elapsed_ms']:.1f}"
        )
    return rows


def main():
    parser = argparse.ArgumentParser(description="Smoke-test moving-window CSR tile loading.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/moving_window_smoke")
    parser.add_argument("--tile-cache-size", type=int, default=12)
    parser.add_argument("--lookahead-seconds", type=float, default=1200.0)
    parser.add_argument("--min-lookahead-m", type=float, default=20_000.0)
    parser.add_argument("--max-lookahead-m", type=float)
    parser.add_argument("--lateral-margin-m", type=float, default=20_000.0)
    parser.add_argument("--trailing-margin-m", type=float, default=10_000.0)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
