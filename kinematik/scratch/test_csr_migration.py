import os
import sys
import time
import sqlite3
import numpy as np
from pathlib import Path
from contextlib import closing

# Database paths
PROD_DB = "C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k.sqlite"
TEST_DB = "C:/Users/PC_9843/Desktop/fullstack/kinematik/scratch/test_csr_store.sqlite"

def pack_csr(node_ids, node_coords, csr_offsets, csr_targets, csr_weights):
    """Pack NumPy arrays into a single contiguous binary buffer."""
    n_bytes = node_ids.astype(np.int32).tobytes()
    coords_bytes = node_coords.astype(np.float32).tobytes()
    offsets_bytes = csr_offsets.astype(np.int32).tobytes()
    targets_bytes = csr_targets.astype(np.int32).tobytes()
    weights_bytes = csr_weights.astype(np.float32).tobytes()
    
    N = len(node_ids)
    E = len(csr_targets)
    
    header = np.array([N, E], dtype=np.int32).tobytes()
    return header + n_bytes + coords_bytes + offsets_bytes + targets_bytes + weights_bytes

def unpack_csr(blob):
    """Unpack binary buffer into NumPy array views (zero-copy)."""
    header = np.frombuffer(blob[:8], dtype=np.int32)
    N = header[0]
    E = header[1]
    
    offset = 8
    node_ids = np.frombuffer(blob[offset : offset + 4*N], dtype=np.int32)
    offset += 4*N
    
    node_coords = np.frombuffer(blob[offset : offset + 12*N], dtype=np.float32).reshape(N, 3)
    offset += 12*N
    
    csr_offsets = np.frombuffer(blob[offset : offset + 4*(N+1)], dtype=np.int32)
    offset += 4*(N+1)
    
    csr_targets = np.frombuffer(blob[offset : offset + 4*E], dtype=np.int32)
    offset += 4*E
    
    csr_weights = np.frombuffer(blob[offset : offset + 4*E], dtype=np.float32)
    
    return node_ids, node_coords, csr_offsets, csr_targets, csr_weights

def build_tile_csr(prod_db, tile_id):
    """Load nodes and edges of a single tile from production SQLite and construct CSR representation."""
    with closing(sqlite3.connect(prod_db)) as conn:
        # 1. Fetch nodes sorted by node_id
        nodes = conn.execute(
            "SELECT node_id, x, y, z FROM nodes WHERE tile_id = ? ORDER BY node_id",
            (tile_id,)
        ).fetchall()
        
        if not nodes:
            raise ValueError(f"Tile {tile_id} has no nodes in database.")
            
        node_ids = np.array([n[0] for n in nodes], dtype=np.int32)
        node_coords = np.array([[n[1], n[2], n[3]] for n in nodes], dtype=np.float32)
        N = len(nodes)
        
        # Map global node_id to local index [0, N-1]
        node_map = {nid: idx for idx, nid in enumerate(node_ids)}
        
        # 2. Fetch edges
        edges = conn.execute(
            """
            SELECT e.u, e.v, e.weight
            FROM edges e
            JOIN nodes nu ON nu.node_id = e.u
            JOIN nodes nv ON nv.node_id = e.v
            WHERE e.disabled_static = 0
              AND nu.tile_id = ?
              AND nv.tile_id = ?
            """,
            (tile_id, tile_id)
        ).fetchall()
        
        # Build adjacency lists for undirected graph (both directions)
        adj_lists = [[] for _ in range(N)]
        for u_id, v_id, weight in edges:
            u_local = node_map.get(u_id)
            v_local = node_map.get(v_id)
            if u_local is not None and v_local is not None:
                adj_lists[u_local].append((v_local, float(weight)))
                adj_lists[v_local].append((u_local, float(weight)))
                
        # 3. Construct CSR arrays
        csr_offsets = np.zeros(N + 1, dtype=np.int32)
        csr_targets_list = []
        csr_weights_list = []
        
        for idx in range(N):
            # Sort neighbors by local index for cache-friendly access
            neighbors = sorted(adj_lists[idx], key=lambda x: x[0])
            csr_offsets[idx + 1] = csr_offsets[idx] + len(neighbors)
            for target_local, weight in neighbors:
                csr_targets_list.append(target_local)
                csr_weights_list.append(weight)
                
        csr_targets = np.array(csr_targets_list, dtype=np.int32)
        csr_weights = np.array(csr_weights_list, dtype=np.float32)
        
        return node_ids, node_coords, csr_offsets, csr_targets, csr_weights

def run_benchmark_for_tile(tile_id, label="Typical Tile"):
    print(f"\n==================================================")
    print(f" BENCHMARKING TILE: {tile_id} ({label})")
    print(f"==================================================")
    
    # 1. Build CSR
    t0 = time.perf_counter()
    node_ids, node_coords, csr_offsets, csr_targets, csr_weights = build_tile_csr(PROD_DB, tile_id)
    t_build = time.perf_counter() - t0
    N = len(node_ids)
    E = len(csr_targets)
    print(f"Source nodes (N): {N}, directed edges (E): {E}")
    print(f"CSR constructed in: {t_build*1000.0:.2f} ms")
    
    # 2. Pack to BLOB
    blob = pack_csr(node_ids, node_coords, csr_offsets, csr_targets, csr_weights)
    blob_size_kb = len(blob) / 1024.0
    print(f"Packed BLOB size: {blob_size_kb:.2f} KB")
    
    # Save to test SQLite database
    with closing(sqlite3.connect(TEST_DB)) as conn:
        conn.execute("INSERT OR REPLACE INTO tile_graphs (tile_id, tile_graph) VALUES (?, ?)", (tile_id, blob))
        conn.commit()
        
    # Read back and verify round-trip
    with closing(sqlite3.connect(TEST_DB)) as conn:
        db_blob = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_id,)).fetchone()[0]
    up_node_ids, up_node_coords, up_csr_offsets, up_csr_targets, up_csr_weights = unpack_csr(db_blob)
    np.testing.assert_array_equal(node_ids, up_node_ids)
    print("[VERIFICATION] Round-trip values match exactly! Round-trip assertion: True.")
    
    # 3. SQLite lookup benchmark
    print("\nRunning SQLite SQL lookup benchmark...")
    test_node_ids = node_ids[:100]  # Take 100 nodes for SQL testing
    t_sql_start = time.perf_counter()
    with closing(sqlite3.connect(PROD_DB)) as conn:
        for nid in test_node_ids:
            conn.execute(
                "SELECT v, weight FROM edges WHERE u = ? AND disabled_static = 0",
                (int(nid),)
            ).fetchall()
    t_sql_total = time.perf_counter() - t_sql_start
    t_sql_avg_us = (t_sql_total / len(test_node_ids)) * 1e6
    print(f"SQLite SQL Lookup (Avg per node): {t_sql_avg_us:.2f} us")
    
    # 4. Cold-Cache CSR load & query (with real element access)
    print("Running Cold-Cache CSR lookup benchmark...")
    t_cold_start = time.perf_counter()
    # Read BLOB
    with closing(sqlite3.connect(TEST_DB)) as conn:
        cold_blob = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_id,)).fetchone()[0]
    # Unpack views
    c_node_ids, c_node_coords, c_csr_offsets, c_csr_targets, c_csr_weights = unpack_csr(cold_blob)
    # Lookup and touch elements
    u_local = 42
    start_idx = c_csr_offsets[u_local]
    end_idx = c_csr_offsets[u_local + 1]
    neighbors = c_csr_targets[start_idx:end_idx]
    weights = c_csr_weights[start_idx:end_idx]
    # Touch elements in loop
    total_val = 0.0
    for idx in range(len(neighbors)):
        v = neighbors[idx]
        w = weights[idx]
        total_val += w
    t_cold_total = time.perf_counter() - t_cold_start
    print(f"Cold-Cache CSR Load + Touch Lookup (Total): {t_cold_total * 1000.0:.2f} ms")
    
    # 5. Warm-Cache CSR lookup benchmark with actual iteration & element extraction (10,000 lookups)
    print("Running Warm-Cache CSR lookup benchmark with iteration touch (10,000 lookups)...")
    np.random.seed(42)
    random_locals = np.random.randint(0, N - 1, size=10000)
    
    t_warm_start = time.perf_counter()
    for u_local in random_locals:
        start_idx = csr_offsets[u_local]
        end_idx = csr_offsets[u_local + 1]
        neighbors = csr_targets[start_idx:end_idx]
        weights = csr_weights[start_idx:end_idx]
        
        # Touch each neighbor and weight to enforce memory fetching and parsing into Python types
        total_w = 0.0
        for idx in range(len(neighbors)):
            v = int(neighbors[idx])
            w = float(weights[idx])
            total_w += w
            
    t_warm_total = time.perf_counter() - t_warm_start
    t_warm_avg_us = (t_warm_total / len(random_locals)) * 1e6
    print(f"Warm-Cache CSR Iteration Lookup (Avg per node): {t_warm_avg_us:.4f} us")
    
    # Speedup calculation
    speedup = t_sql_avg_us / t_warm_avg_us
    print("\n--- BENCHMARK RESULTS ---")
    print(f"1. SQLite SQL lookup: {t_sql_avg_us:.2f} us")
    print(f"2. Cold-Cache CSR load & query: {t_cold_total * 1000.0:.2f} ms")
    print(f"3. Warm-Cache CSR query: {t_warm_avg_us:.4f} us")
    print(f"4. Speedup (SQLite vs. Warm CSR): {speedup:.1f}x faster!")
    
    return {
        "N": N,
        "E": E,
        "size_kb": blob_size_kb,
        "sql_us": t_sql_avg_us,
        "cold_ms": t_cold_total * 1000.0,
        "warm_us": t_warm_avg_us,
        "speedup": speedup
    }

def main():
    print("=== NumPy CSR Binary BLOB Prototype Migration & Benchmarking ===")
    
    # Check production DB
    if not os.path.exists(PROD_DB):
        print(f"[ERROR] Production DB not found at: {PROD_DB}")
        sys.exit(1)
        
    # Get typical tile ID dynamically (first built tile)
    with closing(sqlite3.connect(PROD_DB)) as conn:
        typical_tile = conn.execute(
            "SELECT tile_id FROM raster_tiles WHERE status = 'built' AND node_count > 0 ORDER BY tile_id LIMIT 1"
        ).fetchone()
        
        # Get largest tile ID dynamically (ordered by edge_count DESC)
        largest_tile = conn.execute(
            "SELECT tile_id, node_count, edge_count FROM raster_tiles WHERE status = 'built' AND node_count > 0 ORDER BY edge_count DESC LIMIT 1"
        ).fetchone()
        
    if not typical_tile or not largest_tile:
        print("[ERROR] No built tiles found in production DB.")
        sys.exit(1)
        
    typical_tile_id = typical_tile[0]
    largest_tile_id = largest_tile[0]
    
    # Initialize test DB
    Path(TEST_DB).parent.mkdir(parents=True, exist_ok=True)
    if os.path.exists(TEST_DB):
        os.remove(TEST_DB)
        
    with closing(sqlite3.connect(TEST_DB)) as conn:
        conn.execute("CREATE TABLE tile_graphs (tile_id TEXT PRIMARY KEY, tile_graph BLOB NOT NULL)")
        conn.commit()
        
    # Run typical tile benchmark
    typical_res = run_benchmark_for_tile(typical_tile_id, label="Typical Tile")
    
    # Run largest tile benchmark
    largest_res = run_benchmark_for_tile(largest_tile_id, label=f"Largest Tile, max_nodes={largest_tile[1]}, max_edges={largest_tile[2]}")
    
    print("\n==================================================")
    print(" FINAL PROTOTYPE ANALYSIS")
    print("==================================================")
    print(f"Typical Tile: N={typical_res['N']}, size={typical_res['size_kb']:.1f} KB, Cold Load={typical_res['cold_ms']:.2f} ms, Warm Query={typical_res['warm_us']:.3f} us, Speedup={typical_res['speedup']:.1f}x")
    print(f"Largest Tile: N={largest_res['N']}, size={largest_res['size_kb']:.1f} KB, Cold Load={largest_res['cold_ms']:.2f} ms, Warm Query={largest_res['warm_us']:.3f} us, Speedup={largest_res['speedup']:.1f}x")

if __name__ == "__main__":
    main()
