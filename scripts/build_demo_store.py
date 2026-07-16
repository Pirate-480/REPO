"""Demo store insasi: Erciyes cevresi 100x100 km (offline on isleme).

Kullanim: python scripts/build_demo_store.py [cikti.db]
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from route_core.config import PlannerConfig
from route_core.offline import build_store, make_dem_terrain_fn
from route_core.terrain import wgs84_to_metric

DEM_DIR = Path(__file__).resolve().parents[1] / "COP90_hh_subset_34N_43N_24E_45E"
CENTER_LONLAT = (35.45, 38.53)  # Erciyes
HALF_KM = 50


def main():
    db = sys.argv[1] if len(sys.argv) > 1 else "demo_erciyes.db"
    cfg = PlannerConfig()
    tr = wgs84_to_metric(cfg)
    cx, cy = tr.transform(*CENTER_LONLAT)
    h = HALF_KM * 1000
    bbox = (cx - h, cy - h, cx + h, cy + h)
    print(f"bbox metrik: {[round(b) for b in bbox]}")
    Path(db).unlink(missing_ok=True)
    t0 = time.time()
    build_store(
        bbox, cfg, db,
        terrain_fn=make_dem_terrain_fn(DEM_DIR, cfg),
        origin_xy=(bbox[0], bbox[1]),
        progress=print,
    )
    size_mb = Path(db).stat().st_size / 1e6
    print(f"TAMAM: {db} ({size_mb:.1f} MB) — {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
