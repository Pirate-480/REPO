from __future__ import annotations

import argparse
import csv
from pathlib import Path

import geopandas as gpd
import matplotlib.pyplot as plt
import numpy as np


def _read_path(path: Path):
    with path.open(newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    return [(float(row["longitude"]), float(row["latitude"])) for row in rows]


def main() -> None:
    parser = argparse.ArgumentParser(description="Render saved planner outputs without running a new query.")
    parser.add_argument("--missions-dir", required=True)
    parser.add_argument("--boundary", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    paths = []
    for csv_path in sorted(Path(args.missions_dir).glob("*/path_latlon.csv")):
        points = _read_path(csv_path)
        if len(points) >= 2:
            paths.append((csv_path.parent.name, points))
    if not paths:
        raise RuntimeError("No saved path_latlon.csv outputs found.")

    countries = gpd.read_file(args.boundary)
    name_column = next((column for column in countries.columns if column.lower() in {"name", "admin", "sovereignt"}), None)
    turkey = countries[countries[name_column].astype(str).str.contains("Turkey|T\u00fcrkiye", case=False, regex=True)] if name_column else countries
    if turkey.empty:
        raise RuntimeError("Turkey boundary not found in the supplied dataset.")

    all_points = np.asarray([point for _, points in paths for point in points], dtype=float)
    min_lon, min_lat = np.min(all_points, axis=0)
    max_lon, max_lat = np.max(all_points, axis=0)
    lon_pad = max(0.04, (max_lon - min_lon) * 0.35)
    lat_pad = max(0.04, (max_lat - min_lat) * 0.35)

    fig, (overview, zoom) = plt.subplots(1, 2, figsize=(15, 7.8), constrained_layout=True)
    for ax in (overview, zoom):
        turkey.plot(ax=ax, color="#e8edf0", edgecolor="#3d4d5c", linewidth=0.8, zorder=0)
    for _mission_id, points in paths:
        lons, lats = zip(*points)
        for ax in (overview, zoom):
            ax.plot(lons, lats, color="#007c91", alpha=0.48, linewidth=1.5, zorder=2)
            ax.scatter([lons[0]], [lats[0]], s=18, color="#167a3f", zorder=3)
            ax.scatter([lons[-1]], [lats[-1]], s=18, color="#b73b2f", zorder=3)

    overview.set_title("Turkey Overview", loc="left", fontsize=13)
    overview.set_xlim(25, 45.5)
    overview.set_ylim(34.5, 43)
    overview.add_patch(
        plt.Rectangle(
            (min_lon - lon_pad, min_lat - lat_pad),
            (max_lon - min_lon) + 2 * lon_pad,
            (max_lat - min_lat) + 2 * lat_pad,
            fill=False,
            edgecolor="#c17a00",
            linewidth=1.5,
            zorder=4,
        )
    )
    zoom.set_title("Zoom: All Saved Paths Occupy One Small Corridor", loc="left", fontsize=13)
    zoom.set_xlim(min_lon - lon_pad, max_lon + lon_pad)
    zoom.set_ylim(min_lat - lat_pad, max_lat + lat_pad)
    for ax in (overview, zoom):
        ax.set_xlabel("Longitude")
        ax.set_ylabel("Latitude")
        ax.grid(color="#9aa7b0", alpha=0.25, linewidth=0.6)
    zoom.text(
        0.01,
        0.01,
        f"{len(paths)} saved missions\n"
        "Each: 2 waypoints = 1 straight segment\n"
        "Source: los_off, validate_edges=false\n"
        "This is not a Turkey-wide random-route sample.",
        transform=zoom.transAxes,
        fontsize=9,
        va="bottom",
        color="#24313a",
        bbox={"facecolor": "white", "edgecolor": "#b8c3cb", "alpha": 0.9, "pad": 5},
    )
    fig.suptitle("Existing Planner Output Diagnostic", x=0.01, ha="left", fontsize=17)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output, dpi=180)
    print(f"saved_paths={len(paths)} output={output}")


if __name__ == "__main__":
    main()
