"""Paket E kabul testi: on uzak hedefte v2 store ve ilk-istek gecikmesi.

Kullanim:
    py -3.14 scripts/validate_turkey_prebuild.py

Her sorgu farkli bir koridor yuklettigi icin ``wall_s`` ilk-istek suresidir.
Bu arac lazy build yapmaz; yalnizca tamamlanmis v2 SQLite store'u okur.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from route_core.config import PlannerConfig
from route_core.offline import make_dem_terrain_fn
from route_core.service import PlannerService
from route_core.store import CSRStore
from route_core.terrain import wgs84_to_metric
from route_core.tileprovider import SQLiteTileProvider

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "route_core_turkey_v2.db"
DEM = ROOT / "COP90_hh_subset_34N_43N_24E_45E"
OUTPUT = ROOT / "artifacts" / "turkey_prebuild_acceptance_2026-07-16.json"

# Birbirinden uzak, tekrar uretilebilir ulke-geneli görevler (lon, lat).
MISSIONS = (
    ("edirne-kars", (26.56, 41.68), (43.10, 40.60)),
    ("izmir-van", (27.14, 38.42), (43.38, 38.49)),
    ("antalya-samsun", (30.71, 36.90), (36.34, 41.28)),
    ("mugla-trabzon", (28.37, 37.22), (39.72, 41.00)),
    ("canakkale-hakkari", (26.41, 40.15), (43.74, 37.57)),
    ("mersin-erzurum", (34.64, 36.81), (41.27, 39.90)),
    ("istanbul-diyarbakir", (28.98, 41.01), (40.23, 37.91)),
    ("sinop-gaziantep", (35.15, 42.03), (37.38, 37.07)),
    ("tekirdag-agri", (27.51, 40.98), (43.05, 39.72)),
    ("aydin-artvin", (27.84, 37.85), (41.82, 41.18)),
)


def main() -> None:
    cfg = PlannerConfig()
    store = CSRStore(DB)
    meta = store.read_meta()
    if meta["format_version"] != 2:
        raise RuntimeError("Kabul testi v2 store gerektirir")
    tile_count = store.conn.execute("SELECT COUNT(*) FROM tiles_v2").fetchone()[0]
    store.close()

    provider = SQLiteTileProvider(DB, cfg.tile_cache_budget_bytes)
    service = PlannerService(provider, make_dem_terrain_fn(DEM, cfg), cfg)
    project = wgs84_to_metric(cfg)
    rows = []
    for mission_id, start_ll, goal_ll in MISSIONS:
        sx, sy = project.transform(*start_ll)
        gx, gy = project.transform(*goal_ll)
        # 3000 m, dondurulmus RouteCore servis tavani katmanidir.
        start, goal = (sx, sy, 3000.0), (gx, gy, 3000.0)
        t0 = time.perf_counter()
        result = service.plan(start, goal, mission_id=mission_id)
        wall_s = time.perf_counter() - t0
        cache = result.get("stats", {}).get("tile_cache", {})
        row = {
            "mission_id": mission_id,
            "state": result["state"],
            "wall_s": round(wall_s, 3),
            "cold_load_s": result.get("stats", {}).get("timings", {}).get("cold_load_s"),
            "corridor_widening_count": result.get("stats", {}).get("corridor_widening_count"),
            "tile_cache": cache,
            "error": result.get("error_details"),
        }
        rows.append(row)
        print(json.dumps(row, ensure_ascii=False))

    latencies = np.array([row["wall_s"] for row in rows], dtype=float)
    no_missing_tiles = all(row["tile_cache"].get("misses", 0) > 0 for row in rows)
    payload = {
        "acceptance": "Paket E - Türkiye ön-inşa",
        "store": str(DB.name),
        "format_version": meta["format_version"],
        "tile_count": tile_count,
        "queries": rows,
        "summary": {
            "query_count": len(rows),
            "ready_count": sum(row["state"] == "READY" for row in rows),
            "first_request_median_s": round(float(np.median(latencies)), 3),
            "first_request_p90_s": round(float(np.percentile(latencies, 90)), 3),
            "first_request_max_s": round(float(latencies.max()), 3),
            "all_first_requests_le_3s": bool(np.all(latencies <= 3.0)),
            "all_queries_loaded_prebuilt_tiles": no_missing_tiles,
        },
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print("OZET", json.dumps(payload["summary"], ensure_ascii=False))


if __name__ == "__main__":
    main()
