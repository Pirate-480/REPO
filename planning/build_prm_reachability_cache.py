from __future__ import annotations

import argparse, json, sqlite3
from pathlib import Path
import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import KDTree

from global_corridor_loader import unpack_csr


class DSU:
    def __init__(self, n): self.p = np.arange(n, dtype=np.int32)
    def find(self, x):
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]; x = self.p[x]
        return x
    def union(self, a, b):
        a, b = self.find(a), self.find(b)
        if a != b: self.p[b] = a


def run(args):
    store = Path(args.store); cache = Path(args.cache)
    signature = {"size": store.stat().st_size, "mtime_ns": store.stat().st_mtime_ns}
    if cache.exists():
        meta = json.loads(Path(str(cache) + ".json").read_text())
        if meta.get("signature") == signature:
            print(json.dumps({"cache": "reused", **meta}, indent=2)); return
    conn = sqlite3.connect(store)
    rows = conn.execute("SELECT tile_id, tile_graph FROM tile_graphs ORDER BY tile_id").fetchall()
    bounds = {row[0]: row[1:] for row in conn.execute("SELECT tile_id, west, south, east, north FROM raster_tiles")}
    adjacency = conn.execute("SELECT tile_a, tile_b FROM tile_adjacency").fetchall()
    node_ids, labels, border_pairs, component_offset = [], [], [], 0
    tile_data = {}
    for index, (tile_id, blob) in enumerate(rows):
        ids, _coords, _lons, _lats, offsets, targets, _weights, bu, bv, _bw = unpack_csr(blob)
        graph = csr_matrix((np.ones(len(targets), dtype=np.uint8), targets, offsets), shape=(len(ids), len(ids)))
        count, local_labels = connected_components(graph, directed=False, return_labels=True)
        global_labels = local_labels.astype(np.int32) + component_offset
        labels.append(global_labels)
        node_ids.append(np.array(ids, copy=True))
        border_pairs.extend(zip(np.asarray(bu, dtype=np.int32), np.asarray(bv, dtype=np.int32)))
        tile_data[tile_id] = (_coords, _lons, _lats, global_labels)
        component_offset += count
        print(f"[REACHABILITY] {index + 1}/{len(rows)} {tile_id}: nodes={len(ids)} components={count}", flush=True)
    ids = np.concatenate(node_ids); component = np.concatenate(labels)
    order = np.argsort(ids); sorted_ids = ids[order]; sorted_component = component[order]
    dsu = DSU(component_offset)
    for a, b in border_pairs:
        ia, ib = np.searchsorted(sorted_ids, (a, b))
        if ia < len(sorted_ids) and ib < len(sorted_ids) and sorted_ids[ia] == a and sorted_ids[ib] == b:
            dsu.union(int(sorted_component[ia]), int(sorted_component[ib]))
    # Compact store has no persisted border edges. Reproduce its physical
    # stitch rule only for declared neighboring tile pairs, at component level.
    margin = 0.03
    for tile_a, tile_b in adjacency:
        if tile_a not in tile_data or tile_b not in tile_data:
            continue
        ca, lona, lata, la = tile_data[tile_a]; cb, lonb, latb, lb = tile_data[tile_b]
        wa, sa, ea, na = bounds[tile_a]; wb, sb, eb, nb = bounds[tile_b]
        ia = np.where((lona < wa + margin) | (lona > ea - margin) | (lata < sa + margin) | (lata > na - margin))[0]
        ib = np.where((lonb < wb + margin) | (lonb > eb - margin) | (latb < sb + margin) | (latb > nb - margin))[0]
        if len(ia) == 0 or len(ib) == 0:
            continue
        for local_a, hits in enumerate(KDTree(ca[ia]).query_ball_tree(KDTree(cb[ib]), r=2500.0)):
            for local_b in hits:
                dsu.union(int(la[ia[local_a]]), int(lb[ib[local_b]]))
    roots = np.asarray([dsu.find(i) for i in range(component_offset)], dtype=np.int32)
    final_component = roots[component]
    np.savez_compressed(cache, node_ids=ids, component_ids=final_component)
    meta = {"signature": signature, "tiles": len(rows), "nodes": int(len(ids)), "tile_components": int(component_offset), "physical_components": int(len(np.unique(final_component))), "cache": str(cache)}
    Path(str(cache) + ".json").write_text(json.dumps(meta, indent=2))
    print(json.dumps(meta, indent=2))


def main():
    p = argparse.ArgumentParser(); p.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite"); p.add_argument("--cache", default="planning/benchmark_outputs/prm_reachability_components.npz"); run(p.parse_args())
if __name__ == "__main__": main()
