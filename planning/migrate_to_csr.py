import os
import sys
import time
import shutil
import sqlite3
import random
import numpy as np
from pathlib import Path
from contextlib import closing
from pyproj import CRS, Transformer

PROD_DB = "C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k.sqlite"

def check_disk_space(db_path, min_gb=25.0):
    """Check if the drive containing db_path has at least min_gb free space."""
    drive = Path(db_path).resolve().anchor
    usage = shutil.disk_usage(drive)
    free_gb = usage.free / (1024.0 ** 3)
    print(f"Drive {drive} Free Space: {free_gb:.2f} GB (Required: {min_gb:.1f} GB)")
    return free_gb >= min_gb

def pack_csr(node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w):
    """Pack NumPy arrays including local CSR and border edges into a single contiguous binary buffer."""
    n_bytes = node_ids.astype(np.int32).tobytes()
    coords_bytes = node_coords.astype(np.float32).tobytes()
    lons_bytes = node_lons.astype(np.float64).tobytes()
    lats_bytes = node_lats.astype(np.float64).tobytes()
    offsets_bytes = csr_offsets.astype(np.int32).tobytes()
    targets_bytes = csr_targets.astype(np.int32).tobytes()
    weights_bytes = csr_weights.astype(np.float32).tobytes()
    
    bu_bytes = border_u.astype(np.int32).tobytes()
    bv_bytes = border_v.astype(np.int32).tobytes()
    bw_bytes = border_w.astype(np.float32).tobytes()
    
    N = len(node_ids)
    E = len(csr_targets)
    B = len(border_u)
    
    header = np.array([N, E, B], dtype=np.int32).tobytes()
    return header + n_bytes + coords_bytes + lons_bytes + lats_bytes + offsets_bytes + targets_bytes + weights_bytes + bu_bytes + bv_bytes + bw_bytes

def unpack_csr(blob):
    """Unpack binary buffer into NumPy array views (zero-copy)."""
    header = np.frombuffer(blob[:12], dtype=np.int32)
    N = header[0]
    E = header[1]
    B = header[2]
    
    offset = 12
    node_ids = np.frombuffer(blob[offset : offset + 4*N], dtype=np.int32)
    offset += 4*N
    
    node_coords = np.frombuffer(blob[offset : offset + 12*N], dtype=np.float32).reshape(N, 3)
    offset += 12*N
    
    node_lons = np.frombuffer(blob[offset : offset + 8*N], dtype=np.float64)
    offset += 8*N
    
    node_lats = np.frombuffer(blob[offset : offset + 8*N], dtype=np.float64)
    offset += 8*N
    
    csr_offsets = np.frombuffer(blob[offset : offset + 4*(N+1)], dtype=np.int32)
    offset += 4*(N+1)
    
    csr_targets = np.frombuffer(blob[offset : offset + 4*E], dtype=np.int32)
    offset += 4*E
    
    csr_weights = np.frombuffer(blob[offset : offset + 4*E], dtype=np.float32)
    offset += 4*E
    
    border_u = np.frombuffer(blob[offset : offset + 4*B], dtype=np.int32)
    offset += 4*B
    
    border_v = np.frombuffer(blob[offset : offset + 4*B], dtype=np.int32)
    offset += 4*B
    
    border_w = np.frombuffer(blob[offset : offset + 4*B], dtype=np.float32)
    
    return node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w

def build_tile_csr(conn, tile_id, transformer):
    """Load nodes and edges of a single tile from production SQLite and construct CSR representation (keeping border edges separately)."""
    # 1. Fetch nodes sorted by node_id (using lon/lat/z)
    nodes = conn.execute(
        "SELECT node_id, lon, lat, z FROM nodes WHERE tile_id = ? ORDER BY node_id",
        (tile_id,)
    ).fetchall()
    
    if not nodes:
        raise ValueError(f"Tile {tile_id} has no nodes in database.")
        
    node_ids = np.array([n[0] for n in nodes], dtype=np.int32)
    node_lons = np.array([n[1] for n in nodes], dtype=np.float64)
    node_lats = np.array([n[2] for n in nodes], dtype=np.float64)
    node_alts = np.array([n[3] for n in nodes], dtype=np.float32)
    N = len(nodes)
    
    # Pre-transform coordinates to global AEQD projection
    xs, ys = transformer.transform(node_lons, node_lats)
    node_coords = np.column_stack((xs, ys, node_alts)).astype(np.float32)
    
    # 2. Fetch edges
    edges = conn.execute(
        """
        SELECT e.u, e.v, e.weight
        FROM edges e
        WHERE e.disabled_static = 0
          AND e.tile_id = ?
        """,
        (tile_id,)
    ).fetchall()
    
    if not edges:
        return (node_ids, node_coords, node_lons, node_lats, 
                np.zeros(N + 1, dtype=np.int32), np.array([], dtype=np.int32), np.array([], dtype=np.float32),
                np.array([], dtype=np.int32), np.array([], dtype=np.int32), np.array([], dtype=np.float32))
        
    edges_u = np.array([e[0] for e in edges], dtype=np.int32)
    edges_v = np.array([e[1] for e in edges], dtype=np.int32)
    edges_w = np.array([e[2] for e in edges], dtype=np.float32)
    
    # Map global node_id to local index [0, N-1]
    u_local = np.searchsorted(node_ids, edges_u)
    v_local = np.searchsorted(node_ids, edges_v)
    
    # Divide into local edges and border edges
    local_mask = (u_local < N) & (v_local < N)
    if not np.all(local_mask):
        local_mask2 = (node_ids[u_local[local_mask]] == edges_u[local_mask]) & (node_ids[v_local[local_mask]] == edges_v[local_mask])
        local_valid_indices = np.where(local_mask)[0][local_mask2]
        
        u_local_valid = u_local[local_valid_indices]
        v_local_valid = v_local[local_valid_indices]
        edges_w_local = edges_w[local_valid_indices]
        
        border_indices = np.setdiff1d(np.arange(len(edges)), local_valid_indices)
        border_u = edges_u[border_indices]
        border_v = edges_v[border_indices]
        border_w = edges_w[border_indices]
    else:
        local_mask2 = (node_ids[u_local] == edges_u) & (node_ids[v_local] == edges_v)
        local_valid_indices = np.where(local_mask2)[0]
        
        u_local_valid = u_local[local_valid_indices]
        v_local_valid = v_local[local_valid_indices]
        edges_w_local = edges_w[local_valid_indices]
        
        border_indices = np.setdiff1d(np.arange(len(edges)), local_valid_indices)
        border_u = edges_u[border_indices]
        border_v = edges_v[border_indices]
        border_w = edges_w[border_indices]
        
    # Build undirected local edges (both directions)
    if len(u_local_valid) > 0:
        csr_u = np.concatenate([u_local_valid, v_local_valid])
        csr_v = np.concatenate([v_local_valid, u_local_valid])
        csr_w = np.concatenate([edges_w_local, edges_w_local])
        
        sort_idx = np.lexsort((csr_v, csr_u))
        sorted_u = csr_u[sort_idx]
        sorted_v = csr_v[sort_idx]
        sorted_w = csr_w[sort_idx]
        
        csr_offsets = np.zeros(N + 1, dtype=np.int32)
        counts = np.bincount(sorted_u, minlength=N)
        csr_offsets[1:] = np.cumsum(counts)
        
        csr_targets = sorted_v.astype(np.int32)
        csr_weights = sorted_w.astype(np.float32)
    else:
        csr_offsets = np.zeros(N + 1, dtype=np.int32)
        csr_targets = np.array([], dtype=np.int32)
        csr_weights = np.array([], dtype=np.float32)
        
    return node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w

def main():
    print("=== Production Database NumPy CSR Binary BLOB Migration (with pre-computed Projection & Border Edges) ===")
    
    if not check_disk_space(PROD_DB, min_gb=25.0):
        print("[ERROR] Insufficient disk space! Migration aborted.")
        sys.exit(1)
        
    if not os.path.exists(PROD_DB):
        print(f"[ERROR] Database file not found: {PROD_DB}")
        sys.exit(1)
        
    with closing(sqlite3.connect(PROD_DB)) as conn:
        bounds = conn.execute("SELECT MIN(west), MIN(south), MAX(east), MAX(north) FROM raster_tiles").fetchone()
    
    west, south, east, north = bounds
    lat_0 = (south + north) / 2.0
    lon_0 = (west + east) / 2.0
    proj4_str = f"+proj=aeqd +lat_0={lat_0} +lon_0={lon_0} +datum=WGS84 +units=m +no_defs"
    transformer = Transformer.from_crs("EPSG:4326", proj4_str, always_xy=True)
    print(f"Global AEQD center: lat={lat_0}, lon={lon_0}")
        
    with closing(sqlite3.connect(PROD_DB)) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("DROP TABLE IF EXISTS tile_graphs")
        conn.execute(
            """
            CREATE TABLE tile_graphs (
                tile_id TEXT PRIMARY KEY,
                tile_graph BLOB NOT NULL
            )
            """
        )
        conn.commit()
        
        tiles = conn.execute(
            "SELECT tile_id FROM raster_tiles WHERE status = 'built' AND node_count > 0 ORDER BY tile_id"
        ).fetchall()
        tile_ids = [t[0] for t in tiles]
        
    total_tiles = len(tile_ids)
    print(f"Total tiles to migrate: {total_tiles}")
    
    migrated_count = 0
    skipped_count = 0
    
    for idx, tile_id in enumerate(tile_ids):
        print(f"[{idx+1}/{total_tiles}] Processing Tile: {tile_id}...")
        
        # Check if already migrated (Checkpoint/Resume support)
        with closing(sqlite3.connect(PROD_DB)) as conn:
            exists = conn.execute("SELECT 1 FROM tile_graphs WHERE tile_id = ?", (tile_id,)).fetchone()
            if exists:
                print(f"  [SKIP] Already migrated.")
                skipped_count += 1
                continue
                
        t0 = time.perf_counter()
        conn = sqlite3.connect(PROD_DB)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        try:
            with conn: # transaction block (auto-rollback on exception)
                # Build CSR
                node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w = build_tile_csr(conn, tile_id, transformer)
                
                # Pack to BLOB
                blob = pack_csr(node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w)
                
                # Insert
                conn.execute("INSERT INTO tile_graphs (tile_id, tile_graph) VALUES (?, ?)", (tile_id, blob))
                
                # Verification Read-back
                db_blob = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_id,)).fetchone()[0]
                up_node_ids, up_node_coords, up_node_lons, up_node_lats, up_csr_offsets, up_csr_targets, up_csr_weights, up_border_u, up_border_v, up_border_w = unpack_csr(db_blob)
                
                # Enforce asserts
                np.testing.assert_array_equal(node_ids, up_node_ids)
                np.testing.assert_array_equal(node_coords, up_node_coords)
                np.testing.assert_array_equal(node_lons, up_node_lons)
                np.testing.assert_array_equal(node_lats, up_node_lats)
                np.testing.assert_array_equal(csr_offsets, up_csr_offsets)
                np.testing.assert_array_equal(csr_targets, up_csr_targets)
                np.testing.assert_array_equal(csr_weights, up_csr_weights)
                np.testing.assert_array_equal(border_u, up_border_u)
                np.testing.assert_array_equal(border_v, up_border_v)
                np.testing.assert_array_equal(border_w, up_border_w)
                
            migrated_count += 1
            t_el = time.perf_counter() - t0
            print(f"  [OK] Successfully migrated & verified in {t_el:.2f} s. Size: {len(blob)/1024.0:.1f} KB. Border Edges: {len(border_u)}")
            
        except Exception as e:
            print(f"  [FATAL ERROR] Migration failed for tile {tile_id}! Transaction rolled back.")
            print(f"  Error details: {e}")
            conn.close()
            sys.exit(1)
        finally:
            conn.close()
            
    print(f"\nMigration Pass Complete. Migrated: {migrated_count}, Skipped: {skipped_count}.")
    
    # 5. Post-Migration Spot-Checking on 10 Random Tiles
    print("\n--- Step 5: Post-Migration Spot-Checking ---")
    spot_check_count = min(10, len(tile_ids))
    spot_check_tiles = random.sample(tile_ids, spot_check_count)
    print(f"Selecting {spot_check_count} random tiles for spot check: {spot_check_tiles}")
    
    with closing(sqlite3.connect(PROD_DB)) as conn:
        for tid in spot_check_tiles:
            print(f"Spot checking Tile: {tid}...")
            node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w = build_tile_csr(conn, tid, transformer)
            
            blob = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tid,)).fetchone()[0]
            up_node_ids, up_node_coords, up_node_lons, up_node_lats, up_csr_offsets, up_csr_targets, up_csr_weights, up_border_u, up_border_v, up_border_w = unpack_csr(blob)
            
            np.testing.assert_array_equal(node_ids, up_node_ids)
            np.testing.assert_array_equal(node_coords, up_node_coords)
            np.testing.assert_array_equal(node_lons, up_node_lons)
            np.testing.assert_array_equal(node_lats, up_node_lats)
            np.testing.assert_array_equal(csr_offsets, up_csr_offsets)
            np.testing.assert_array_equal(csr_targets, up_csr_targets)
            np.testing.assert_array_equal(csr_weights, up_csr_weights)
            np.testing.assert_array_equal(border_u, up_border_u)
            np.testing.assert_array_equal(border_v, up_border_v)
            np.testing.assert_array_equal(border_w, up_border_w)
            print(f"  [PASS] Tile {tid} matches original exactly.")
            
    print("\n[SUCCESS] ALL SPOT CHECKS PASSED SUCCESSFULLY!")

if __name__ == "__main__":
    main()
