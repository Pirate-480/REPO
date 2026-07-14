from __future__ import annotations
import json, sqlite3, argparse
from pathlib import Path
import numpy as np
import matplotlib.pyplot as plt
from matplotlib.collections import LineCollection
from shapely.geometry import Point
from global_corridor_loader import unpack_csr
from global_terrain import GlobalTerrainMosaic

MISSIONS={3,12,17,28,37}
def run(args):
 src=json.loads(Path(args.input).read_text()); out=Path(args.output); out.mkdir(parents=True,exist_ok=True)
 terrain=GlobalTerrainMosaic(src['configuration']['store']); terrain.altitude_ceiling=2400.; conn=sqlite3.connect(src['configuration']['store'])
 zones=[]
 for z in src['zones']:
  x,y=terrain.transformer.transform(*z['center_lonlat']); zones.append((z['zone_id'],Point(x,y).buffer(z['radius_m'])))
 rows=[r for r in src['rows'] if r['mission'] in MISSIONS]
 index=['# Persistent NoPath Visual Inspection','']
 for r in rows:
  sx,sy=terrain.transformer.transform(*r['start_lonlat']); gx,gy=terrain.transformer.transform(*r['goal_lonlat']);
  dx,dy=abs(gx-sx),abs(gy-sy); pad=.5*max(dx,dy,20000.); xmin,xmax=min(sx,gx)-pad,max(sx,gx)+pad; ymin,ymax=min(sy,gy)-pad,max(sy,gy)+pad
  fig,ax=plt.subplots(figsize=(10,8)); node_count=edge_count=0
  # Raster tiles are sampled from their DEM arrays; coordinates are projected
  # from catalog lon/lat bounds into the global mosaic CRS.
  tile_paths={tile['tile_id']:terrain._resolve_tile_path(tile) for tile in terrain.tiles}
  for tid,path,w,s,e,n in conn.execute('SELECT tile_id,path,west,south,east,north FROM raster_tiles'):
   tx0,ty0=terrain.transformer.transform(w,s); tx1,ty1=terrain.transformer.transform(e,n)
   if tx1<xmin or tx0>xmax or ty1<ymin or ty0>ymax: continue
   import rasterio
   raster_path=tile_paths[tid]
   with rasterio.open(raster_path) as ds:
    arr=ds.read(1, out_shape=(min(180,ds.height),min(180,ds.width)), masked=True)
   ax.imshow(arr,extent=(tx0,tx1,ty0,ty1),origin='upper',cmap='terrain',vmin=0,vmax=3000,alpha=.82,zorder=0)
   blob=conn.execute('SELECT tile_graph FROM tile_graphs WHERE tile_id=?',(tid,)).fetchone()[0]
   ids,coords,*rest=unpack_csr(blob); offsets,targets=rest[2],rest[3]
   inside=(coords[:,0]>=xmin)&(coords[:,0]<=xmax)&(coords[:,1]>=ymin)&(coords[:,1]<=ymax); inds=np.flatnonzero(inside); node_count+=len(inds)
   ax.scatter(coords[inds[::max(1,len(inds)//4000)],0],coords[inds[::max(1,len(inds)//4000)],1],s=1,c='k',alpha=.28,zorder=2)
   seg=[]
   for i in inds[::max(1,len(inds)//800)]:
    for j in targets[offsets[i]:offsets[i+1]][:3]: seg.append([coords[i,:2],coords[j,:2]])
   if seg: ax.add_collection(LineCollection(seg,colors='black',linewidths=.15,alpha=.16,zorder=1)); edge_count+=len(seg)
  for zid,z in zones:
   if z.intersects(Point((sx+gx)/2,(sy+gy)/2).buffer(pad)):
    x,y=z.exterior.xy; ax.fill(x,y,color='red',alpha=.16,zorder=3)
  ax.scatter([sx],[sy],marker='*',s=130,c='lime',edgecolors='black',label='start',zorder=5); ax.scatter([gx],[gy],marker='X',s=85,c='blue',edgecolors='white',label='goal',zorder=5)
  ax.contour([[0,0],[0,0]],levels=[2500],colors='red') if False else None
  ax.set(xlim=(xmin,xmax),ylim=(ymin,ymax),aspect='equal',title=f"Mission {r['mission']} | {r['error'].split(':')[0]} | DEM color scale capped at 3000m (2500m ceiling)")
  ax.text(.01,.01,f'PRM nodes in view: {node_count}\nSampled local edges: {edge_count}\nDirect distance: {np.hypot(dx,dy)/1000:.1f} km',transform=ax.transAxes,fontsize=8,bbox={'facecolor':'white','alpha':.8})
  fig.colorbar(ax.images[0],ax=ax,label='DEM elevation (m)') if ax.images else None
  name=f"mission_{r['mission']}_endpoint_nopath.png"; fig.savefig(out/name,dpi=160,bbox_inches='tight'); plt.close(fig)
  index.append(f'- `{name}`: endpoint NoPath; physical PRM reachability cache places start/goal in the same component.')
 index.extend(['','## Large Window Loader Note','','The 16x/32x diagnostic was stopped before a mission result. The selected tile set grows until `_merge_cached_tiles` must materialize per-tile edge source arrays, dynamic 2.5 km stitch edge lists, concatenate all edges, then execute `coo_matrix(...).tocsr()`. This is the observed cost wall; no production change was made.'])
 (out/'index.md').write_text('\n'.join(index),encoding='utf-8')
def main():
 p=argparse.ArgumentParser();p.add_argument('--input',default='planning/benchmark_outputs/turkey_random_zones_ceiling_fixed_v5/summary.json');p.add_argument('--output',default='planning/benchmark_outputs/nopath_visual_inspection');run(p.parse_args())
if __name__=='__main__':main()
