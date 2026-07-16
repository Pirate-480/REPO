"""Uctan uca demo: Erciyes'i alcaktan kesen rota + no-fly zone sakinmasi.

Senaryo:
1. Zirvenin (3917 m) tam uzerinden gecen dogru hattinda, 2000 m irtifada ucus:
   dag hatti bloke eder -> planner dagin etrafindan/uzerinden sapmali (ratio > 1).
2. Ayni sorgu + rotanin ustune dairesel no-fly zone: rota zone'u da sakinmali.
3. Zone kaldirilinca (idempotent refcount) rota eski haline donmeli.

Kullanim: python scripts/demo_e2e.py [store.db]
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from route_core.config import PlannerConfig
from route_core.offline import make_dem_terrain_fn
from route_core.service import PlannerService
from route_core.terrain import wgs84_to_metric
from route_core.tileprovider import SQLiteTileProvider
from route_core.zones import NoFlyZone

DEM_DIR = Path(__file__).resolve().parents[1] / "COP90_hh_subset_34N_43N_24E_45E"
ERCIYES = (35.4467, 38.5317)  # zirve (lon, lat)


def show(tag, r):
    t = r["stats"]["timings"]
    if r["state"] != "READY":
        print(f"{tag}: {r['state']} — {r['error_details']}")
        return
    print(
        f"{tag}: READY  uzunluk={r['total_length_m']/1000:.1f} km  "
        f"ratio={r['route_direct_ratio']:.3f}  enerji={r['total_energy']/1e6:.2f} MJ  "
        f"segment={r['stats']['n_segments']}  "
        f"(astar={t['astar_s']:.2f}s, expanded={r['stats']['expanded_nodes']})"
    )


def main():
    db = sys.argv[1] if len(sys.argv) > 1 else "demo_erciyes.db"
    cfg = PlannerConfig()
    tr = wgs84_to_metric(cfg)
    ex, ey = tr.transform(*ERCIYES)

    svc = PlannerService(SQLiteTileProvider(db), make_dem_terrain_fn(DEM_DIR, cfg), cfg)

    # zirvenin tam uzerinden gecen dogu-bati hatti, 2000 m MSL
    start = (ex - 20_000.0, ey, 2000.0)
    goal = (ex + 20_000.0, ey, 2000.0)

    r1 = svc.plan(start, goal, mission_id="demo-daga-karsi")
    show("1) Erciyes hattinda 2000 m", r1)

    # rotanin orta noktasinin ustune 5 km yaricapli zone (yerden 5000 m'ye)
    from shapely.geometry import Point
    # zone'u 1. rotanin tam orta noktasinin ustune koy: rota degismek ZORUNDA
    lines = [s for s in r1["route"] if s["type"] == "line"]
    mid = lines[len(lines) // 2]["from"]
    zone = NoFlyZone(
        zone_id="demo-zone",
        polygon_xy=Point(mid[0], mid[1]).buffer(4_000.0),  # 4 km yaricapli daire
        zmin=0.0,
        zmax=5_000.0,
    )
    assert svc.add_zone(zone) is True
    assert svc.add_zone(zone) is False  # idempotent: ikinci ekleme no-op
    r2 = svc.plan(start, goal, mission_id="demo-zone-ile")
    show("2) + rota uzerinde NFZ", r2)

    assert svc.remove_zone("demo-zone") is True
    r3 = svc.plan(start, goal, mission_id="demo-zone-sonrasi")
    show("3) NFZ kaldirildi", r3)
    assert abs(r3["total_length_m"] - r1["total_length_m"]) < 1.0, "zone kaldirma rotayi geri getirmeli"

    # WGS84 JSON export (frontend formati)
    out = Path("demo_route.json")
    out.write_text(json.dumps(svc.to_wgs84(r2), indent=1), encoding="utf-8")
    print(f"WGS84 rota JSON: {out} ({out.stat().st_size} B)")


if __name__ == "__main__":
    main()
