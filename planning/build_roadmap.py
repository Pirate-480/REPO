import math
import os
import pickle
import random
import time
from multiprocessing import Pool

import networkx as nx
import numpy as np
import rasterio
from pyproj import CRS, Transformer
from scipy.spatial import KDTree

from TerrainMap3D import TerrainMap3D
from hierarchical_roadmap import (
    build_global_tile_graph,
    build_macro_hub_labels,
    build_macro_roadmap,
    build_tile_overlay_graph,
)
from pipeline_config import CONFIG, derive_roadmap_settings, require_map_path, roadmap_metadata
from roadmap_store import DEFAULT_TILE_ID, make_roadmap_payload, save_sqlite_roadmap
from tiled_runtime import CompositeTerrainView, RasterTerrainReference
from tiled_terrain import TileTerrainCache, WindowedTerrainMap3D
from tiling import neighbor_tile_ids, tiles_for_bounds_latlon


def _terrain_init_kwargs():
    return {
        "clearance_margin": CONFIG.clearance_margin,
        "gamma_max_deg": CONFIG.gamma_max_deg,
        "horizontal_safety_distance": CONFIG.effective_horizontal_safety_distance_m,
        "restricted_geojson_path": CONFIG.restricted_geojson_path,
        "restricted_area_height": (
            CONFIG.absolute_altitude_ceiling_msl + CONFIG.restricted_area_height_buffer
            if CONFIG.absolute_altitude_ceiling_msl is not None
            else None
        ),
    }


def _prepare_terrain(terrain_map):
    terrain_map.altitude_ceiling = CONFIG.absolute_altitude_ceiling_msl

    settings = derive_roadmap_settings(terrain_map, CONFIG)
    terrain_map.safe_cruise_ceiling = settings["safe_cruise_ceiling"]
    return settings


def _print_terrain_summary(settings, terrain_map):
    print(
        f"--> Harita: {settings['width_m'] / 1000:.1f}km x "
        f"{settings['height_m'] / 1000:.1f}km | "
        f"zemin min/max: {settings['min_z']:.1f}m / {settings['max_z']:.1f}m"
    )
    if terrain_map.altitude_ceiling is None:
        print("--> Sabit irtifa tavani: devre disi")
    else:
        print(f"--> Sabit irtifa tavani (MSL): {terrain_map.altitude_ceiling:.1f}m")
        if settings["max_z"] + terrain_map.clearance_margin >= terrain_map.altitude_ceiling:
            print("!!! UYARI: En yuksek zemin + clearance tavana yakin/ustunde.")


def compute_edge_energy_cost(p1, p2, energy_params, v_cruise=40.0):
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    dz = p2[2] - p1[2]
    dist_h = math.hypot(dx, dy)
    dist_3d = math.sqrt(dx ** 2 + dy ** 2 + dz ** 2)
    if dist_3d < 1e-3:
        return 0.0

    t_travel = dist_3d / float(v_cruise)
    v_h = dist_h / t_travel if t_travel > 1e-6 else 0.0
    v_z = dz / t_travel if t_travel > 1e-6 else 0.0

    v_h_safe = max(v_h, 0.5)
    p_induced = energy_params["c_induced"] / v_h_safe
    p_blade = energy_params["mass"] * energy_params["g"] * max(v_z, 0.0)
    p_vertical_extra = energy_params["c_climb_extra"] * (v_z ** 2)
    p_parasitic = energy_params["c_parasitic"] * (v_h ** 3)
    return float((p_blade + p_induced + p_parasitic + p_vertical_extra) * t_travel)


def _build_prm_for_terrain(terrain_map, settings, seed):
    num_samples = settings["num_samples"]
    random.seed(seed)
    print(
        f"--> Otomatik ornek sayisi: {num_samples} | "
        f"tipik dugum araligi: {settings['typical_spacing']:.1f}m"
    )

    nodes = []
    attempts = 0
    while len(nodes) < num_samples and attempts < settings["attempt_limit"]:
        attempts += 1
        x = random.uniform(terrain_map.utm_left, terrain_map.utm_right)
        y = random.uniform(terrain_map.utm_bottom, terrain_map.utm_top)

        h = terrain_map.get_height(x, y)
        if h is None or np.isnan(h) or np.isinf(h):
            h = settings["min_z"]

        z_floor = h + terrain_map.clearance_margin + settings["z_floor_extra"]
        z_ceil = settings["z_ceil"]

        if z_floor < z_ceil:
            z = random.uniform(z_floor, z_ceil)
            if not terrain_map.is_colliding(x, y, z):
                nodes.append([float(x), float(y), float(z)])

    print(f"--> {len(nodes)} guvenli ucus dugumu uretildi.")
    if len(nodes) < max(100, num_samples * 0.25):
        print("!!! UYARI: Cok az dugum uretildi; tavan veya clearance fazla kisitlayici olabilir.")

    graph = nx.Graph()
    if not nodes:
        return nodes, graph

    print("[3/4] Engelsiz hava koridorlari oruluyor...")
    spatial_index = KDTree(nodes)
    connection_radius = settings["connection_radius"]
    max_neighbors = settings["max_neighbors"]
    print(f"--> Otomatik baglanti yaricapi: {connection_radius:.1f}m")
    print(f"--> Dugum basina maksimum komsu denemesi: {max_neighbors}")

    query_k = min(max_neighbors + 1, len(nodes))
    for i, p_curr in enumerate(nodes):
        graph.add_node(i, coords=p_curr)
        _distances, raw_indices = spatial_index.query(
            p_curr,
            k=query_k,
            distance_upper_bound=connection_radius,
        )
        indices = []
        for idx in np.atleast_1d(raw_indices):
            idx = int(idx)
            if idx == i or idx >= len(nodes):
                continue
            indices.append(idx)
            if len(indices) >= max_neighbors:
                break

        for idx in indices:
            if graph.has_edge(i, idx):
                continue

            p_next = nodes[idx]
            if not terrain_map.check_climb_rate(p_curr, p_next):
                continue

            if bool(getattr(CONFIG, "roadmap_skip_los_validation", False)) or terrain_map.line_of_sight_3d(np.array(p_curr), np.array(p_next)):
                energy_cost = compute_edge_energy_cost(
                    p_curr,
                    p_next,
                    CONFIG.roadmap_energy_params,
                    v_cruise=CONFIG.v_cruise,
                )
                graph.add_edge(i, idx, weight=energy_cost)

    components = sorted(nx.connected_components(graph), key=len, reverse=True)
    if components:
        largest = len(components[0])
        print(
            f"--> Graf bilesenleri: {len(components)} | "
            f"en buyuk: {largest}/{graph.number_of_nodes()} "
            f"(%{100.0 * largest / max(graph.number_of_nodes(), 1):.1f})"
        )

    return nodes, graph


def _build_macro_layer(nodes, graph, terrain_map):
    macro_roadmap = None
    if CONFIG.hierarchical_planning_enabled:
        print("[4/4] Macro-grid katmani uretiliyor...")
        macro_roadmap = build_macro_roadmap(nodes, graph, terrain_map, CONFIG)
        macro_graph = macro_roadmap["graph"]
        print(
            f"--> Macro-grid: {macro_graph.number_of_nodes()} hucre, "
            f"{macro_graph.number_of_edges()} macro koridor | "
            f"hucre boyu: {CONFIG.macro_grid_cell_size_m / 1000:.1f}km"
        )
        if CONFIG.macro_hub_labels_enabled:
            print("--> Macro hub label on islemesi yapiliyor...")
            macro_roadmap["hub_labels"] = build_macro_hub_labels(macro_roadmap, CONFIG)
            print(f"--> Hub labels: {macro_roadmap['hub_labels']['hub_count']} hub hazir.")
    else:
        print("[4/4] Macro-grid katmani devre disi.")
    return macro_roadmap


def _latlon_bounds_for_raster(path):
    with rasterio.open(path) as src:
        source_crs = CRS.from_user_input(src.crs)
        bounds = src.bounds
        if source_crs.is_geographic:
            return bounds.left, bounds.bottom, bounds.right, bounds.top

        transformer = Transformer.from_crs(source_crs, CRS.from_epsg(4326), always_xy=True)
        corners = [
            transformer.transform(bounds.left, bounds.bottom),
            transformer.transform(bounds.left, bounds.top),
            transformer.transform(bounds.right, bounds.bottom),
            transformer.transform(bounds.right, bounds.top),
        ]
    xs = [point[0] for point in corners]
    ys = [point[1] for point in corners]
    return min(xs), min(ys), max(xs), max(ys)


def _tile_seed(tile):
    return int(CONFIG.roadmap_seed) + int(tile[0]) * 1_000_003 + int(tile[1]) * 9_176


def _mark_border_nodes(graph, nodes, terrain_map, border_width_m):
    width = max(float(border_width_m), max(float(terrain_map.res_x), float(terrain_map.res_y)))
    for node_id, coord in enumerate(nodes):
        x, y = coord[0], coord[1]
        is_border = (
            x <= terrain_map.utm_left + width
            or x >= terrain_map.utm_right - width
            or y <= terrain_map.utm_bottom + width
            or y >= terrain_map.utm_top - width
        )
        if graph.has_node(node_id):
            graph.nodes[node_id]["is_border"] = bool(is_border)


def _payload_for_tile(tile, terrain_map, nodes, graph, macro_roadmap):
    metadata = roadmap_metadata(terrain_map, CONFIG)
    metadata["tile_id"] = tuple(tile)
    return make_roadmap_payload(
        nodes=nodes,
        graph=graph,
        metadata=metadata,
        macro_roadmap=macro_roadmap,
    )


def _overlay_nodes_by_tile(overlay):
    return {
        node: np.asarray(data["coords"], dtype=float)
        for node, data in overlay["graph"].nodes(data=True)
    }


def _inter_tile_edge_is_valid(coord_a, coord_b, terrain_map):
    if terrain_map is None:
        return True
    return (
        terrain_map.check_climb_rate(coord_a, coord_b)
        and terrain_map.line_of_sight_3d(np.asarray(coord_a, dtype=float), np.asarray(coord_b, dtype=float))
    )


def _build_inter_tile_edges(tile_overlays, connection_radius, terrain_map=None, energy_params=None):
    overlays_by_tile = {tuple(overlay["tile_id"]): overlay for overlay in tile_overlays}
    coords_by_tile = {
        tile: _overlay_nodes_by_tile(overlay)
        for tile, overlay in overlays_by_tile.items()
    }
    physical_edges = []
    max_edges_per_node = (
        max(1, int(CONFIG.inter_tile_max_edges_per_node))
        if getattr(CONFIG, "inter_tile_max_edges_per_node", None) is not None
        else max(1, int(CONFIG.roadmap_max_neighbors) // 4)
    )
    max_source_nodes = max(1, int(getattr(CONFIG, "inter_tile_max_source_nodes_per_pair", 256)))
    if energy_params is None:
        energy_params = CONFIG.roadmap_energy_params

    pair_count = 0
    for tile, coords_a in coords_by_tile.items():
        if not coords_a:
            continue
        for neighbor in neighbor_tile_ids(tile):
            if neighbor not in coords_by_tile or tile >= neighbor:
                continue
            coords_b = coords_by_tile[neighbor]
            if not coords_b:
                continue

            b_nodes = list(coords_b.keys())
            b_points = np.asarray([coords_b[node] for node in b_nodes], dtype=float)
            b_index = KDTree(b_points)
            ranked_sources = []
            for node_a, coord_a in coords_a.items():
                nearest_dist, _ = b_index.query(coord_a, k=1)
                ranked_sources.append((float(nearest_dist), node_a, coord_a))
            ranked_sources.sort(key=lambda item: item[0])
            selected_sources = ranked_sources[:max_source_nodes]

            pair_count += 1
            print(
                f"--> Inter-tile edge kontrolu {pair_count}: {tile} -> {neighbor} | "
                f"sources={len(selected_sources)}/{len(ranked_sources)} "
                f"candidates_per_source<={max_edges_per_node}"
            )

            pair_edges_before = len(physical_edges)
            checked_edges = 0
            for _, node_a, coord_a in selected_sources:
                candidates = b_index.query_ball_point(coord_a, r=connection_radius)
                candidates.sort(key=lambda idx: float(np.linalg.norm(b_points[idx] - coord_a)))
                for idx in candidates[:max_edges_per_node]:
                    node_b = b_nodes[int(idx)]
                    coord_b = coords_b[node_b]
                    checked_edges += 1
                    if not _inter_tile_edge_is_valid(coord_a, coord_b, terrain_map):
                        continue
                    weight = compute_edge_energy_cost(
                        coord_a,
                        coord_b,
                        energy_params,
                        v_cruise=CONFIG.v_cruise,
                    )
                    physical_edges.append(
                        {
                            "u": node_a,
                            "v": node_b,
                            "weight": weight,
                            "kind": "inter_tile_physical",
                        }
                    )
            print(
                f"--> Inter-tile edge sonucu {tile} -> {neighbor}: "
                f"checked={checked_edges}, accepted={len(physical_edges) - pair_edges_before}"
            )
    return physical_edges


def _build_single_tile_roadmap(task):
    global CONFIG
    tile, map_path, config = task
    CONFIG = config
    terrain_map = WindowedTerrainMap3D(
        tiff_path=map_path,
        tile=tile,
        tile_size_deg=CONFIG.tile_size_deg,
        **_terrain_init_kwargs(),
    )
    settings = _prepare_terrain(terrain_map)
    nodes, graph = _build_prm_for_terrain(terrain_map, settings, seed=_tile_seed(tile))
    _mark_border_nodes(graph, nodes, terrain_map, settings["connection_radius"])
    macro_roadmap = _build_macro_layer(nodes, graph, terrain_map)
    payload = _payload_for_tile(tile, terrain_map, nodes, graph, macro_roadmap)
    overlay = build_tile_overlay_graph(
        {
            "tile_id": tile,
            "nodes": nodes,
            "graph": graph,
        },
        max_edges_per_border_node=CONFIG.tile_overlay_max_edges_per_border_node,
    )
    border_count = sum(1 for _, data in graph.nodes(data=True) if data.get("is_border"))
    return {
        "tile": tuple(tile),
        "payload": payload,
        "overlay": overlay,
        "connection_radius": float(settings["connection_radius"]),
        "node_count": graph.number_of_nodes(),
        "edge_count": graph.number_of_edges(),
        "border_count": border_count,
    }


def _iter_tile_build_results(tiles, map_path, workers):
    tasks = [(tile, map_path, CONFIG) for tile in tiles]
    if workers <= 1 or len(tasks) <= 1:
        for task in tasks:
            yield _build_single_tile_roadmap(task)
        return

    with Pool(processes=workers) as pool:
        for result in pool.imap_unordered(_build_single_tile_roadmap, tasks):
            yield result


def build_tiled_roadmap(parallel_workers=None):
    map_path = require_map_path(CONFIG)
    west, south, east, north = _latlon_bounds_for_raster(map_path)
    tiles = tiles_for_bounds_latlon(west, south, east, north, CONFIG.tile_size_deg)
    if not tiles:
        raise ValueError("Harita sinirlari hicbir tile ile kesismedi.")

    workers = int(parallel_workers if parallel_workers is not None else getattr(CONFIG, "tile_build_workers", 1))
    workers = max(1, min(workers, len(tiles)))
    print(f"[TILED] {len(tiles)} tile icin roadmap uretiliyor... workers={workers}")
    if os.path.exists(CONFIG.roadmap_path):
        os.remove(CONFIG.roadmap_path)

    tile_overlays = []
    max_connection_radius = 0.0
    build_t0 = time.perf_counter()
    for index, result in enumerate(_iter_tile_build_results(tiles, map_path, workers), start=1):
        tile = result["tile"]
        max_connection_radius = max(max_connection_radius, float(result["connection_radius"]))
        save_sqlite_roadmap(CONFIG.roadmap_path, result["payload"], tile_id=tile)
        tile_overlays.append(result["overlay"])
        print(
            f"[TILE {index}/{len(tiles)}] {tile} yazildi | "
            f"nodes={result['node_count']} edges={result['edge_count']} "
            f"border={result['border_count']}"
        )

    inter_tile_terrain = CompositeTerrainView(
        CONFIG,
        TileTerrainCache(CONFIG),
        reference_terrain=RasterTerrainReference(CONFIG.map_path, CONFIG.clearance_margin, CONFIG.gamma_max_deg),
    )
    inter_tile_terrain.altitude_ceiling = CONFIG.absolute_altitude_ceiling_msl
    physical_edges = _build_inter_tile_edges(tile_overlays, max_connection_radius, terrain_map=inter_tile_terrain)
    print(f"--> Global overlay grafigi kuruluyor: tile_overlays={len(tile_overlays)}, inter_edges={len(physical_edges)}")
    global_overlay = build_global_tile_graph(tile_overlays, {"physical_edges": physical_edges})
    if CONFIG.macro_hub_labels_enabled:
        print("--> Global overlay hub label on islemesi yapiliyor...")
        global_overlay["hub_labels"] = build_macro_hub_labels(global_overlay, CONFIG)
    print(
        f"--> Global overlay hazir: "
        f"{global_overlay['graph'].number_of_nodes()} dugum, "
        f"{global_overlay['graph'].number_of_edges()} kenar. Diske yaziliyor..."
    )
    with open(CONFIG.global_graph_path, "wb") as f:
        pickle.dump(global_overlay, f, protocol=pickle.HIGHEST_PROTOCOL)
    print("--> Global overlay diske yazildi.")

    graph = global_overlay["graph"]
    print(
        f"\n[TILED BASARILI] {len(tiles)} tile '{CONFIG.roadmap_path}' icine yazildi. "
        f"Global overlay: {graph.number_of_nodes()} dugum, {graph.number_of_edges()} kenar -> "
        f"'{CONFIG.global_graph_path}'. Sure: {time.perf_counter() - build_t0:.2f}s"
    )


def main():
    if CONFIG.tiled_planning_enabled:
        build_tiled_roadmap()
        return

    print("[1/4] Arazi haritasi yukleniyor...")
    terrain_map = TerrainMap3D(
        tiff_path=require_map_path(CONFIG),
        **_terrain_init_kwargs(),
    )
    settings = _prepare_terrain(terrain_map)
    _print_terrain_summary(settings, terrain_map)

    print("[2/4] PRM dugumleri uretiliyor...")
    nodes, graph = _build_prm_for_terrain(terrain_map, settings, seed=CONFIG.roadmap_seed)
    macro_roadmap = _build_macro_layer(nodes, graph, terrain_map)

    print("[SAVE] Sebeke haritasi diske yaziliyor...")
    payload = make_roadmap_payload(
        nodes=nodes,
        graph=graph,
        metadata=roadmap_metadata(terrain_map, CONFIG),
        macro_roadmap=macro_roadmap,
    )
    save_sqlite_roadmap(CONFIG.roadmap_path, payload, tile_id=DEFAULT_TILE_ID)

    print(f"\n[BASARILI] PRM sebekesi '{CONFIG.roadmap_path}' olarak guncellendi.")


if __name__ == "__main__":
    main()
