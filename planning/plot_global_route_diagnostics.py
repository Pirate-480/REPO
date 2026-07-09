from __future__ import annotations

import argparse
import heapq
import math
import random
import sqlite3
from contextlib import closing
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from scipy.spatial import KDTree


def load_store(store_path: str | Path) -> dict:
    with closing(sqlite3.connect(store_path)) as conn:
        node_rows = conn.execute(
            """
            SELECT node_id, lon, lat, z, tile_id
            FROM nodes
            WHERE lon IS NOT NULL AND lat IS NOT NULL
            ORDER BY node_id
            """
        ).fetchall()
        edge_rows = conn.execute(
            """
            SELECT u, v, weight, edge_type
            FROM edges
            WHERE disabled_static = 0
            """
        ).fetchall()
        tile_rows = conn.execute(
            """
            SELECT tile_id, west, south, east, north
            FROM raster_tiles
            WHERE status = 'built' AND node_count > 0
            ORDER BY tile_id
            """
        ).fetchall()

    nodes = {
        int(node_id): {
            "lon": float(lon),
            "lat": float(lat),
            "z": float(z),
            "tile_id": str(tile_id),
        }
        for node_id, lon, lat, z, tile_id in node_rows
    }
    adj = {node_id: [] for node_id in nodes}
    edges = []
    for u, v, weight, edge_type in edge_rows:
        u = int(u)
        v = int(v)
        if u not in nodes or v not in nodes:
            continue
        weight = float(weight)
        adj[u].append((v, weight))
        adj[v].append((u, weight))
        edges.append((u, v, str(edge_type)))

    ids = np.asarray(list(nodes.keys()), dtype=np.int64)
    lonlat = np.asarray([[nodes[node_id]["lon"], nodes[node_id]["lat"]] for node_id in ids], dtype=float)
    tree = KDTree(lonlat)
    tiles = [
        {
            "tile_id": str(tile_id),
            "west": float(west),
            "south": float(south),
            "east": float(east),
            "north": float(north),
        }
        for tile_id, west, south, east, north in tile_rows
    ]
    return {"nodes": nodes, "adj": adj, "edges": edges, "ids": ids, "lonlat": lonlat, "tree": tree, "tiles": tiles}


def default_points(tiles: list[dict]) -> tuple[float, float, float, float]:
    west = min(tile["west"] for tile in tiles)
    south = min(tile["south"] for tile in tiles)
    east = max(tile["east"] for tile in tiles)
    north = max(tile["north"] for tile in tiles)
    return (
        west + 0.15 * (east - west),
        south + 0.15 * (north - south),
        west + 0.85 * (east - west),
        south + 0.85 * (north - south),
    )


def nearest_node(graph: dict, lon: float, lat: float) -> int:
    _dist, idx = graph["tree"].query([float(lon), float(lat)], k=1)
    return int(graph["ids"][int(idx)])


def dijkstra(adj: dict, start_id: int, goal_id: int) -> tuple[list[int] | None, float]:
    heap = [(0.0, int(start_id))]
    dist = {int(start_id): 0.0}
    parent = {int(start_id): None}
    while heap:
        cost, node = heapq.heappop(heap)
        if cost != dist.get(node):
            continue
        if node == goal_id:
            break
        for nbr, weight in adj.get(node, ()):
            new_cost = cost + weight
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                parent[nbr] = node
                heapq.heappush(heap, (new_cost, nbr))
    if goal_id not in parent:
        return None, math.inf
    path = []
    node = int(goal_id)
    while node is not None:
        path.append(node)
        node = parent[node]
    path.reverse()
    return path, float(dist[goal_id])


def path_length_km(graph: dict, path: list[int]) -> float:
    if len(path) < 2:
        return 0.0
    total_deg = 0.0
    for a, b in zip(path[:-1], path[1:]):
        na = graph["nodes"][int(a)]
        nb = graph["nodes"][int(b)]
        dx = (nb["lon"] - na["lon"]) * 111_320.0 * math.cos(math.radians((na["lat"] + nb["lat"]) / 2.0))
        dy = (nb["lat"] - na["lat"]) * 110_540.0
        total_deg += math.hypot(dx, dy)
    return total_deg / 1000.0


def direct_length_km(start_lon: float, start_lat: float, goal_lon: float, goal_lat: float) -> float:
    dx = (goal_lon - start_lon) * 111_320.0 * math.cos(math.radians((start_lat + goal_lat) / 2.0))
    dy = (goal_lat - start_lat) * 110_540.0
    return math.hypot(dx, dy) / 1000.0


def plot_diagnostics(graph: dict, path: list[int], start: tuple[float, float], goal: tuple[float, float], output: str | Path, edge_sample: int) -> None:
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    rng = random.Random(42)

    fig, ax = plt.subplots(figsize=(12, 10))
    for tile in graph["tiles"]:
        xs = [tile["west"], tile["east"], tile["east"], tile["west"], tile["west"]]
        ys = [tile["south"], tile["south"], tile["north"], tile["north"], tile["south"]]
        ax.plot(xs, ys, color="#7f8c8d", linewidth=0.6, alpha=0.45, zorder=1)

    edges = graph["edges"]
    sampled = edges if edge_sample <= 0 or edge_sample >= len(edges) else rng.sample(edges, edge_sample)
    for u, v, edge_type in sampled:
        a = graph["nodes"][u]
        b = graph["nodes"][v]
        color = "#c7c9cc" if edge_type == "local" else "#6c8ebf"
        alpha = 0.08 if edge_type == "local" else 0.25
        ax.plot([a["lon"], b["lon"]], [a["lat"], b["lat"]], color=color, linewidth=0.35, alpha=alpha, zorder=2)

    route = np.asarray([[graph["nodes"][node_id]["lon"], graph["nodes"][node_id]["lat"]] for node_id in path], dtype=float)
    ax.plot(route[:, 0], route[:, 1], color="#e74c3c", linewidth=2.4, zorder=5, label="route")
    ax.plot([start[0], goal[0]], [start[1], goal[1]], color="#2c3e50", linestyle="--", linewidth=1.2, alpha=0.7, zorder=4, label="direct")
    ax.scatter([start[0]], [start[1]], color="#2ecc71", s=70, edgecolors="black", linewidths=0.6, zorder=6, label="start")
    ax.scatter([goal[0]], [goal[1]], color="#3498db", s=70, edgecolors="black", linewidths=0.6, zorder=6, label="goal")

    route_km = path_length_km(graph, path)
    direct_km = direct_length_km(start[0], start[1], goal[0], goal[1])
    ratio = route_km / max(direct_km, 1e-6)
    ax.set_title(f"Global route diagnostics | route={route_km:.1f} km direct={direct_km:.1f} km ratio={ratio:.2f}x")
    ax.set_xlabel("Longitude")
    ax.set_ylabel("Latitude")
    ax.grid(True, linewidth=0.4, alpha=0.25)
    ax.legend(loc="best")
    ax.set_aspect("equal", adjustable="box")
    fig.tight_layout()
    fig.savefig(output, dpi=220)
    plt.close(fig)


def main() -> None:
    parser = argparse.ArgumentParser(description="Plot a 2D diagnostic route over global SQLite tiles and sampled edges.")
    parser.add_argument("--store", default="global_region_7x7.validated.sqlite")
    parser.add_argument("--output", default="global_route_diagnostics.png")
    parser.add_argument("--start-lon", type=float)
    parser.add_argument("--start-lat", type=float)
    parser.add_argument("--goal-lon", type=float)
    parser.add_argument("--goal-lat", type=float)
    parser.add_argument("--edge-sample", type=int, default=20000, help="Number of graph edges to draw; 0 draws all edges.")
    args = parser.parse_args()

    graph = load_store(args.store)
    if None in (args.start_lon, args.start_lat, args.goal_lon, args.goal_lat):
        start_lon, start_lat, goal_lon, goal_lat = default_points(graph["tiles"])
    else:
        start_lon, start_lat, goal_lon, goal_lat = args.start_lon, args.start_lat, args.goal_lon, args.goal_lat

    start_id = nearest_node(graph, start_lon, start_lat)
    goal_id = nearest_node(graph, goal_lon, goal_lat)
    path, cost = dijkstra(graph["adj"], start_id, goal_id)
    if path is None:
        raise RuntimeError(f"Route not found between nearest graph nodes {start_id} and {goal_id}")

    plot_diagnostics(graph, path, (start_lon, start_lat), (goal_lon, goal_lat), args.output, args.edge_sample)
    route_km = path_length_km(graph, path)
    direct_km = direct_length_km(start_lon, start_lat, goal_lon, goal_lat)
    print(
        f"[OK] {args.output} | nodes={len(path)} cost={cost:.2f} "
        f"route={route_km:.1f}km direct={direct_km:.1f}km ratio={route_km / max(direct_km, 1e-6):.2f}x"
    )


if __name__ == "__main__":
    main()
