"""Route-quality benchmark (belge §14): seed'li, deterministik.

Kullanim: python scripts/benchmark.py [store.db] [n_sorgu]
Olculer: faz sureleri, expanded node, path cost, route/direct ratio, safety.
"""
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
from route_core.tileprovider import SQLiteTileProvider

DEM_DIR = Path(__file__).resolve().parents[1] / "COP90_hh_subset_34N_43N_24E_45E"
SEED = 42


def main():
    db = sys.argv[1] if len(sys.argv) > 1 else "demo_erciyes.db"
    n_q = int(sys.argv[2]) if len(sys.argv) > 2 else 15
    cfg = PlannerConfig()
    meta = CSRStore(db).read_meta()

    svc = PlannerService(SQLiteTileProvider(db), make_dem_terrain_fn(DEM_DIR, cfg), cfg)

    # store bbox'i icinden seed'li start/goal ciftleri (kenardan pay birak)
    rng = np.random.default_rng(SEED)
    # bbox'i meta'dan turet: origin + tile araligi bilinmiyor -> sorgu araligini
    # store insa bbox'ina gore ver (build script ile ayni merkez/yaricap)
    from route_core.terrain import wgs84_to_metric
    tr = wgs84_to_metric(cfg)
    cx, cy = tr.transform(35.45, 38.53)
    lo, hi = -40_000, 40_000  # 100 km bolgenin ici

    results = []
    for i in range(n_q):
        while True:
            sx, sy = rng.uniform(lo, hi, 2)
            gx, gy = rng.uniform(lo, hi, 2)
            if np.hypot(gx - sx, gy - sy) > 30_000:
                break
        sz, gz = rng.uniform(2500, 4000, 2)
        t0 = time.time()
        r = svc.plan((cx + sx, cy + sy, sz), (cx + gx, cy + gy, gz), mission_id=f"bench-{i}")
        wall = time.time() - t0
        row = {
            "id": i, "state": r["state"], "wall_s": round(wall, 3),
            "ratio": r["route_direct_ratio"],
            "length_km": round(r["total_length_m"] / 1000, 1),
            "energy_MJ": round(r["total_energy"] / 1e6, 2),
            "timings": r["stats"]["timings"],
            "expanded": r["stats"].get("expanded_nodes"),
            "error": r["error_details"],
        }
        results.append(row)
        print(json.dumps(row))

    ready = [r for r in results if r["state"] == "READY"]
    ratios = np.array([r["ratio"] for r in ready])
    hot = [r["wall_s"] - r["timings"]["cold_load_s"] for r in ready]
    print("\n=== OZET ===")
    print(f"READY: {len(ready)}/{len(results)}  (safety violation = 0 final validation garantisi)")
    if len(ready):
        print(f"route/direct: median={np.median(ratios):.3f}  p90={np.percentile(ratios, 90):.3f}  max={ratios.max():.3f}")
        print(f"hot latency: median={np.median(hot):.3f}s  p90={np.percentile(hot, 90):.3f}s  max={max(hot):.3f}s")
        cold = results[0]["timings"]["cold_load_s"]
        print(f"cold-load (bir kez): {cold:.2f}s")
        print(f"esikler: median<=1.20 {'OK' if np.median(ratios) <= 1.20 else 'IHLAL'}; "
              f"p90<=1.35 {'OK' if np.percentile(ratios, 90) <= 1.35 else 'IHLAL'}; "
              f"hot<1s {'OK' if np.median(hot) < 1.0 else 'IHLAL'}")
        worst = max(ready, key=lambda r: r["ratio"])
        if worst["ratio"] > 1.5:
            print(f"UYARI max>1.50 — worst-case manuel incele: sorgu {worst['id']}")


if __name__ == "__main__":
    main()
