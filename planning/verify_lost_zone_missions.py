from __future__ import annotations

import argparse
import json
from pathlib import Path

from shapely.geometry import LineString, Point

from global_terrain import GlobalTerrainMosaic


def run(args):
    old = json.loads(Path(args.old).read_text(encoding="utf-8"))
    new = json.loads(Path(args.new).read_text(encoding="utf-8"))
    terrain = GlobalTerrainMosaic(old["configuration"]["store"])
    zones = {
        item["zone_id"]: Point(*terrain.transformer.transform(*item["center_lonlat"])).buffer(item["radius_m"])
        for item in old["zones"]
    }
    old_ok = {row["mission"]: row for row in old["rows"] if row["status"] == "ok"}
    new_ok = {row["mission"] for row in new["rows"] if row["status"] == "ok"}
    rows = []
    for mission, row in old_ok.items():
        if mission in new_ok:
            continue
        points = [terrain.transformer.transform(*point) for point in row["route_lonlat"]]
        intersections = []
        for index, (a, b) in enumerate(zip(points[:-1], points[1:])):
            line = LineString([a, b])
            hit_ids = [zone_id for zone_id, zone in zones.items() if line.intersects(zone)]
            if hit_ids:
                intersections.append({"segment_index": index, "zone_ids": hit_ids})
        rows.append({
            "mission": mission,
            "target_zone_id": row["target_zone_id"],
            "old_route_zone_intersections": intersections,
            "old_log_reports_zone_intersection": "aktif restricted-zone ile kesisen segment bulundu" in row["log_tail"],
        })
    result = {"lost_missions": rows}
    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    Path(args.output).write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--old", default="planning/benchmark_outputs/turkey_random_zones_ceiling_fixed/summary.json")
    parser.add_argument("--new", default="planning/benchmark_outputs/turkey_random_zones_ceiling_fixed_v4/summary.json")
    parser.add_argument("--output", default="planning/benchmark_outputs/turkey_random_zones_ceiling_fixed_v5/lost_mission_zone_proof.json")
    run(parser.parse_args())


if __name__ == "__main__":
    main()
