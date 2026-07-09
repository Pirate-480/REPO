from __future__ import annotations

import argparse
import heapq
import json
import math
import sqlite3
import time
from contextlib import closing
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from pyproj import CRS, Transformer
from scipy.spatial import KDTree


def load_graph(store_path: str | Path) -> dict:
    t0 = time.perf_counter()
    with closing(sqlite3.connect(store_path)) as conn:
        node_rows = conn.execute(
            "SELECT node_id, lon, lat, z FROM nodes WHERE lon IS NOT NULL AND lat IS NOT NULL ORDER BY node_id"
        ).fetchall()
        edge_rows = conn.execute(
            """
            SELECT u, v, weight, edge_type
            FROM edges
            WHERE disabled_static = 0
            """
        ).fetchall()
        bounds = conn.execute(
            "SELECT MIN(west), MIN(south), MAX(east), MAX(north) FROM raster_tiles"
        ).fetchone()

    nodes = {
        int(row[0]): (float(row[1]), float(row[2]), float(row[3]))
        for row in node_rows
    }
    adj = {node_id: [] for node_id in nodes}
    for u, v, weight, edge_type in edge_rows:
        u = int(u)
        v = int(v)
        if u not in adj or v not in adj:
            continue
        w = float(weight)
        adj[u].append((v, w, edge_type))
        adj[v].append((u, w, edge_type))

    west, south, east, north = (float(bounds[0]), float(bounds[1]), float(bounds[2]), float(bounds[3]))
    metric_crs = CRS.from_proj4(
        f"+proj=aeqd +lat_0={(south + north) / 2.0} +lon_0={(west + east) / 2.0} +datum=WGS84 +units=m +no_defs"
    )
    transformer = Transformer.from_crs(CRS.from_epsg(4326), metric_crs, always_xy=True)
    ids = np.asarray(list(nodes.keys()), dtype=np.int64)
    lonlat = np.asarray([[nodes[node_id][0], nodes[node_id][1]] for node_id in ids], dtype=float)
    xy = np.asarray([transformer.transform(lon, lat) for lon, lat in lonlat], dtype=float)
    tree = KDTree(xy)
    return {
        "nodes": nodes,
        "adj": adj,
        "ids": ids,
        "lonlat": lonlat,
        "xy": xy,
        "tree": tree,
        "transformer": transformer,
        "bounds": (west, south, east, north),
        "load_s": time.perf_counter() - t0,
    }


def nearest_node(graph: dict, lon: float, lat: float) -> tuple[int, float]:
    x, y = graph["transformer"].transform(float(lon), float(lat))
    dist, idx = graph["tree"].query([x, y], k=1)
    return int(graph["ids"][int(idx)]), float(dist)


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
        for nbr, weight, _edge_type in adj.get(node, []):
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


def route_length_m(graph: dict, path: list[int]) -> float:
    if len(path) < 2:
        return 0.0
    xy_by_id = {
        int(node_id): graph["xy"][idx]
        for idx, node_id in enumerate(graph["ids"])
    }
    total = 0.0
    for a, b in zip(path[:-1], path[1:]):
        total += float(np.linalg.norm(xy_by_id[int(b)] - xy_by_id[int(a)]))
    return total


def write_geojson(graph: dict, path_ids: list[int], output_path: str | Path) -> None:
    coords = [
        [graph["nodes"][node_id][0], graph["nodes"][node_id][1], graph["nodes"][node_id][2]]
        for node_id in path_ids
    ]
    data = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"node_count": len(path_ids)},
                "geometry": {"type": "LineString", "coordinates": coords},
            }
        ],
    }
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)


def plot_route(graph: dict, path_ids: list[int], start_lonlat, goal_lonlat, output_path: str | Path) -> None:
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    lonlat = graph["lonlat"]
    path_lonlat = np.asarray(
        [[graph["nodes"][node_id][0], graph["nodes"][node_id][1]] for node_id in path_ids],
        dtype=float,
    )

    plt.figure(figsize=(9, 8))
    if len(lonlat) > 5000:
        rng = np.random.default_rng(42)
        sample = rng.choice(len(lonlat), size=5000, replace=False)
        pts = lonlat[sample]
    else:
        pts = lonlat
    plt.scatter(pts[:, 0], pts[:, 1], s=2, c="#9aa0a6", alpha=0.35, label="roadmap nodes")
    plt.plot(path_lonlat[:, 0], path_lonlat[:, 1], c="#d62728", linewidth=2.2, label="route")
    plt.scatter([start_lonlat[0]], [start_lonlat[1]], c="#2ca02c", s=55, label="start")
    plt.scatter([goal_lonlat[0]], [goal_lonlat[1]], c="#1f77b4", s=55, label="goal")
    west, south, east, north = graph["bounds"]
    plt.xlim(west, east)
    plt.ylim(south, north)
    plt.xlabel("Longitude")
    plt.ylabel("Latitude")
    plt.title("Global Roadmap Route")
    plt.grid(True, linewidth=0.4, alpha=0.3)
    plt.legend(loc="best")
    plt.tight_layout()
    plt.savefig(output_path, dpi=180)
    plt.close()


def default_points(bounds):
    west, south, east, north = bounds
    return (
        west + 0.15 * (east - west),
        south + 0.15 * (north - south),
        west + 0.85 * (east - west),
        south + 0.85 * (north - south),
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Query and plot a route from a global roadmap SQLite store.")
    parser.add_argument("--store", default="global_roadmap_3x3.sqlite")
    parser.add_argument("--start-lon", type=float)
    parser.add_argument("--start-lat", type=float)
    parser.add_argument("--goal-lon", type=float)
    parser.add_argument("--goal-lat", type=float)
    parser.add_argument("--output-png", default="global_route.png")
    parser.add_argument("--output-geojson", default="global_route.geojson")
    args = parser.parse_args()

    graph = load_graph(args.store)
    if None in (args.start_lon, args.start_lat, args.goal_lon, args.goal_lat):
        start_lon, start_lat, goal_lon, goal_lat = default_points(graph["bounds"])
        print(
            "[GLOBAL ROUTE] start/goal verilmedi; coverage icinden varsayilan iki nokta secildi: "
            f"start=({start_lat:.6f}, {start_lon:.6f}) goal=({goal_lat:.6f}, {goal_lon:.6f})"
        )
    else:
        start_lon, start_lat, goal_lon, goal_lat = (
            args.start_lon,
            args.start_lat,
            args.goal_lon,
            args.goal_lat,
        )

    t0 = time.perf_counter()
    start_id, start_dist = nearest_node(graph, start_lon, start_lat)
    goal_id, goal_dist = nearest_node(graph, goal_lon, goal_lat)
    path_ids, cost = dijkstra(graph["adj"], start_id, goal_id)
    query_s = time.perf_counter() - t0
    if path_ids is None:
        raise RuntimeError(f"Route not found between nearest nodes {start_id} and {goal_id}")

    length_m = route_length_m(graph, path_ids)
    write_geojson(graph, path_ids, args.output_geojson)
    plot_route(graph, path_ids, (start_lon, start_lat), (goal_lon, goal_lat), args.output_png)
    print(
        f"[GLOBAL ROUTE] ok | nodes={len(path_ids)} length={length_m / 1000.0:.2f}km "
        f"cost={cost:.2f} load={graph['load_s'] * 1000.0:.1f}ms query={query_s * 1000.0:.1f}ms"
    )
    print(f"[GLOBAL ROUTE] nearest start node={start_id} dist={start_dist:.1f}m")
    print(f"[GLOBAL ROUTE] nearest goal node={goal_id} dist={goal_dist:.1f}m")
    print(f"[GLOBAL ROUTE] plot: {args.output_png}")
    print(f"[GLOBAL ROUTE] geojson: {args.output_geojson}")


if __name__ == "__main__":
    main()
