from __future__ import annotations

import argparse
import json
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from shapely.geometry import Point
from shapely.ops import transform as shapely_transform

from global_terrain import GlobalTerrainMosaic


def run(args):
    output = Path(args.output_dir)
    summary = json.loads((output / "summary.json").read_text(encoding="utf-8"))
    terrain = GlobalTerrainMosaic(summary["configuration"]["store"])
    zones = {zone["zone_id"]: zone for zone in summary["zones"]}
    examples = [
        row for row in summary["rows"]
        if row["scenario"] == "zone_crossing" and row["status"] == "ok" and row["route_lonlat"]
    ][: args.examples]
    if not examples:
        raise RuntimeError("No successful zone-crossing routes are available to plot")
    columns = 3
    rows = int(np.ceil(len(examples) / columns))
    figure, axes = plt.subplots(rows, columns, figsize=(15, 4.8 * rows), constrained_layout=True)
    axes = np.atleast_1d(axes).ravel()
    for axis, example in zip(axes, examples):
        zone = zones[example["target_zone_id"]]
        x, y = terrain.transformer.transform(*zone["center_lonlat"])
        geometry = Point(float(x), float(y)).buffer(float(zone["radius_m"]))
        geometry = shapely_transform(terrain._to_lonlat.transform, geometry)
        zx, zy = geometry.exterior.xy
        route = np.asarray(example["route_lonlat"], dtype=float)
        axis.fill(zx, zy, color="#ef4444", alpha=0.25, label="restricted zone")
        axis.plot(zx, zy, color="#dc2626", linewidth=1.0)
        axis.plot(route[:, 0], route[:, 1], color="#0f766e", linewidth=1.5, label="returned route")
        axis.scatter(*example["start_lonlat"], color="#166534", s=22, label="start")
        axis.scatter(*example["goal_lonlat"], color="#1d4ed8", marker="x", s=22, label="mission goal")
        all_lon = np.r_[route[:, 0], np.asarray(zx)]
        all_lat = np.r_[route[:, 1], np.asarray(zy)]
        lon_pad = max(0.025, (all_lon.max() - all_lon.min()) * 0.35)
        lat_pad = max(0.025, (all_lat.max() - all_lat.min()) * 0.35)
        axis.set_xlim(all_lon.min() - lon_pad, all_lon.max() + lon_pad)
        axis.set_ylim(all_lat.min() - lat_pad, all_lat.max() + lat_pad)
        axis.set_aspect("equal", adjustable="box")
        axis.grid(alpha=0.25)
        axis.set_title(f"Mission {example['mission']}: {example['wall_ms']:.0f} ms")
    for axis in axes[len(examples):]:
        axis.set_visible(False)
    axes[0].legend(loc="best", fontsize=8)
    figure.suptitle("Restricted-Zone Avoidance: Successful Zone-Crossing Samples", fontsize=15)
    path = output / "zone_crossing_response_examples.png"
    figure.savefig(path, dpi=180)
    plt.close(figure)
    print(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/turkey_random_zones")
    parser.add_argument("--examples", type=int, default=6)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
