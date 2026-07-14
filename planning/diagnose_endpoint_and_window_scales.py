from __future__ import annotations
import argparse, contextlib, io, json, math
from dataclasses import replace
from pathlib import Path
import numpy as np
from shapely.geometry import Point
import fast_create_path, pipeline_config
from global_corridor_loader import clear_runtime_restricted_zones, reset_runtime_caches, runtime_restricted_segment_intersects
from global_terrain import GlobalTerrainMosaic

def safe(terrain, lonlat):
 x,y=terrain.transformer.transform(*lonlat); z=terrain.get_height(x,y)+terrain.clearance_margin+30.; return [float(x),float(y),float(min(z,terrain.altitude_ceiling-1))]
def configure(store, scale):
 c=replace(pipeline_config.CONFIG,global_planning_enabled=True,global_corridor_loading_enabled=True,global_query_backend='array_astar',global_roadmap_store=store,moving_window_enabled=True,moving_window_lookahead_seconds=1.,moving_window_min_lookahead_m=20000.*scale,moving_window_max_lookahead_m=20000.*scale,moving_window_lateral_margin_m=10000.*scale,moving_window_trailing_margin_m=10000.*scale,moving_window_goal_fraction=.75,moving_window_max_pinned_tiles=None,hierarchical_planning_enabled=False,macro_hub_labels_enabled=False,restricted_geojson_path=None,endpoint_connection_early_exit_edges=None,launch_visualizer=False)
 pipeline_config.CONFIG=c; fast_create_path.CONFIG=c; return c
def profile(terrain,a,b):
 d=np.asarray(b)-np.asarray(a); horiz=math.hypot(d[0],d[1]); angle=math.degrees(math.atan2(abs(d[2]),max(horiz,1e-9))); steps=max(1,int(math.dist(a,b)/250)); clear=[]
 for i in range(steps+1):
  p=np.asarray(a)+(i/steps)*d; clear.append(float(p[2]-terrain.get_height(p[0],p[1])))
 return {'start_z':a[2],'node_z':b[2],'horizontal_m':horiz,'distance_3d_m':math.dist(a,b),'required_climb_deg':angle,'limit_deg':terrain.gamma_max_deg,'min_terrain_clearance_m':min(clear),'los_ok':terrain.line_of_sight_3d(a,b),'climb_ok':terrain.check_climb_rate(a,b),'zone_intersects':runtime_restricted_segment_intersects(a,b),'required_horizontal_for_delta_m':abs(d[2])/math.tan(terrain.gamma_max),'horizontal_deficit_m':max(0.,abs(d[2])/math.tan(terrain.gamma_max)-horiz)}
def run(args):
 src=json.loads(Path(args.input).read_text()); store=src['configuration']['store']; terrain=GlobalTerrainMosaic(store,clearance_margin=5.,cache_size=32); terrain.altitude_ceiling=2400.
 zones=[]
 for z in src['zones']:
  x,y=terrain.transformer.transform(*z['center_lonlat']); zones.append((z['zone_id'],Point(x,y).buffer(z['radius_m'])))
 failures=[r for r in src['rows'] if r['error'].startswith('NetworkXNoPath')]
 if args.missions:
  failures=[r for r in failures if r['mission'] in set(args.missions)]
 rows=[]
 for row in failures:
  scale_results=[]; endpoint=None
  for scale in args.scales:
   configure(store,scale); reset_runtime_caches(); clear_runtime_restricted_zones()
   for zid,g in zones: fast_create_path.add_mission_restricted_zone(zid,g)
   start,goal=safe(terrain,row['start_lonlat']),safe(terrain,row['goal_lonlat']); out=io.StringIO()
   try:
    with contextlib.redirect_stdout(out): fast_create_path.get_path_in_milliseconds(start,goal,terrain,lambda p:terrain.is_colliding(*p))
    status='found'
   except Exception as exc: status=type(exc).__name__
   state=fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH or {}; pg=state.get('planning_goal_coord',goal); graph=fast_create_path.GLOBAL_GRAPH
   item={'scale':scale,'status':status,'selected_tiles':len(state.get('selected_tile_ids',[])),'planning_goal_distance_m':math.dist(start,pg)}
   if graph is not None:
    dist,idx=graph.spatial_index.query(pg,k=1); node=graph.coords[int(idx)].tolist(); item['nearest_node_m']=float(dist)
    if scale==args.scales[0]: endpoint=profile(terrain,pg,node)
   scale_results.append(item)
  rows.append({'mission':row['mission'],'original_error':row['error'],'endpoint_profile_scale2':endpoint,'window_scales':scale_results})
 result={'rows':rows}; Path(args.output).write_text(json.dumps(result,indent=2)); print(json.dumps(result,indent=2))
def main():
 p=argparse.ArgumentParser(); p.add_argument('--input',default='planning/benchmark_outputs/turkey_random_zones_ceiling_fixed_v5/summary.json'); p.add_argument('--output',default='planning/benchmark_outputs/endpoint_window_diagnosis.json'); p.add_argument('--missions',type=int,nargs='*'); p.add_argument('--scales',type=float,nargs='+',default=[2.,4.,8.]); args=p.parse_args(); run(args)
if __name__=='__main__': main()
