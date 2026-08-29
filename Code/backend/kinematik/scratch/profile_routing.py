import os
import sys
import time
import sqlite3
import numpy as np
from pathlib import Path
from contextlib import closing
from pyproj import Transformer

sys.path.append(str(Path("planning").resolve()))
from global_terrain import GlobalTerrainMosaic
from pipeline_config import CONFIG
from global_corridor_loader import _load_built_tiles, _nearest_tile, _load_tile_adjacency, _tile_astar, _expand_tiles
import fast_create_path
from global_array_graph import ArrayGraph

PROD_DB = "C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k.sqlite"

def unpack_csr_timed(blob):
    t_start = time.perf_counter()
    header = np.frombuffer(blob[:8], dtype=np.int32)
    N = header[0]
    E = header[1]
    
    offset = 8
    node_ids = np.frombuffer(blob[offset : offset + 4*N], dtype=np.int32)
    offset += 4*N
    
    node_lons = np.frombuffer(blob[offset : offset + 8*N], dtype=np.float64)
    offset += 8*N
    
    node_lats = np.frombuffer(blob[offset : offset + 8*N], dtype=np.float64)
    offset += 8*N
    
    node_alts = np.frombuffer(blob[offset : offset + 4*N], dtype=np.float32)
    offset += 4*N
    
    csr_offsets = np.frombuffer(blob[offset : offset + 4*(N+1)], dtype=np.int32)
    offset += 4*(N+1)
    
    csr_targets = np.frombuffer(blob[offset : offset + 4*E], dtype=np.int32)
    offset += 4*E
    
    csr_weights = np.frombuffer(blob[offset : offset + 4*E], dtype=np.float32)
    t_el = time.perf_counter() - t_start
    return (node_ids, node_lons, node_lats, node_alts, csr_offsets, csr_targets, csr_weights), t_el

def profile():
    print("=== Detailed Profiling of 9-Tile Global Routing ===")
    
    # 1. Initialize Terrain
    t_terrain_start = time.perf_counter()
    terrain = GlobalTerrainMosaic(PROD_DB, clearance_margin=25.0)
    t_terrain = time.perf_counter() - t_terrain_start
    print(f"Terrain Mosaic Initialized in: {t_terrain*1000.0:.2f} ms")
    
    # Setup coordinates (exactly matching First Plan in test_api_client)
    start_lon, start_lat, start_alt = 32.59, 39.09, 1800.0
    goal_lon, goal_lat, goal_alt = 32.55, 39.11, 1800.0
    
    to_metric = Transformer.from_crs("EPSG:4326", terrain.dst_crs, always_xy=True)
    start_x, start_y = to_metric.transform(start_lon, start_lat)
    goal_x, goal_y = to_metric.transform(goal_lon, goal_lat)
    start_coord = [start_x, start_y, start_alt]
    goal_coord = [goal_x, goal_y, goal_alt]
    
    # Get corridor tile path
    tiles = _load_built_tiles(PROD_DB)
    start_tile = _nearest_tile(tiles, start_lon, start_lat)
    goal_tile = _nearest_tile(tiles, goal_lon, goal_lat)
    adjacency, centers = _load_tile_adjacency(PROD_DB)
    tile_path = _tile_astar(start_tile["tile_id"], goal_tile["tile_id"], adjacency, centers)
    selected_tile_ids = sorted(list(_expand_tiles(tile_path, radius=1, adjacency=adjacency)))
    print(f"Selected Tiles: {selected_tile_ids}")
    
    # 2. Timing the 9-Tile loading steps individually
    t_db_total = 0.0
    t_unpack_total = 0.0
    t_proj_total = 0.0
    t_recon_total = 0.0
    
    transformer = Transformer.from_crs("EPSG:4326", terrain.dst_crs, always_xy=True)
    loaded_tiles = {}
    
    print("\nProcessing each tile from SQLite...")
    with closing(sqlite3.connect(PROD_DB)) as conn:
        for tid in selected_tile_ids:
            # Measure BLOB DB read
            t_db_start = time.perf_counter()
            row = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tid,)).fetchone()
            blob = row[0]
            t_db_total += (time.perf_counter() - t_db_start)
            
            # Measure np.frombuffer unpack
            unpacked, t_unpack = unpack_csr_timed(blob)
            t_unpack_total += t_unpack
            node_ids, node_lons, node_lats, node_alts, csr_offsets, csr_targets, csr_weights = unpacked
            
            # Measure projection transformation
            t_proj_start = time.perf_counter()
            xs, ys = transformer.transform(node_lons, node_lats)
            tile_nodes = np.column_stack((xs, ys, node_alts)).tolist()
            t_proj_total += (time.perf_counter() - t_proj_start)
            
            # Measure edge reconstruction
            t_recon_start = time.perf_counter()
            edge_rows = []
            for u_local in range(len(node_ids)):
                u_global = int(node_ids[u_local])
                start_idx = csr_offsets[u_local]
                end_idx = csr_offsets[u_local + 1]
                for idx in range(start_idx, end_idx):
                    v_local = csr_targets[idx]
                    if u_local < v_local:
                        v_global = int(node_ids[v_local])
                        weight = float(csr_weights[idx])
                        edge_rows.append((u_global, v_global, weight, "local"))
            t_recon_total += (time.perf_counter() - t_recon_start)
            
            loaded_tiles[tid] = {
                "node_ids": node_ids.tolist(),
                "nodes": tile_nodes,
                "lats": node_lats.tolist(),
                "lons": node_lons.tolist(),
                "edges": edge_rows
            }
            
    print(f"1. BLOB DB read time (9 tiles): {t_db_total*1000.0:.2f} ms")
    print(f"2. np.frombuffer decode/view time (9 tiles): {t_unpack_total*1000.0:.2f} ms")
    print(f"3. Projection mapping time (9 tiles): {t_proj_total*1000.0:.2f} ms")
    print(f"4. Corridor edge reconstruction/assembly time (9 tiles): {t_recon_total*1000.0:.2f} ms")
    
    # 3. Graph assembly time (corridor graph construction)
    t_assembly_start = time.perf_counter()
    import global_corridor_loader
    # Setup cache manually to avoid loading again
    global_corridor_loader.LOADED_TILES_CACHE = loaded_tiles
    loaded_graph = global_corridor_loader.load_corridor_graph(PROD_DB, terrain, start_coord, goal_coord, CONFIG)
    t_assembly = time.perf_counter() - t_assembly_start
    print(f"5. Total corridor graph assembly time: {t_assembly*1000.0:.2f} ms")
    
    # 4. A* search profiling
    print("\nRunning Path Planner...")
    t_plan_start = time.perf_counter()
    from dataclasses import replace
    fast_create_path.CONFIG = replace(
        fast_create_path.CONFIG,
        global_planning_enabled=True,
        global_corridor_loading_enabled=True,
        global_roadmap_store=PROD_DB
    )
    path_result = fast_create_path.get_path_in_milliseconds(
        start_coord,
        goal_coord,
        terrain,
        terrain.is_colliding
    )
    t_plan_total = time.perf_counter() - t_plan_start
    
    # Extract A* stats
    # We find A* stats from last active ArrayGraph execution
    # To do this, let's run A* directly on loaded graph to isolate it and get precise stats
    print("\nRunning isolated A* Search for profiling...")
    import networkx as nx
    g_prm = loaded_graph["graph"]
    # Identify virtual start/goal connections
    # We query fast_create_path's last runtime virtual connections
    # To get exact same search:
    array_graph = ArrayGraph(g_prm, coords=loaded_graph["nodes"], config=CONFIG)
    
    # Run the exact same search manually to measure steps
    # Find start/goal nodes (using K-d Tree nearest candidate nodes from loaded_graph)
    spatial_index = loaded_graph["spatial_index"]
    start_candidates = spatial_index.query(start_coord, k=48)
    goal_candidates = spatial_index.query(goal_coord, k=48)
    
    start_edges = []
    for d, idx in zip(start_candidates[0], start_candidates[1]):
        start_edges.append((idx, d))
        
    goal_edges = []
    for d, idx in zip(goal_candidates[0], goal_candidates[1]):
        goal_edges.append((idx, d))
        
    t_astar_start = time.perf_counter()
    path, cost = array_graph.astar(
        start_edges=start_edges,
        goal_edges=goal_edges,
        goal_coord=goal_coord
    )
    t_astar = time.perf_counter() - t_astar_start
    stats = array_graph.get_last_stats()
    
    print(f"6. A* visited/expanded node count: {stats['expanded_nodes']}")
    print(f"7. A* heap pushes/pops count: pushes={stats['heap_pushes']}, pops={stats['heap_pops']}")
    print(f"8. A* search time: {t_astar*1000.0:.2f} ms")
    
    # 5. Collision validation and smoothing
    # Total post-processing is t_plan_total - t_astar
    # Let's check collision validation times in path_result or measure it
    print(f"9. Total path planning time: {t_plan_total*1000.0:.2f} ms")
    # Post-process time includes line-of-sight checks, climb rate validations, and smoothing
    t_postprocess = t_plan_total - t_astar - t_assembly
    print(f"10. Collision validation + Smoothing/Postprocess time: {t_postprocess*1000.0:.2f} ms")

if __name__ == "__main__":
    profile()
