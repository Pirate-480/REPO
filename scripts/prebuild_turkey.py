"""Checkpoint'li RouteCore tile ön-inşası; Marmara → Ege → Türkiye sırası.

Örnek: py -3.14 scripts/prebuild_turkey.py --pilot 3
Durdur: proje kökünde ``prebuild.stop`` oluştur. Devam: aynı komut / --resume.
"""
from __future__ import annotations

import argparse, json, math, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from route_core.config import PlannerConfig
from route_core.offline import build_store, make_dem_terrain_fn
from route_core.store import CSRStore
from route_core.terrain import wgs84_to_metric

ROOT = Path(__file__).resolve().parents[1]
DEM = ROOT / "COP90_hh_subset_34N_43N_24E_45E"
STOP = ROOT / "prebuild.stop"


def tiles_for_lonlat(cfg, west, south, east, north):
    tr, T = wgs84_to_metric(cfg), cfg.tile_size_m
    xy = [tr.transform(lon, lat) for lon in (west, east) for lat in (south, north)]
    xs, ys = zip(*xy)
    return [(tx, ty) for tx in range(math.floor(min(xs)/T), math.floor(max(xs)/T)+1)
            for ty in range(math.floor(min(ys)/T), math.floor(max(ys)/T)+1)]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--output", type=Path, default=ROOT / "route_core_turkey_staging.db")
    p.add_argument("--progress", type=Path, default=ROOT / "artifacts" / "prebuild_progress.json")
    p.add_argument("--pilot", type=int, default=0, help="yalnız ilk N eksik tile")
    p.add_argument("--priority-only", action="store_true", help="yalnız Marmara ve Ege'yi isle")
    args = p.parse_args()
    cfg = PlannerConfig(); T = cfg.tile_size_m
    marmara = tiles_for_lonlat(cfg, 26.0, 39.5, 31.5, 42.2)
    ege = tiles_for_lonlat(cfg, 25.0, 36.0, 30.8, 40.5)
    turkey = tiles_for_lonlat(cfg, 24.0, 34.0, 45.0, 43.0)
    queue = list(dict.fromkeys(marmara + ege if args.priority_only else marmara + ege + turkey))
    store = CSRStore(args.output); store.init_schema(cfg, (0.0, 0.0))
    have = {tuple(row) for row in store.conn.execute("SELECT tx,ty FROM tiles").fetchall()}
    todo = [tile for tile in queue if tile not in have]
    if args.pilot: todo = todo[:args.pilot]
    args.progress.parent.mkdir(parents=True, exist_ok=True)
    terrain = make_dem_terrain_fn(DEM, cfg); durations=[]; started=time.time()
    for done, (tx, ty) in enumerate(todo, 1):
        if STOP.exists():
            print("DURDURULDU: checkpoint kaydedildi; --resume ile devam edin."); break
        t=time.time(); core=(tx*T,ty*T,(tx+1)*T,(ty+1)*T)
        build_store(core, cfg, args.output, terrain, origin_xy=(0.0,0.0), format_version=1)
        durations.append(time.time()-t); mean=sum(durations)/len(durations); remaining=len(todo)-done
        state={"state":"RUNNING","completed_this_run":done,"remaining":remaining,"tile":[tx,ty],
               "mean_tile_s":round(mean,1),"eta_s":round(mean*remaining,1),"priority":"Marmara→Ege→Türkiye"}
        args.progress.write_text(json.dumps(state,ensure_ascii=False,indent=2),encoding="utf-8")
        print(f"[{done}/{len(todo)}] tile=({tx},{ty}) %{done/len(todo)*100:.1f} ETA={mean*remaining/3600:.1f}saat")
    else:
        elapsed = time.time()-started
        args.progress.write_text(json.dumps({"state":"COMPLETE","elapsed_s":round(elapsed,1),
            "completed_this_run":len(todo),"mean_tile_s":round(elapsed/max(len(todo),1),1),
            "priority":"Marmara→Ege→Türkiye"},indent=2),encoding="utf-8")
    store.close()

if __name__ == "__main__": main()
