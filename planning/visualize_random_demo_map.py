from __future__ import annotations

import argparse
import json
from pathlib import Path

import geopandas as gpd
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import Circle


def main() -> None:
    parser = argparse.ArgumentParser(description="Render an existing random-route benchmark on a Turkey basemap.")
    parser.add_argument("--summary", required=True)
    parser.add_argument("--boundary", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    summary = json.loads(Path(args.summary).read_text(encoding="utf-8"))
    countries = gpd.read_file(args.boundary)
    name_column = next((column for column in countries.columns if column.lower() in {"name", "admin", "sovereignt"}), None)
    turkey = countries[countries[name_column].astype(str).str.contains("Turkey|T\u00fcrkiye", case=False, regex=True)]

    fig, ax = plt.subplots(figsize=(14, 8), constrained_layout=True)
    turkey.plot(ax=ax, color="#edf1f3", edgecolor="#35475a", linewidth=0.8, zorder=0)
    for zone in summary["zones"]:
        lon, lat = zone["center_lonlat"]
        radius_deg = float(zone["radius_m"]) / 111_000.0
        ax.add_patch(Circle((lon, lat), radius_deg, facecolor="#e75858", edgecolor="#b32128", alpha=0.32, linewidth=0.8, zorder=1))

    ok_count = failed_count = 0
    for row in summary["rows"]:
        start_lon, start_lat = row["start_lonlat"]
        goal_lon, goal_lat = row["goal_lonlat"]
        if row["status"] == "ok":
            route = np.asarray(row["route_lonlat"], dtype=float)
            ax.plot(route[:, 0], route[:, 1], color="#007c91", linewidth=1.8, alpha=0.9, zorder=3)
            ok_count += 1
        else:
            ax.plot([start_lon, goal_lon], [start_lat, goal_lat], color="#a9b2b9", linewidth=0.9, linestyle="--", alpha=0.85, zorder=2)
            failed_count += 1
        ax.scatter(start_lon, start_lat, color="#19733a", s=25, zorder=4)
        ax.scatter(goal_lon, goal_lat, color="#c84237", marker="x", s=34, zorder=4)
        ax.text((start_lon + goal_lon) / 2.0, (start_lat + goal_lat) / 2.0, str(row["mission"]), fontsize=8, color="#26353f", zorder=5)

    ax.set_xlim(25, 45.5)
    ax.set_ylim(34.5, 43)
    ax.set_xlabel("Longitude")
    ax.set_ylabel("Latitude")
    ax.set_title("Legacy los_off Visual Demo: Random Moving-Window Missions", loc="left", fontsize=15)
    ax.grid(color="#9aa7b0", alpha=0.22, linewidth=0.6)
    ax.text(
        0.01,
        0.01,
        f"{ok_count} planned route (teal) | {failed_count} no-path/invalid attempt (dashed gray)\n"
        "Green: start | Red x: goal | Red circles: runtime restricted zones\n"
        "Legacy los_off store: visual demo only, not a LoS-safety result.",
        transform=ax.transAxes,
        fontsize=9,
        va="bottom",
        bbox={"facecolor": "white", "edgecolor": "#b8c3cb", "alpha": 0.92, "pad": 5},
    )
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output, dpi=190)
    print(f"output={output} ok={ok_count} failed={failed_count}")


if __name__ == "__main__":
    main()
