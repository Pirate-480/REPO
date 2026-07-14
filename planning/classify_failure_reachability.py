from __future__ import annotations
import argparse, json, sqlite3
from pathlib import Path
import numpy as np
from global_corridor_loader import unpack_csr
from global_terrain import GlobalTerrainMosaic

def run(args):
    src=json.loads(Path(args.input).read_text()); cache=np.load(args.cache)
    ids, comps=cache['node_ids'],cache['component_ids']; order=np.argsort(ids); ids, comps=ids[order], comps[order]
    terrain=GlobalTerrainMosaic(src['configuration']['store']); terrain.altitude_ceiling=2400.0
    failed=[r for r in src['rows'] if r['status']!='ok']; points=[]
    for r in failed:
        for label, lonlat in (('start',r['start_lonlat']),('goal',r['goal_lonlat'])):
            x,y=terrain.transformer.transform(*lonlat); points.append((r['mission'],label,np.array([x,y],dtype=float)))
    nearest={}
    conn=sqlite3.connect(src['configuration']['store'])
    for _tid,blob in conn.execute('SELECT tile_id,tile_graph FROM tile_graphs'):
        node_ids,coords,*_=unpack_csr(blob)
        xy=coords[:,:2].astype(float)
        for mission,label,p in points:
            d=np.sum((xy-p)**2,axis=1); i=int(np.argmin(d)); value=(float(d[i]**.5),int(node_ids[i]))
            if (mission,label) not in nearest or value[0]<nearest[mission,label][0]: nearest[mission,label]=value
    rows=[]
    for r in failed:
        sd,sid=nearest[r['mission'],'start']; gd,gid=nearest[r['mission'],'goal']
        sc=int(comps[np.searchsorted(ids,sid)]); gc=int(comps[np.searchsorted(ids,gid)])
        rows.append({'mission':r['mission'],'original_error':r['error'],'start_nearest_node_id':sid,'start_nearest_m':sd,'goal_nearest_node_id':gid,'goal_nearest_m':gd,'start_component':sc,'goal_component':gc,'classification':'same_component_window_or_attachment_limit' if sc==gc else 'different_component_prm_gap'})
    result={'rows':rows,'summary':{'same_component':sum(x['start_component']==x['goal_component'] for x in rows),'different_component':sum(x['start_component']!=x['goal_component'] for x in rows)}}
    Path(args.output).write_text(json.dumps(result,indent=2)); print(json.dumps(result,indent=2))
def main():
 p=argparse.ArgumentParser(); p.add_argument('--input',default='planning/benchmark_outputs/turkey_random_zones_ceiling_fixed_v5/summary.json'); p.add_argument('--cache',default='planning/benchmark_outputs/prm_reachability_components.npz'); p.add_argument('--output',default='planning/benchmark_outputs/prm_failure_reachability.json'); run(p.parse_args())
if __name__=='__main__': main()
