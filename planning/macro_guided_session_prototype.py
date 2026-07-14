from __future__ import annotations
import argparse, contextlib, io, json, math, multiprocessing, queue, sqlite3, time
from dataclasses import replace
from pathlib import Path
import networkx as nx
import numpy as np
from pyproj import Transformer
from shapely.geometry import Point, Polygon

import fast_create_path, pipeline_config
from global_corridor_loader import _load_built_tiles, _load_tile_adjacency, _nearest_tile, clear_runtime_restricted_zones, reset_runtime_caches, unpack_csr
from global_terrain import GlobalTerrainMosaic

TARGETS={3,12,17,28,37}

def runtime_config(store):
 return replace(pipeline_config.CONFIG,global_planning_enabled=True,global_corridor_loading_enabled=True,global_query_backend='array_astar',global_roadmap_store=store,moving_window_enabled=True,moving_window_min_lookahead_m=20000.,moving_window_max_lookahead_m=20000.,moving_window_lateral_margin_m=10000.,moving_window_trailing_margin_m=10000.,moving_window_max_pinned_tiles=None,hierarchical_planning_enabled=False,macro_hub_labels_enabled=False,launch_visualizer=False)

def safe(terrain, lonlat):
 x,y=terrain.transformer.transform(*lonlat); z=terrain.get_height(x,y)+terrain.clearance_margin+30.; return [float(x),float(y),float(min(z,terrain.altitude_ceiling-1))]

def _local_leg_worker(store, start, goal, zone_specs, result_queue):
 """Run one local leg in an isolated process so its time budget is enforceable."""
 try:
  config=runtime_config(store); pipeline_config.CONFIG=config; fast_create_path.CONFIG=config
  terrain=GlobalTerrainMosaic(store,clearance_margin=config.clearance_margin,cache_size=32)
  terrain.altitude_ceiling=config.absolute_altitude_ceiling_msl
  reset_runtime_caches(); clear_runtime_restricted_zones()
  for zone_id, center, radius in zone_specs:
   x,y=terrain.transformer.transform(*center)
   fast_create_path.add_mission_restricted_zone(zone_id,Point(x,y).buffer(radius))
  with contextlib.redirect_stdout(io.StringIO()):
   route,_=fast_create_path.get_path_in_milliseconds(start,goal,terrain,lambda point:terrain.is_colliding(*point))
  result_queue.put({'status':'ok','endpoint':route[-1],'profile':fast_create_path.get_last_query_profile()})
 except fast_create_path.NoSafeRawPathError as exc:
  result_queue.put({'status':'NoSafeRawPathError','reason':exc.reason,'details':exc.details,'profile':fast_create_path.get_last_query_profile()})
 except nx.NetworkXNoPath:
  result_queue.put({'status':'NetworkXNoPath','profile':fast_create_path.get_last_query_profile()})
 except Exception as exc:
  result_queue.put({'status':'worker_error','error':repr(exc),'profile':fast_create_path.get_last_query_profile()})

def run_local_leg_with_budget(store, start, goal, zone_specs, timeout_s):
 context=multiprocessing.get_context('spawn'); result_queue=context.Queue(); process=context.Process(target=_local_leg_worker,args=(store,start,goal,zone_specs,result_queue))
 started=time.perf_counter(); process.start(); process.join(timeout_s); elapsed=time.perf_counter()-started
 if process.is_alive():
  process.terminate(); process.join()
  return {'status':'leg_timeout','elapsed_s':elapsed}
 try:
  result=result_queue.get(timeout=1.0)
 except queue.Empty:
  result={'status':'worker_error','error':f'worker exited {process.exitcode} without a result'}
 result['elapsed_s']=elapsed
 return result

def macro_path(tiles, adjacency, centers, terrain, start, goal, zones, banned):
 to_ll=Transformer.from_crs(terrain.dst_crs,'EPSG:4326',always_xy=True); slon,slat=to_ll.transform(*start[:2]); glon,glat=to_ll.transform(*goal[:2])
 source=_nearest_tile(tiles,slon,slat)['tile_id']; target=_nearest_tile(tiles,glon,glat)['tile_id']; g=nx.Graph()
 byid={t['tile_id']:t for t in tiles}
 def penalty(tid):
  t=byid[tid]; corners=[terrain.transformer.transform(x,y) for x,y in ((t['west'],t['south']),(t['east'],t['south']),(t['east'],t['north']),(t['west'],t['north']))]
  poly=Polygon(corners)
  # Coarse macro signal: avoid a zone-affected tile unless no alternate
  # macro corridor exists. Fine edge masking remains the safety authority.
  return 1e6 if any(poly.intersects(zone) for _zid,zone in zones) else 0.
 for a, nbrs in adjacency.items():
  for b,w in nbrs:
   if a in banned or b in banned: continue
   g.add_edge(a,b,weight=float(w)+penalty(a)+penalty(b))
 if source in banned or target in banned: return []
 def h(a,b):
  ax,ay=centers[a]; bx,by=centers[b]; return math.hypot(ax-bx,ay-by)
 try: return nx.astar_path(g,source,target,heuristic=h,weight='weight')
 except nx.NetworkXNoPath: return []

def next_snapped_waypoint(store, terrain, tiles, tile_path, current, goal, spacing):
 """Walk the macro polyline by `spacing`, then snap that projected point to PRM."""
 cursor=np.asarray(current[:2],dtype=float); remaining=float(spacing)
 target_xy=None
 for tid in tile_path[1:]:
  tile=next(tile for tile in tiles if tile['tile_id']==tid)
  lon=(tile['west']+tile['east'])/2; lat=(tile['south']+tile['north'])/2
  point=np.asarray(terrain.transformer.transform(lon,lat),dtype=float)
  distance=float(np.linalg.norm(point-cursor))
  if distance >= remaining:
   target_xy=cursor+(point-cursor)*(remaining/distance)
   break
  cursor=point; remaining-=distance
 if target_xy is None:
  return None, goal, float(math.dist(current,goal))
 inverse=Transformer.from_crs(terrain.dst_crs,'EPSG:4326',always_xy=True)
 lon,lat=inverse.transform(*target_xy); tile=_nearest_tile(tiles,lon,lat); tid=tile['tile_id']
 with sqlite3.connect(store) as conn:
  blob=conn.execute('SELECT tile_graph FROM tile_graphs WHERE tile_id=?',(tid,)).fetchone()[0]
 _ids,coords,*_=unpack_csr(blob); idx=int(np.argmin(np.sum((coords[:,:2]-target_xy)**2,axis=1)))
 waypoint=coords[idx].astype(float).tolist()
 return tid, waypoint, float(math.dist(current,waypoint))

def run(args):
 src=json.loads(Path(args.input).read_text()); store=src['configuration']['store']; c=runtime_config(store)
 pipeline_config.CONFIG=c; fast_create_path.CONFIG=c; terrain=GlobalTerrainMosaic(store,clearance_margin=c.clearance_margin,cache_size=32); terrain.altitude_ceiling=c.absolute_altitude_ceiling_msl
 zones=[]; zone_specs=[]
 for z in src['zones']:
  x,y=terrain.transformer.transform(*z['center_lonlat']); zones.append((z['zone_id'],Point(x,y).buffer(z['radius_m']))); zone_specs.append((z['zone_id'],z['center_lonlat'],z['radius_m']))
 tiles=_load_built_tiles(store); byid={t['tile_id']:t for t in tiles}; adj,centers=_load_tile_adjacency(store); results=[]
 selected=set(args.missions) if args.missions else TARGETS
 for row in src['rows']:
  if row['mission'] not in selected: continue
  current,goal=safe(terrain,row['start_lonlat']),safe(terrain,row['goal_lonlat']); banned=set(); history=[]; success=False; terminal_reason='max_legs'
  for step in range(args.max_legs):
   path=macro_path(tiles,adj,centers,terrain,current,goal,zones,banned)
   if not path:
    terminal_reason='NetworkXNoPath'
    break
   waypoint_tile, waypoint, waypoint_distance=next_snapped_waypoint(store,terrain,tiles,path,current,goal,args.waypoint_spacing_m)
   affected_tiles=[]
   for tid in path:
    tile=byid[tid]; corners=[terrain.transformer.transform(x,y) for x,y in ((tile['west'],tile['south']),(tile['east'],tile['south']),(tile['east'],tile['north']),(tile['west'],tile['north']))]
    if any(Polygon(corners).intersects(zone) for _zone_id,zone in zones): affected_tiles.append(tid)
   failures=0
   while failures<args.circuit_breaker:
    leg=run_local_leg_with_budget(store,current,waypoint,zone_specs,args.leg_timeout_s)
    common={'macro_tiles':len(path),'waypoint_tile':waypoint_tile,'waypoint_distance_m':waypoint_distance,'zone_affected_macro_tiles':affected_tiles,'elapsed_s':leg['elapsed_s'],'status':leg['status'],'profile':leg.get('profile',{})}
    if leg['status']=='ok':
     nxt=leg['endpoint']; progress=math.dist(current,nxt); common['progress_m']=progress; history.append(common)
     if progress<100.:
      history[-1]['status']='no_forward_progress'
      failures=args.circuit_breaker
      break
     current=nxt
     if math.dist(current,goal)<2000.:
      success=True; terminal_reason='success'
     break
    else:
     failures+=1
     if leg.get('reason'): common['reason']=leg['reason']
     if leg.get('details'): common['details']=leg['details']
     if leg.get('error'): common['error']=leg['error']
     history.append(common)
   if success: break
   if failures>=args.circuit_breaker:
    if waypoint_tile is None:
     terminal_reason='NetworkXNoPath'
     break
    banned.add(waypoint_tile)
    terminal_reason='circuit_breaker_replan'
  results.append({'mission':row['mission'],'success':success,'terminal_reason':terminal_reason,'legs':len(history),'history':history,'banned_tiles':sorted(banned)})
 out=Path(args.output);out.parent.mkdir(parents=True,exist_ok=True);out.write_text(json.dumps({'results':results},indent=2));print(json.dumps({'results':results},indent=2))
def main():
 p=argparse.ArgumentParser();p.add_argument('--input',default='planning/benchmark_outputs/turkey_random_zones_ceiling_fixed_v5/summary.json');p.add_argument('--output',default='planning/benchmark_outputs/macro_guided_session_prototype.json');p.add_argument('--max-legs',type=int,default=30);p.add_argument('--circuit-breaker',type=int,default=2);p.add_argument('--waypoint-spacing-m',type=float,default=60000.);p.add_argument('--leg-timeout-s',type=float,default=75.);p.add_argument('--missions',type=int,nargs='+');run(p.parse_args())
if __name__=='__main__':main()
