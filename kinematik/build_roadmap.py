import pickle
import random

import networkx as nx
import numpy as np
from scipy.spatial import KDTree

from TerrainMap3D import TerrainMap3D
from hierarchical_roadmap import build_macro_hub_labels, build_macro_roadmap
from ibitstar import IBITStar3D
from pipeline_config import CONFIG, derive_roadmap_settings, require_map_path, roadmap_metadata


def main():
    print("[1/4] Arazi haritasi yukleniyor...")
    terrain_map = TerrainMap3D(
        tiff_path=require_map_path(CONFIG),
        clearance_margin=CONFIG.clearance_margin,
        gamma_max_deg=CONFIG.gamma_max_deg,
        horizontal_safety_distance=CONFIG.horizontal_safety_distance,
        restricted_geojson_path=CONFIG.restricted_geojson_path,
        restricted_area_height=(
            CONFIG.absolute_altitude_ceiling_msl + CONFIG.restricted_area_height_buffer
            if CONFIG.absolute_altitude_ceiling_msl is not None
            else None
        ),
    )
    terrain_map.altitude_ceiling = CONFIG.absolute_altitude_ceiling_msl

    settings = derive_roadmap_settings(terrain_map, CONFIG)
    terrain_map.safe_cruise_ceiling = settings["safe_cruise_ceiling"]
    min_terrain_z = settings["min_z"]
    max_terrain_z = settings["max_z"]

    print(
        f"--> Harita: {settings['width_m'] / 1000:.1f}km x "
        f"{settings['height_m'] / 1000:.1f}km | "
        f"zemin min/max: {min_terrain_z:.1f}m / {max_terrain_z:.1f}m"
    )
    if terrain_map.altitude_ceiling is None:
        print("--> Sabit irtifa tavani: devre disi")
    else:
        print(f"--> Sabit irtifa tavani (MSL): {terrain_map.altitude_ceiling:.1f}m")
        if max_terrain_z + terrain_map.clearance_margin >= terrain_map.altitude_ceiling:
            print("!!! UYARI: En yuksek zemin + clearance tavana yakin/ustunde.")

    print("[2/4] PRM dugumleri uretiliyor...")
    num_samples = settings["num_samples"]
    random.seed(CONFIG.roadmap_seed)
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
            h = min_terrain_z

        z_floor = h + terrain_map.clearance_margin + settings["z_floor_extra"]
        z_ceil = settings["z_ceil"]

        if z_floor < z_ceil:
            z = random.uniform(z_floor, z_ceil)
            if not terrain_map.is_colliding(x, y, z):
                nodes.append([float(x), float(y), float(z)])

    print(f"--> {len(nodes)} guvenli ucus dugumu uretildi.")
    if len(nodes) < max(100, num_samples * 0.25):
        print("!!! UYARI: Cok az dugum uretildi; tavan veya clearance fazla kisitlayici olabilir.")

    print("[3/4] Engelsiz hava koridorlari oruluyor...")
    spatial_index = KDTree(nodes)
    graph = nx.Graph()

    dummy_planner = IBITStar3D(
        start=[0, 0, 0],
        goal=[1, 1, 1],
        terrain_map=terrain_map,
        randArea=[0, 1],
        energy_params=CONFIG.roadmap_energy_params,
    )

    connection_radius = settings["connection_radius"]
    max_neighbors = settings["max_neighbors"]
    print(f"--> Otomatik baglanti yaricapi: {connection_radius:.1f}m")
    print(f"--> Dugum basina maksimum komsu denemesi: {max_neighbors}")

    for i, p_curr in enumerate(nodes):
        graph.add_node(i, coords=p_curr)
        indices = spatial_index.query_ball_point(p_curr, r=connection_radius)
        indices = [
            idx for idx in indices
            if idx != i
        ]
        indices.sort(
            key=lambda idx: (
                nodes[idx][0] - p_curr[0]
            ) ** 2 + (
                nodes[idx][1] - p_curr[1]
            ) ** 2 + (
                nodes[idx][2] - p_curr[2]
            ) ** 2
        )
        indices = indices[:max_neighbors]

        for idx in indices:
            if graph.has_edge(i, idx):
                continue

            p_next = nodes[idx]
            if not terrain_map.check_climb_rate(p_curr, p_next):
                continue

            if terrain_map.line_of_sight_3d(np.array(p_curr), np.array(p_next)):
                energy_cost = dummy_planner.calculate_energy_between_coords(p_curr, p_next)
                graph.add_edge(i, idx, weight=energy_cost)

    components = sorted(nx.connected_components(graph), key=len, reverse=True)
    if components:
        largest = len(components[0])
        print(
            f"--> Graf bilesenleri: {len(components)} | "
            f"en buyuk: {largest}/{graph.number_of_nodes()} "
            f"(%{100.0 * largest / max(graph.number_of_nodes(), 1):.1f})"
        )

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

    print("[SAVE] Sebeke haritasi diske yaziliyor...")
    with open(CONFIG.roadmap_path, "wb") as f:
        pickle.dump(
            {
                "version": 4,
                "metadata": roadmap_metadata(terrain_map, CONFIG),
                "nodes": nodes,
                "graph": graph,
                "macro_roadmap": macro_roadmap,
            },
            f,
        )

    print(f"\n[BASARILI] PRM sebekesi '{CONFIG.roadmap_path}' olarak guncellendi.")


if __name__ == "__main__":
    main()
