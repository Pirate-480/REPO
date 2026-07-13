from __future__ import annotations

import math
import random
import time
import unittest
import numpy as np
import networkx as nx

import pipeline_config
from global_array_graph import ArrayGraph
import fast_create_path
from global_corridor_loader import CSRCorridorGraph

class TestArrayCompletenessParity(unittest.TestCase):
    def setUp(self):
        self.config = pipeline_config.CONFIG
        fast_create_path.CONFIG = self.config
        
    def test_random_graph_differential(self):
        """Randomized differential testing between ArrayGraph and NetworkX A*."""
        rng = random.Random(42)
        num_nodes = 200
        edge_probability = 0.05
        
        # Build standard NetworkX graph
        g = nx.Graph()
        for i in range(num_nodes):
            g.add_node(i)
            
        coords = {}
        for i in range(num_nodes):
            coords[i] = [rng.uniform(0, 1000), rng.uniform(0, 1000), rng.uniform(100, 500)]
            
        for u in range(num_nodes):
            for v in range(u + 1, num_nodes):
                if rng.random() < edge_probability:
                    # Add weight based on distance
                    p1 = coords[u]
                    p2 = coords[v]
                    dist = math.hypot(p2[0]-p1[0], p2[1]-p1[1])
                    g.add_edge(u, v, weight=dist)
                    
        # Construct ArrayGraph
        arr_graph = ArrayGraph(g, coords=coords, config=self.config)
        
        # Test 1000 random pairs
        for _ in range(1000):
            start = rng.randint(0, num_nodes - 1)
            goal = rng.randint(0, num_nodes - 1)
            if start == goal:
                continue
                
            start_edges = [(start, 0.0)]
            goal_edges = [(goal, 0.0)]
            
            # 1. Array A*
            arr_path, arr_cost = arr_graph.astar(start_edges, goal_edges, coords[goal])
            
            # 2. NetworkX A*
            try:
                nx_path = nx.astar_path(
                    g, start, goal,
                    heuristic=lambda u, v: arr_graph._energy_lower_bound(coords[u], coords[v]),
                    weight="weight"
                )
                # calculate path cost
                nx_cost = 0.0
                for idx in range(len(nx_path) - 1):
                    nx_cost += g[nx_path[idx]][nx_path[idx+1]]["weight"]
            except nx.NetworkXNoPath:
                nx_path = None
                nx_cost = math.inf
                
            # Parity checks
            if nx_path is None:
                self.assertIsNone(arr_path, f"Array found path but NetworkX did not: start={start}, goal={goal}")
                self.assertEqual(arr_cost, math.inf)
            else:
                self.assertIsNotNone(arr_path, f"NetworkX found path but Array did not: start={start}, goal={goal}")
                self.assertAlmostEqual(arr_cost, nx_cost, places=4, msg=f"Cost mismatch: Array={arr_cost}, NX={nx_cost}")

    def test_bridge_nodes_routing(self):
        """Test routing when endpoints connect only via string-based bridge nodes."""
        g = nx.Graph()
        # Simple path: start_bridge -> 0 -> 1 -> goal_bridge
        g.add_node(0)
        g.add_node(1)
        g.add_edge(0, 1, weight=10.0)
        
        coords = {
            0: [0.0, 0.0, 100.0],
            1: [10.0, 0.0, 100.0]
        }
        
        arr_graph = ArrayGraph(g, coords=coords, config=self.config)
        
        # Inject virtual nodes and edges simulating bridges
        arr_graph.virtual_coords = {
            "start_bridge": [-5.0, 0.0, 100.0],
            "goal_bridge": [15.0, 0.0, 100.0]
        }
        arr_graph.virtual_adj = {
            "start_bridge": [(0, 5.0)],
            0: [("start_bridge", 5.0)],
            "goal_bridge": [(1, 5.0)],
            1: [("goal_bridge", 5.0)]
        }
        
        # Start and goal connect to virtual bridges
        start_edges = [("start_bridge", 0.0)]
        goal_edges = [("goal_bridge", 0.0)]
        
        # Test routing
        path, cost = arr_graph.astar(start_edges, goal_edges, arr_graph.virtual_coords["goal_bridge"])
        self.assertIsNotNone(path, "Array A* failed to route through bridge nodes!")
        self.assertEqual(path, ["start_bridge", 0, 1, "goal_bridge"])
        self.assertAlmostEqual(cost, 20.0)

    def test_no_fallback_on_definitive_no_path(self):
        """Test that definitive ArrayGraph NO_PATH does not call NetworkX fallback."""
        # Mock global graph with 2 components
        g = nx.Graph()
        g.add_node(0)
        g.add_node(1)
        # 0 and 1 are disconnected
        coords = {
            0: [0.0, 0.0, 100.0],
            1: [100.0, 100.0, 100.0]
        }
        
        # Spy on NetworkX astar_path
        original_nx_astar = nx.astar_path
        calls = []
        def spy_astar(*args, **kwargs):
            calls.append(args)
            return original_nx_astar(*args, **kwargs)
            
        nx.astar_path = spy_astar
        
        # Rebuild mock global states in fast_create_path
        from scipy.spatial import KDTree
        spatial_index = KDTree(np.asarray([coords[0], coords[1]], dtype=float))
        
        previous_graph = fast_create_path.GLOBAL_GRAPH
        previous_coords = fast_create_path.NODES_COORDS
        previous_array = fast_create_path.GLOBAL_ARRAY_GRAPH
        previous_spatial = fast_create_path.SPATIAL_INDEX
        
        try:
            fast_create_path.NODES_COORDS = coords
            fast_create_path.SPATIAL_INDEX = spatial_index
            fast_create_path.GLOBAL_GRAPH = g
            fast_create_path.GLOBAL_ARRAY_GRAPH = ArrayGraph(g, coords=coords, config=self.config)
            
            # Setup bridge
            # Get path
            start = [0.0, 0.0, 100.0]
            goal = [100.0, 100.0, 100.0]
            
            # We mock the collision_fn and terrain
            class MockTerrain:
                def __init__(self):
                    self.altitude_ceiling = None
                    self.clearance_margin = 0.0
                    self.z_matrix = np.zeros((10, 10))
                    self.utm_left = 0.0
                    self.utm_right = 1000.0
                    self.utm_top = 1000.0
                    self.utm_bottom = 0.0
                    self.res_x = 30.0
                    self.res_y = 30.0
                    self.gamma_max = 15.0
                def check_climb_rate(self, p1, p2):
                    return True
                def line_of_sight_3d(self, p1, p2):
                    return True
                def is_colliding(self, x, y, z):
                    return False
            
            def col_fn(p):
                return False
                
            try:
                # Force loaded graph bypasses corridor DB load
                fast_create_path.get_path_in_milliseconds(
                    start, goal, MockTerrain(), col_fn, force_loaded_graph=True
                )
            except Exception as exc:
                # Expect NetworkXNoPath
                self.assertIn("NetworkXNoPath", type(exc).__name__)
                
            # Verify NetworkX astar_path was NOT called!
            self.assertEqual(len(calls), 0, "NetworkX fallback was called even though array search was available and complete!")
            
        finally:
            nx.astar_path = original_nx_astar
            fast_create_path.GLOBAL_GRAPH = previous_graph
            fast_create_path.NODES_COORDS = previous_coords
            fast_create_path.GLOBAL_ARRAY_GRAPH = previous_array
            fast_create_path.SPATIAL_INDEX = previous_spatial

    def test_no_path_sla_timing(self):
        """Test that negative (no-path) queries exit fast (under 100ms) and don't timeout."""
        # 1000 nodes, 2 disconnected components
        g = nx.Graph()
        for i in range(1000):
            g.add_node(i)
        # Connect first 500
        for i in range(499):
            g.add_edge(i, i+1, weight=1.0)
        # Connect next 500
        for i in range(500, 999):
            g.add_edge(i, i+1, weight=1.0)
            
        coords = {i: [float(i), 0.0, 100.0] for i in range(1000)}
        arr_graph = ArrayGraph(g, coords=coords, config=self.config)
        
        # Search from 0 (comp 1) to 999 (comp 2) - should return None
        start_edges = [(0, 0.0)]
        goal_edges = [(999, 0.0)]
        
        t0 = time.perf_counter()
        path, cost = arr_graph.astar(start_edges, goal_edges, coords[999])
        elapsed = (time.perf_counter() - t0) * 1000.0
        
        self.assertIsNone(path)
        self.assertEqual(cost, math.inf)
        self.assertLess(elapsed, 50.0, f"No-path query took {elapsed:.1f}ms (expected <50ms)")

if __name__ == "__main__":
    unittest.main()
