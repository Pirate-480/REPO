from __future__ import annotations

import argparse
import json
from pathlib import Path

from shapely.geometry import Point

from diagnose_zone_corridor_independence import config_for, reset_runtime, safe_coord
import fast_create_path
from global_terrain import GlobalTerrainMosaic


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mission", type=int, default=1)
    parser.add_argument("--input", default="planning/benchmark_outputs/turkey_random_zones_raw_gate/summary.json")
    args = parser.parse_args()
    source = json.loads(Path(args.input).read_text(encoding="utf-8"))
    store = str(Path(source["configuration"]["store"]).resolve())
    config = config_for(store)
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin)
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    zones = {}
    for item in source["zones"]:
        x, y = terrain.transformer.transform(*item["center_lonlat"])
        zones[item["zone_id"]] = Point(float(x), float(y)).buffer(float(item["radius_m"]))
    row = next(item for item in source["rows"] if item["mission"] == args.mission)
    reset_runtime(zones, True)
    start = safe_coord(terrain, row["start_lonlat"])
    goal = safe_coord(terrain, row["goal_lonlat"])
    print(f"[DEBUG] mission={args.mission} start={row['start_lonlat']} goal={row['goal_lonlat']}")
    fast_create_path.get_path_in_milliseconds(
        start, goal, terrain, lambda point: terrain.is_colliding(point[0], point[1], point[2])
    )
    print(f"[DEBUG] profile={fast_create_path.get_last_query_profile()}")


if __name__ == "__main__":
    main()
