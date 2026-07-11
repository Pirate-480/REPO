import os
import json
import time
import math
import sqlite3
from dataclasses import replace
import numpy as np
import pandas as pd
import networkx as nx
from scipy.spatial import KDTree
from pyproj import CRS, Transformer
from shapely.geometry import LineString, shape
from shapely.ops import transform as shapely_transform, unary_union
from TerrainMap3D import TerrainMap3D
from global_array_graph import ArrayGraph
from global_corridor_loader import (
    add_runtime_restricted_geojson,
    add_runtime_restricted_zone,
    clear_runtime_restricted_zones,
    load_corridor_graph,
    load_moving_window_graph,
    remove_runtime_restricted_zone,
    runtime_restricted_path_intersects,
    runtime_restricted_path_intersection_details,
    runtime_restricted_segment_intersects,
)
from landmark_alt import load_landmark_index
from global_terrain import GlobalTerrainMosaic
from hierarchical_roadmap import (
    build_macro_hub_labels,
    build_macro_roadmap,
    corridor_node_ids,
    macro_astar_path,
    macro_cell_for_coord,
    macro_hub_labels_are_compatible,
    macro_hub_lower_bound,
    macro_roadmap_is_compatible,
    nearest_macro_cell,
)
import trajectory_planning as tp
from pipeline_config import CONFIG, derive_roadmap_settings, require_map_path
from roadmap_store import DEFAULT_TILE_ID, load_roadmap_payload, unpack_roadmap_payload
from tiled_runtime import (
    CompositeTerrainView,
    RasterTerrainReference,
    TileRoadmapCache,
    aggregate_corridor_metadata,
    load_global_overlay,
    merge_tile_roadmaps,
    nearest_overlay_node,
    tile_corridor_from_overlay_path,
)
from tiled_terrain import TileTerrainCache

# ==============================================================================
# 🎛️ PIPELINE VE KONTROL PARAMETRELERİ (Mevcut CONFIG yapınızla uyumlu)
# ==============================================================================
# --- ÖN HESAPLANMIŞ GRAFİK VE KD-TREE YÜKLEMESİ (Açılışta Bir Kez - Sıfır Gecikme) ---
NODES_COORDS = None
GLOBAL_GRAPH = None
SPATIAL_INDEX = None
ROADMAP_METADATA = None
MACRO_ROADMAP = None
MACRO_HUB_LABELS = None
TEMP_VIRTUAL_COORDS = {}
VIRTUAL_START_NODE = "__virtual_start__"
VIRTUAL_GOAL_NODE = "__virtual_goal__"
TILE_ROADMAP_CACHE = None
TILE_TERRAIN_CACHE = None
GLOBAL_TILE_OVERLAY = None
GLOBAL_SQLITE_ROUTE_GRAPH = None
GLOBAL_ARRAY_GRAPH = None
GLOBAL_BLOCKED_NODES = set()
GLOBAL_BLOCKED_EDGES = set()
LAST_QUERY_PROFILE = {}
LAST_FAILURE_DEBUG = {}


class NoSafeRawPathError(RuntimeError):
    """The graph route remains unsafe after bounded lazy terrain repair."""

    def __init__(self, reason, diagnostics):
        self.reason = str(reason)
        self.diagnostics = diagnostics
        examples = diagnostics.get("examples", diagnostics.get("raw", {}).get("examples", []))[:3]
        super().__init__(f"no-safe-raw-path reason={self.reason} examples={examples}")


def _profile_reset():
    LAST_QUERY_PROFILE.clear()


def _profile_add(name, elapsed_s):
    LAST_QUERY_PROFILE[name] = LAST_QUERY_PROFILE.get(name, 0.0) + float(elapsed_s)


def get_last_query_profile():
    return dict(LAST_QUERY_PROFILE)


def get_last_failure_debug():
    return dict(LAST_FAILURE_DEBUG)


def add_mission_restricted_zone(zone_id, geometry):
    """Add a metric-CRS no-fly polygon to the active mission graph mask."""
    result = add_runtime_restricted_zone(zone_id, geometry, graph=GLOBAL_GRAPH)
    LAST_QUERY_PROFILE["restricted_mask_last_update_ms"] = float(result.get("elapsed_ms", 0.0))
    LAST_QUERY_PROFILE["restricted_masked_directed_edges"] = float(result.get("masked_directed_edges", 0))
    return result


def add_mission_restricted_geojson(zone_id, path, terrain_map):
    result = add_runtime_restricted_geojson(zone_id, path, terrain_map, graph=GLOBAL_GRAPH)
    LAST_QUERY_PROFILE["restricted_mask_last_update_ms"] = float(result.get("elapsed_ms", 0.0))
    LAST_QUERY_PROFILE["restricted_masked_directed_edges"] = float(result.get("masked_directed_edges", 0))
    return result


def remove_mission_restricted_zone(zone_id):
    return remove_runtime_restricted_zone(zone_id, graph=GLOBAL_GRAPH)


def clear_mission_restricted_zones():
    return clear_runtime_restricted_zones(graph=GLOBAL_GRAPH)


def _validate_runtime_path(path, terrain_map, label):
    if not validate_path_against_terrain(path, terrain_map, label=label):
        return False
    if runtime_restricted_path_intersects(path):
        print(f"!!! {label}: aktif restricted-zone ile kesisen segment bulundu.")
        return False
    return True


def _classify_raw_path_failure(raw_report, zone_details):
    """Map raw-route validation findings to a stable, caller-visible reason."""
    if zone_details.get("intersects"):
        return "restricted_zone_intersection"
    counts = raw_report.get("counts", {})
    if counts.get("point", 0) or counts.get("segment", 0):
        return "terrain_collision"
    if counts.get("gamma", 0):
        return "climb_angle_violation"
    if counts.get("ceiling_breach", 0):
        return "altitude_ceiling_violation"
    return "unknown_raw_path_validation_failure"


def _roadmap_bounds(nodes):
    coords = np.asarray(nodes, dtype=float)
    return [
        float(np.min(coords[:, 0])),
        float(np.max(coords[:, 0])),
        float(np.min(coords[:, 1])),
        float(np.max(coords[:, 1])),
    ]


def _legacy_roadmap_looks_like_terrain(nodes, terrain_map):
    """Best-effort guard for old tuple pickles that do not contain metadata."""
    if len(nodes) == 0:
        return False

    graph_left, graph_right, graph_bottom, graph_top = _roadmap_bounds(nodes)
    graph_width = max(graph_right - graph_left, 1.0)
    graph_height = max(graph_top - graph_bottom, 1.0)
    terrain_width = max(abs(terrain_map.utm_right - terrain_map.utm_left), 1.0)
    terrain_height = max(abs(terrain_map.utm_top - terrain_map.utm_bottom), 1.0)

    width_ratio = graph_width / terrain_width
    height_ratio = graph_height / terrain_height
    graph_center = np.array([(graph_left + graph_right) / 2.0, (graph_bottom + graph_top) / 2.0])
    terrain_center = np.array([
        (terrain_map.utm_left + terrain_map.utm_right) / 2.0,
        (terrain_map.utm_bottom + terrain_map.utm_top) / 2.0,
    ])
    center_error = float(np.linalg.norm(graph_center - terrain_center))
    terrain_diag = max(math.hypot(terrain_width, terrain_height), 1.0)

    return (
        0.70 <= width_ratio <= 1.30
        and 0.70 <= height_ratio <= 1.30
        and center_error <= terrain_diag * 0.10
    )


def _metadata_mismatches(stored_metadata, terrain_map):
    if not stored_metadata:
        return ["metadata missing"]

    mismatches = []

    map_path = os.path.abspath(CONFIG.map_path)
    stat = os.stat(map_path)
    expected = {
        "map_path": map_path,
        "map_size_bytes": int(stat.st_size),
        "terrain_shape": [int(terrain_map.height), int(terrain_map.width)],
        "terrain_crs": str(terrain_map.crs),
        "terrain_bounds": [
            float(terrain_map.utm_left),
            float(terrain_map.utm_right),
            float(terrain_map.utm_bottom),
            float(terrain_map.utm_top),
        ],
        "config": {
            "clearance_margin": float(CONFIG.clearance_margin),
            "gamma_max_deg": float(CONFIG.gamma_max_deg),
            "absolute_altitude_ceiling_msl": (
                None if CONFIG.absolute_altitude_ceiling_msl is None
                else float(CONFIG.absolute_altitude_ceiling_msl)
            ),
            "horizontal_safety_distance": float(CONFIG.horizontal_safety_distance),
            "restricted_geojson_path": CONFIG.restricted_geojson_path,
            "num_samples": CONFIG.num_samples,
            "connection_radius": CONFIG.connection_radius,
            "roadmap_max_neighbors": int(CONFIG.roadmap_max_neighbors),
            "roadmap_seed": int(CONFIG.roadmap_seed),
            "tile_size_deg": float(CONFIG.tile_size_deg),
            "tile_build_workers": int(CONFIG.tile_build_workers),
            "inter_tile_max_source_nodes_per_pair": int(CONFIG.inter_tile_max_source_nodes_per_pair),
            "inter_tile_max_edges_per_node": CONFIG.inter_tile_max_edges_per_node,
            "tile_overlay_max_edges_per_border_node": int(CONFIG.tile_overlay_max_edges_per_border_node),
            "hierarchical_planning_enabled": bool(CONFIG.hierarchical_planning_enabled),
            "macro_grid_cell_size_m": float(CONFIG.macro_grid_cell_size_m),
            "macro_corridor_radius_cells": int(CONFIG.macro_corridor_radius_cells),
            "macro_corridor_max_radius_cells": int(CONFIG.macro_corridor_max_radius_cells),
            "macro_nearest_cell_candidates": int(CONFIG.macro_nearest_cell_candidates),
            "macro_hub_labels_enabled": bool(CONFIG.macro_hub_labels_enabled),
            "macro_hub_count": int(CONFIG.macro_hub_count),
            "macro_hub_min_cell_separation": int(CONFIG.macro_hub_min_cell_separation),
        },
    }

    for key in ("map_path", "map_size_bytes", "terrain_shape", "terrain_crs"):
        if stored_metadata.get(key) != expected[key]:
            mismatches.append(key)

    stored_config = stored_metadata.get("config", {})
    for key, expected_value in expected["config"].items():
        if key in stored_config and stored_config.get(key) != expected_value:
            mismatches.append(f"config.{key}")

    stored_bounds = stored_metadata.get("terrain_bounds")
    expected_bounds = expected["terrain_bounds"]
    if not stored_bounds or len(stored_bounds) != 4:
        mismatches.append("terrain_bounds")
    else:
        terrain_diag = math.hypot(
            expected_bounds[1] - expected_bounds[0],
            expected_bounds[3] - expected_bounds[2],
        )
        tolerance = max(1.0, terrain_diag * 1e-6)
        for stored_value, expected_value in zip(stored_bounds, expected_bounds):
            if not math.isclose(float(stored_value), float(expected_value), abs_tol=tolerance):
                mismatches.append("terrain_bounds")
                break

    return mismatches


def _unpack_roadmap_payload(payload):
    return unpack_roadmap_payload(payload)


def _ensure_roadmap_loaded(terrain_map):
    global NODES_COORDS, GLOBAL_GRAPH, SPATIAL_INDEX, ROADMAP_METADATA, MACRO_ROADMAP, MACRO_HUB_LABELS

    if NODES_COORDS is not None and GLOBAL_GRAPH is not None and SPATIAL_INDEX is not None:
        return

    print("[BASLANGIC] Onceden hesaplanmis hava sebekesi yukleniyor...")
    payload = load_roadmap_payload(CONFIG.roadmap_path, tile_id=DEFAULT_TILE_ID)

    nodes, graph, metadata, macro_roadmap = _unpack_roadmap_payload(payload)
    if nodes is None or graph is None:
        raise ValueError(f"Gecersiz roadmap cache formati: {CONFIG.roadmap_path}")

    if metadata is None:
        if not _legacy_roadmap_looks_like_terrain(nodes, terrain_map):
            raise ValueError(
                f"'{CONFIG.roadmap_path}' eski formatta ve bu haritanin boyutlariyla uyusmuyor. "
                f"'{CONFIG.map_path}' icin once `py build_roadmap.py` calistirip roadmap'i yeniden uretin."
            )
        print("--> Eski roadmap formati algilandi; harita uyumu koordinat sinirlariyla kontrol edildi.")
    else:
        mismatches = _metadata_mismatches(metadata, terrain_map)
        if mismatches:
            raise ValueError(
                f"'{CONFIG.roadmap_path}' mevcut harita/ayarlarla uyusmuyor ({', '.join(mismatches[:6])}). "
                f"'{CONFIG.map_path}' icin once `py build_roadmap.py` calistirip roadmap'i yeniden uretin."
            )

    NODES_COORDS = nodes
    GLOBAL_GRAPH = graph
    SPATIAL_INDEX = KDTree(NODES_COORDS)
    ROADMAP_METADATA = metadata
    if CONFIG.hierarchical_planning_enabled:
        if macro_roadmap_is_compatible(macro_roadmap, terrain_map, CONFIG):
            MACRO_ROADMAP = macro_roadmap
        else:
            print("--> Macro-grid cache yok/uyumsuz; RAM icinde yeniden turetiliyor.")
            MACRO_ROADMAP = build_macro_roadmap(NODES_COORDS, GLOBAL_GRAPH, terrain_map, CONFIG)
        if CONFIG.macro_hub_labels_enabled and macro_hub_labels_are_compatible(MACRO_ROADMAP, CONFIG):
            MACRO_HUB_LABELS = MACRO_ROADMAP.get("hub_labels")
            print(f"--> Macro hub labels hazir: {MACRO_HUB_LABELS['hub_count']} hub.")
        else:
            MACRO_HUB_LABELS = None
            if CONFIG.macro_hub_labels_enabled:
                print("--> Macro hub labels cache yok/uyumsuz; A* klasik heuristic ile devam edecek.")
        macro_graph = MACRO_ROADMAP["graph"]
        print(
            f"--> Macro-grid hazir: {macro_graph.number_of_nodes()} hucre, "
            f"{macro_graph.number_of_edges()} macro koridor."
        )
    else:
        MACRO_ROADMAP = None
        MACRO_HUB_LABELS = None
    print(f"--> {len(NODES_COORDS)} dugumlu grafik basariyla RAM'e alindi.")


def _runtime_roadmap_settings(terrain_map):
    required = {
        "connection_radius",
        "safe_cruise_ceiling",
        "typical_spacing",
        "z_ceil",
        "z_floor_extra",
    }
    settings = (ROADMAP_METADATA or {}).get("settings", {})
    if required.issubset(settings):
        resolved = dict(settings)
    else:
        legacy_required = {"connection_radius", "num_samples", "z_ceil"}
        resolved = None
    if resolved is None and legacy_required.issubset(settings):
        bounds = (ROADMAP_METADATA or {}).get("terrain_bounds") or [
            terrain_map.utm_left,
            terrain_map.utm_right,
            terrain_map.utm_bottom,
            terrain_map.utm_top,
        ]
        area_m2 = max(abs(bounds[1] - bounds[0]) * abs(bounds[3] - bounds[2]), 1.0)
        filled = dict(settings)
        filled.setdefault("typical_spacing", math.sqrt(area_m2 / max(int(settings["num_samples"]), 1)))
        filled.setdefault("z_floor_extra", max(5.0, terrain_map.clearance_margin))
        filled.setdefault("safe_cruise_ceiling", float(settings["z_ceil"]))
        resolved = filled
    if resolved is None:
        resolved = derive_roadmap_settings(terrain_map, CONFIG)
    if isinstance(terrain_map, GlobalTerrainMosaic):
        # A mosaic deliberately has placeholder aggregate height stats until
        # individual DEM tiles are loaded. Its max_z=0 must never become a
        # 5 m "terrain-safe" LoS bypass threshold at runtime.
        resolved["safe_cruise_ceiling"] = float(resolved["z_ceil"])
        resolved["safe_cruise_ceiling_source"] = "global_mosaic_configured_ceiling"
    return resolved


def _begin_mission_terrain_context(terrain_map):
    """Clear transient per-query terrain state while retaining tile RAM caches."""
    if isinstance(terrain_map, GlobalTerrainMosaic):
        terrain_map.clear_mission_safe_cruise_ceiling()
    else:
        terrain_map.safe_cruise_ceiling = None


def _segment_energy(p1, p2, v_cruise, energy_params):
    """
    EKSİK OLAN FONKSİYON (DÜZELTME): shortcut_path_by_visibility içindeki
    maliyet-farkında bypass karşılaştırması bu fonksiyonu çağırıyordu ama
    dosyada hiçbir yerde tanımlı değildi -> NameError.

    calculate_metrics() içindeki tek-segment enerji formülünün buraya
    taşınmış hali (AYNI birimlerle karşılaştırma yapılabilmesi için
    calculate_metrics ile matematiksel olarak özdeş).
    """
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    dz = p2[2] - p1[2]
    d3d = math.sqrt(dx ** 2 + dy ** 2 + dz ** 2)
    d2d = math.hypot(dx, dy)

    if d3d < 1e-3:
        return 0.0

    t = d3d / v_cruise
    vh = d2d / t if t > 1e-6 else 0.0
    vz = dz / t if t > 1e-6 else 0.0

    ep = energy_params
    p_induced = ep['c_induced'] / max(vh, 0.5)
    p_blade = ep['mass'] * ep['g'] * max(vz, 0.0)
    p_vertical_extra = ep['c_climb_extra'] * (vz ** 2)
    p_parasitic = ep['c_parasitic'] * (vh ** 3)

    return (p_blade + p_induced + p_parasitic + p_vertical_extra) * t


def _find_climb_over_bypass(p_i, p_j, terrain_map, max_altitude=None,
                             climb_margin=15.0, climb_samples=25):
    """
    EKSİK OLAN FONKSİYON (DÜZELTME): shortcut_path_by_visibility'nin
    "tırman-ve-geç" denemesi bu fonksiyonu çağırıyordu ama tanımlı değildi.

    a (p_i) -> c (p_j) düz görüş hattı başarısız olduğunda, araya TEK bir
    "tepe-aşma" noktası (mid) yerleştirip zikzak yapmadan direkt tepenin
    üzerinden geçme seçeneğini dener:
      1) a->c hattının 2D izdüşümü üzerinde zemin profili örneklenir.
      2) Hat üzerindeki EN YÜKSEK zemin noktası (en kritik engel) bulunur.
      3) mid, o yatay konumda, zemin + clearance + climb_margin irtifasına
         yerleştirilir (max_altitude verilmişse bu tavanla sınırlanır).
      4) a->mid ve mid->c için hem çarpışma-serbestliği hem tırmanma/iniş
         açısı (gamma_max) doğrulanır.
    Herhangi bir adımda geçersizse None döner (caller bunu "bu aday olmadı,
    diğerine bak" olarak yorumlar).
    """
    p_i = np.asarray(p_i, dtype=float)
    p_j = np.asarray(p_j, dtype=float)

    horiz_dist = math.hypot(p_j[0] - p_i[0], p_j[1] - p_i[1])
    if horiz_dist < 1e-3:
        return None

    ts = np.linspace(0.0, 1.0, climb_samples)
    best_t = None
    best_ground_z = -float('inf')
    for t in ts:
        x = p_i[0] + t * (p_j[0] - p_i[0])
        y = p_i[1] + t * (p_j[1] - p_i[1])
        ground_z = terrain_map.get_height(x, y)
        if ground_z == float('inf'):
            return None  # harita dışına taşıyor -> güvenilir bypass hesaplanamaz
        if ground_z > best_ground_z:
            best_ground_z = ground_z
            best_t = t

    if best_t is None:
        return None

    mid_x = p_i[0] + best_t * (p_j[0] - p_i[0])
    mid_y = p_i[1] + best_t * (p_j[1] - p_i[1])
    mid_z = best_ground_z + terrain_map.clearance_margin + climb_margin

    if max_altitude is not None:
        mid_z = min(mid_z, max_altitude)

    mid = [float(mid_x), float(mid_y), float(mid_z)]

    if terrain_map.is_colliding(mid[0], mid[1], mid[2]):
        return None
    if not terrain_map.line_of_sight_3d(p_i, np.array(mid)):
        return None
    if not terrain_map.line_of_sight_3d(np.array(mid), p_j):
        return None
    if not terrain_map.check_climb_rate(p_i.tolist(), mid):
        return None
    if not terrain_map.check_climb_rate(mid, p_j.tolist()):
        return None

    return mid


def _fix_steep_segments(path, terrain_map, gamma_margin=0.92, max_expand_factor=3.0):
    """
    EKSIK KONTROL (DUZELTME): shortcut_path_by_visibility'nin "duz deneme"
    asamasi sadece line_of_sight_3d (carpisma) kontrol ediyordu, check_climb_rate
    (gamma_max egim siniri) HIC kontrol edilmiyordu. Ayrica start_coord/goal_coord,
    grafige (PRM) enjekte edilirken build_roadmap.py'deki gamma_max filtresinden
    GECMEMIS oluyor -- o filtre sadece graf-ici kenarlarda uygulaniyordu. Sonuc:
    ozellikle inis/kalkista, dogrudan (duz) bir segment 90 dereceye yakin dik
    olabiliyor ve fillet-arc smoothing bunu duzeltemiyor (duzeltecek bir "kose"
    yok, segmentin KENDISI dik).

    Bu fonksiyon, check_climb_rate'i basaramayan HER ardisik cift (a,b) icin,
    a-b hattinin ortasina ikizkenar-ucgen seklinde bir "yanlama kacis" (dogleg)
    noktasi (c) ekler: a->c->b. Dikey degisim (dz) iki bacaga esit bolunur;
    c, a-b hattina dik yonde, her bacagin yatay mesafesi gamma_max siniri icin
    yeterli olacak kadar uzaklastirilir. Boylece net konum degismez ama
    yaklasma/kalkis kontrollu bir egimle yapilir (dogrudan dusme yerine).

    gamma_margin: gamma_max'in yuzde kacinin KULLANILACAGI (1.0'a cok yakin
                  olursa sinirda ucar; 0.92 gibi bir pay guvenlidir).
    max_expand_factor: collision/gamma testi basarisiz olursa dogleg'i
                  buyutmek icin denenecek maksimum katsayi.
    """
    pts = [list(map(float, p)) for p in path]
    if len(pts) < 2:
        return pts

    gamma_limit = terrain_map.gamma_max * gamma_margin

    guard = 0
    changed = True
    while changed and guard < 6:
        changed = False
        guard += 1
        new_pts = [pts[0]]
        i = 0
        while i < len(pts) - 1:
            a = np.array(pts[i], dtype=float)
            b = np.array(pts[i + 1], dtype=float)

            if terrain_map.check_climb_rate(a.tolist(), b.tolist()):
                new_pts.append(pts[i + 1])
                i += 1
                continue

            dz = b[2] - a[2]
            d2d = math.hypot(b[0] - a[0], b[1] - a[1])
            d_needed = abs(dz) / max(math.tan(gamma_limit), 1e-6)

            half_d2d = d2d / 2.0
            half_needed = d_needed / 2.0
            w = math.sqrt(max(half_needed ** 2 - half_d2d ** 2, 0.0)) * 1.05

            if d2d > 1e-6:
                ux, uy = (b[0] - a[0]) / d2d, (b[1] - a[1]) / d2d
            else:
                ux, uy = 1.0, 0.0  # a ve b tam ust-uste ise keyfi bir yon
            perp = (-uy, ux)

            mid_x = (a[0] + b[0]) / 2.0
            mid_y = (a[1] + b[1]) / 2.0
            mid_z = a[2] + dz / 2.0

            candidate = None
            for sign in (1.0, -1.0):          # once bir yon, olmazsa oteki
                for factor in (1.0, 1.5, 2.0, max_expand_factor):
                    cx = mid_x + perp[0] * w * sign * factor
                    cy = mid_y + perp[1] * w * sign * factor
                    c = [cx, cy, mid_z]

                    if terrain_map.is_colliding(c[0], c[1], c[2]):
                        continue
                    if not terrain_map.line_of_sight_3d(a, np.array(c)):
                        continue
                    if not terrain_map.line_of_sight_3d(np.array(c), b):
                        continue
                    if not terrain_map.check_climb_rate(a.tolist(), c):
                        continue
                    if not terrain_map.check_climb_rate(c, b.tolist()):
                        continue

                    candidate = c
                    break
                if candidate is not None:
                    break

            if candidate is None:
                # Guvenli bir dogleg bulunamadi -- orijinal (dik) segmenti
                # oldugu gibi birak; sessizce gecersiz bir sonuc uretmemek icin
                # burada bir uyari basmak isterseniz ekleyebilirsiniz.
                new_pts.append(pts[i + 1])
                i += 1
            else:
                new_pts.append(candidate)
                new_pts.append(pts[i + 1])
                i += 1
                changed = True

        pts = new_pts

    return pts


def _repair_invalid_segments_with_climb_over(path, terrain_map, max_altitude=None, max_passes=3):
    """Insert climb-over points for invalid LoS/gamma segments when possible."""
    pts = [list(map(float, p)) for p in path]
    if len(pts) < 2:
        return pts

    for _ in range(max_passes):
        changed = False
        repaired = [pts[0]]
        for a, b in zip(pts[:-1], pts[1:]):
            a_arr = np.asarray(a, dtype=float)
            b_arr = np.asarray(b, dtype=float)
            ok = (
                not terrain_map.is_colliding(b[0], b[1], b[2])
                and terrain_map.check_climb_rate(a, b)
                and terrain_map.line_of_sight_3d(a_arr, b_arr)
            )
            if ok:
                repaired.append(b)
                continue

            mid = _find_climb_over_bypass(
                a_arr,
                b_arr,
                terrain_map,
                max_altitude=max_altitude,
                climb_margin=25.0,
                climb_samples=33,
            )
            if mid is None:
                repaired.append(b)
                continue

            repaired.append(mid)
            repaired.append(b)
            changed = True

        pts = repaired
        if not changed:
            break

    return pts


def _shift_endpoint_transition_points(path, terrain_map, gamma_margin=0.88, distance_pad=1.08):
    """
    Kalkis/inis icin ilk/son yuksek irtifa gecisini ana path dogrultusunda
    yatayda kaydirir. Boylece endpoint'e cok yakin bir waypoint yuzunden
    fillet-arc'in kisa ara segmentlerde 90 dereceye benzer gamma uretmesi
    engellenir.
    """
    pts = [list(map(float, p)) for p in path]
    if len(pts) < 3:
        return pts

    gamma_limit = terrain_map.gamma_max * gamma_margin
    min_run = 1.0

    def required_run(dz):
        return max(abs(dz) / max(math.tan(gamma_limit), 1e-6), min_run) * distance_pad

    def unit_from(base, candidates):
        bx, by = base[0], base[1]
        for p in candidates:
            dx = p[0] - bx
            dy = p[1] - by
            d = math.hypot(dx, dy)
            if d > 1e-6:
                return dx / d, dy / d
        return None

    def segment_ok(a, b):
        return (
            not terrain_map.is_colliding(b[0], b[1], b[2])
            and terrain_map.line_of_sight_3d(np.array(a), np.array(b))
            and terrain_map.check_climb_rate(a, b)
        )

    def can_bridge(a, b):
        return (
            terrain_map.line_of_sight_3d(np.array(a), np.array(b))
            and terrain_map.check_climb_rate(a, b)
        )

    # Start ramp: ilk yuksek waypoint'i start'tan rota yonunde uzaklastir.
    if not terrain_map.check_climb_rate(pts[0], pts[1]):
        direction = unit_from(pts[0], pts[1:])
        if direction is not None:
            run = required_run(pts[1][2] - pts[0][2])
            cand = [
                pts[0][0] + direction[0] * run,
                pts[0][1] + direction[1] * run,
                pts[1][2],
            ]
            if segment_ok(pts[0], cand):
                if can_bridge(cand, pts[2]):
                    pts[1] = cand
                elif can_bridge(cand, pts[1]):
                    pts.insert(1, cand)

    # Goal ramp: son yuksek waypoint'i goal'den geriye, gelis dogrultusuna yay.
    if not terrain_map.check_climb_rate(pts[-2], pts[-1]):
        direction = unit_from(pts[-1], reversed(pts[:-1]))
        if direction is not None:
            run = required_run(pts[-2][2] - pts[-1][2])
            cand = [
                pts[-1][0] + direction[0] * run,
                pts[-1][1] + direction[1] * run,
                pts[-2][2],
            ]
            if segment_ok(pts[-1], cand):
                if can_bridge(pts[-3], cand):
                    pts[-2] = cand
                elif can_bridge(pts[-2], cand):
                    pts.insert(len(pts) - 1, cand)

    return pts


def _cleanup_endpoint_hook(path, terrain_map, window=12, min_improvement_m=50.0):
    """Remove small smoothing hooks near the exact start/goal when safe.

    Fillet smoothing can create a short arc near an endpoint and then reconnect
    back to the exact endpoint. If a later/earlier waypoint can safely connect
    directly to the endpoint with a shorter tail, prune the hook.
    """
    pts = [list(map(float, p)) for p in path]
    if len(pts) < 4:
        return pts

    def d2(a, b):
        return math.hypot(float(b[0]) - float(a[0]), float(b[1]) - float(a[1]))

    def path_len(items):
        return sum(d2(a, b) for a, b in zip(items[:-1], items[1:]))

    def can_connect(a, b):
        return (
            terrain_map.check_climb_rate(a, b)
            and terrain_map.line_of_sight_3d(np.asarray(a, dtype=float), np.asarray(b, dtype=float))
        )

    changed = False

    # Goal side: keep the earliest safe point that makes the tail shorter.
    goal = pts[-1]
    best_i = None
    best_gain = 0.0
    first_i = max(0, len(pts) - int(window) - 1)
    for i in range(first_i, len(pts) - 2):
        old_tail = path_len(pts[i:])
        new_tail = d2(pts[i], goal)
        gain = old_tail - new_tail
        if gain > max(float(min_improvement_m), best_gain) and can_connect(pts[i], goal):
            best_i = i
            best_gain = gain
    if best_i is not None:
        removed = len(pts[best_i + 1:-1])
        pts = pts[:best_i + 1] + [goal]
        changed = True
        print(f"--> Endpoint cleanup: hedef tarafinda {removed} waypoint budandi (gain={best_gain:.1f}m).")

    # Start side: symmetric cleanup for a launch hook.
    start = pts[0]
    best_i = None
    best_gain = 0.0
    last_i = min(len(pts) - 1, int(window) + 1)
    for i in range(2, last_i + 1):
        old_head = path_len(pts[:i + 1])
        new_head = d2(start, pts[i])
        gain = old_head - new_head
        if gain > max(float(min_improvement_m), best_gain) and can_connect(start, pts[i]):
            best_i = i
            best_gain = gain
    if best_i is not None:
        removed = len(pts[1:best_i])
        pts = [start] + pts[best_i:]
        changed = True
        print(f"--> Endpoint cleanup: baslangic tarafinda {removed} waypoint budandi (gain={best_gain:.1f}m).")

    return pts if changed else path


def shortcut_path_by_visibility(waypoints, terrain_map, max_altitude=None,
                                 climb_margin=15.0, climb_samples=25, max_passes=6,
                                 v_cruise=None, energy_params=None, climb_cost_margin=0.9,
                                 enable_climb_over=True):
    """
    RDP epsilon-tabanlı bir geometrik sadeleştirmedir -- bir ara nokta, a->c
    doğrusundan epsilon'dan DAHA AZ sapıyorsa silinir. Ama a->b->c gibi bir
    durumda b, a->c doğrusundan uzakta (epsilon'un üzerinde) olsa BİLE, a'dan
    c'ye direkt bir görüş hattı varsa -- yani aradaki "viraj" arazi açısından
    gereksizse -- RDP bunu YAKALAYAMAZ, çünkü o sadece mesafeye bakar,
    ulaşılabilirliğe değil.

    Bu fonksiyon iki aşamalı çalışır:
      1) DÜZ deneme: a noktasından başlayıp, MEVCUT irtifalarla hâlâ doğrudan
         (engelsiz) görülebilen EN UZAK noktayı bulur, aradaki her şeyi atlar.
         Bu asama irtifa profilini DEGISTIRMEDIGI icin (ayni z'lerle calisir)
         her zaman guvenli/notr kabul edilir, maliyet kontrolu gerekmez.
      2) TIRMAN-VE-GEÇ denemesi: düz deneme başarısız olduğunda, a->c hattının
         üzerinde tek bir tepe-aşma noktası ekleyerek zikzak yerine "düz gidip
         tepenin üzerinden geçme" seçeneğini dener.

         ÖNEMLİ (DÜZELTME): Bu deneme eskiden SADECE geometrik olarak mümkün mü
         diye bakıyordu -- "line_of_sight açık mı" yeterliydi. Ama IBIT* zaten
         turn-penalty ve cruise-altitude örneklemesiyle ENERJİ-optimal bir rota
         bulmuş olabilir; salt geometrik bir bypass bunu görmeden ezip geçip,
         çok daha PAHALI (dik tırmanma enerjisi yüksek) bir "çadır" şekli ile
         değiştirebiliyordu -- ki tam olarak bildirdiğiniz "direkt dağın üstünden
         geçiriyor" sorunu buydu. Artık bypass, orijinal alt-yolun (pts[i..j])
         TOPLAM enerji maliyeti ile karşılaştırılıyor (bkz. _segment_energy) ve
         sadece GERÇEKTEN daha ucuzsa (climb_cost_margin ile pay bırakılarak)
         kabul ediliyor. v_cruise/energy_params verilmezse eski (maliyet
         kontrolsüz) davranışa düşer -- geriye dönük uyumluluk için.
      Her iki deneme de FARTHEST-FIRST (sondan başa) tarandığı için, hangisi
      daha fazla ara noktayı elemine ediyorsa o kazanır (climb icin artik ayrica
      maliyet sarti da saglanmis olmali).

    NOT (max_passes): Görünürlük ilişkisi engebeli arazide "geçişli" değildir
    (a, c'yi görebiliyor diye a, c ile b arasındaki HER noktayı görebilir
    demek değildir); bu yüzden tek geçişlik greedy taramada bazı zikzaklar
    yeniden ortaya çıkabilir (yeni komşuluklar yeni kısayol firsatlari acar).
    Bu yuzden sonuc bir onceki gecisle AYNI kalana kadar (ya da max_passes'e
    ulasana kadar) tekrar tekrar calistirilir.

    waypoints: [[x, y, z], ...] listesi
    terrain_map: terrain_map.line_of_sight_3d / get_height / clearance_margin
                 sağlayan nesne. Bu ZORUNLUDUR -- line-of-sight kontrolü
                 olmadan bu fonksiyon güvenli değildir.
    max_altitude: verilirse, tırman-ve-geç ara noktası bu tavanı aşamaz.
    climb_margin: tırman-ve-geç ara noktasında zemin+clearance'ın üzerine
                  eklenen ek pay (metre) -- tam sınırda ucmasin diye.
    climb_samples: a->c hattı üzerinde zemin profilini örneklemek için
                   kullanılan nokta sayısı.
    v_cruise, energy_params: verilirse climb-over bypass'i maliyet-farkinda
                  hale getirir (bkz. yukarida). CONFIG['v_cruise'] ve
                  CONFIG['energy_params'] ile cagirilmasi ONERILIR.
    climb_cost_margin: bypass'in kabul edilmesi icin orijinal alt-yol
                  maliyetinin en fazla bu oranina esit olmasi gerekir
                  (orn. 0.9 -> bypass, orijinalden en az %10 ucuz olmali).
                  1.0'a yakin degerler bypass'i daha kolay kabul eder.
    """
    cost_aware = (v_cruise is not None) and (energy_params is not None)

    def _original_subpath_cost(pts, i, j):
        return sum(_segment_energy(pts[k], pts[k + 1], v_cruise, energy_params) for k in range(i, j))

    def _single_pass(pts):
        n = len(pts)
        if n < 3:
            return pts, False

        result = [pts[0]]
        i = 0
        changed = False

        while i < n - 1:
            p_i = np.array(pts[i])

            # 1) Duz deneme: en uzak gorulebilen VE gamma sinirini saglayan nokta.
            #    Line-of-sight tek basina yeterli degil; ayni x-y uzerindeki dik
            #    inis/cikislar burada sessizce secilmemeli.
            farthest_flat = i + 1
            lo, hi = i + 1, n - 1
            farthest_flat = i + 1
            while lo <= hi:
                mid = (lo + hi) // 2
                if (terrain_map.line_of_sight_3d(p_i, np.array(pts[mid]))
                        and terrain_map.check_climb_rate(pts[i], pts[mid])):
                    farthest_flat = mid
                    lo = mid + 1
                else:
                    hi = mid - 1

            # 2) Tirman-ve-gec denemesi: farthest_flat'in OTESINDEKI adaylari
            #    FARTHEST-FIRST dener; her adayda hem geometrik gecerlilik hem
            #    (varsa) maliyet ustunlugu aranir. Ilk basarili aday kabul edilir.
            farthest_climb = None
            climb_mid = None
            if enable_climb_over:
                for j in range(n - 1, farthest_flat, -1):
                    mid = _find_climb_over_bypass(
                        pts[i], pts[j], terrain_map,
                        max_altitude=max_altitude,
                        climb_margin=climb_margin,
                        climb_samples=climb_samples,
                    )
                    if mid is None:
                        continue

                    if cost_aware:
                        cost_bypass = (_segment_energy(pts[i], mid, v_cruise, energy_params)
                                        + _segment_energy(mid, pts[j], v_cruise, energy_params))
                        cost_original = _original_subpath_cost(pts, i, j)
                        if cost_bypass > cost_original * climb_cost_margin:
                            # Bu aday geometrik olarak mumkun ama enerji acisindan
                            # orijinal (IBIT*'in zaten buldugu) yoldan daha ucuz DEGIL
                            # -> reddet, daha yakin (dolayisiyla belki daha ucuz) bir
                            # aday icin aramaya devam et.
                            continue

                    farthest_climb = j
                    climb_mid = mid
                    break

            if farthest_climb is not None:
                result.append(climb_mid)
                result.append(pts[farthest_climb])
                if farthest_climb > i + 1:
                    changed = True
                i = farthest_climb
            else:
                result.append(pts[farthest_flat])
                if farthest_flat > i + 1:
                    changed = True
                i = farthest_flat

        return result, changed

    pts = [list(map(float, p)) for p in waypoints]
    if len(pts) < 3 or terrain_map is None:
        return pts

    for _ in range(max_passes):
        pts, changed = _single_pass(pts)
        if not changed:
            break

    return pts


def calculate_metrics(path, v_cruise, ep):
    """Mevcut pipeline'ınızdaki 3D metrik ve enerji hesaplama fonksiyonu."""
    if not path or len(path) < 2:
        return {'segments': 0, 'length_3d': float('inf'), 'length_2d': float('inf'), 'energy': float('inf')}

    length_3d, length_2d, energy = 0.0, 0.0, 0.0
    for a, b in zip(path[:-1], path[1:]):
        dx, dy, dz = b[0]-a[0], b[1]-a[1], b[2]-a[2]
        d3d = math.sqrt(dx**2 + dy**2 + dz**2)
        d2d = math.hypot(dx, dy)

        length_3d += d3d
        length_2d += d2d

        if d3d > 1e-3:
            t = d3d / v_cruise
            vh = d2d / t if t > 1e-6 else 0.0
            vz = dz / t if t > 1e-6 else 0.0

            p_induced = ep['c_induced'] / max(vh, 0.5)
            p_blade = ep['mass'] * ep['g'] * max(vz, 0.0)
            p_vertical_extra = ep['c_climb_extra'] * (vz ** 2)
            p_parasitic = ep['c_parasitic'] * (vh ** 3)

            energy += (p_blade + p_induced + p_parasitic + p_vertical_extra) * t

    return {'segments': len(path) - 1, 'length_3d': length_3d, 'length_2d': length_2d, 'energy': energy}


def inspect_path_against_terrain(path, terrain_map, max_examples=10):
    """Return compact, serializable safety diagnostics for a candidate path."""
    examples = []
    counts = {
        "point": 0,
        "segment": 0,
        "gamma": 0,
        "ceiling_breach": 0,
    }

    for idx, p in enumerate(path):
        if terrain_map.altitude_ceiling is not None and p[2] > terrain_map.altitude_ceiling:
            counts["ceiling_breach"] += 1
            if len(examples) < max_examples:
                examples.append(("ceiling_breach", idx, [float(p[0]), float(p[1]), float(p[2])]))
        elif terrain_map.is_colliding(p[0], p[1], p[2]):
            counts["point"] += 1
            if len(examples) < max_examples:
                examples.append(("point", idx, [float(p[0]), float(p[1]), float(p[2])]))

    for idx, (a, b) in enumerate(zip(path[:-1], path[1:])):
        if not terrain_map.line_of_sight_3d(np.array(a), np.array(b)):
            counts["segment"] += 1
            if len(examples) < max_examples:
                examples.append((
                    "segment",
                    idx,
                    (
                        [float(a[0]), float(a[1]), float(a[2])],
                        [float(b[0]), float(b[1]), float(b[2])],
                    ),
                ))
        if not terrain_map.check_climb_rate(a, b):
            dx = b[0] - a[0]
            dy = b[1] - a[1]
            dz = b[2] - a[2]
            d2d = math.hypot(dx, dy)
            gamma_deg = 90.0 if d2d < 1e-6 else math.degrees(math.atan2(abs(dz), d2d))
            counts["gamma"] += 1
            if len(examples) < max_examples:
                examples.append((
                    "gamma",
                    idx,
                    {
                        "gamma_deg": float(gamma_deg),
                        "segment": (
                            [float(a[0]), float(a[1]), float(a[2])],
                            [float(b[0]), float(b[1]), float(b[2])],
                        ),
                    },
                ))

    problem_count = int(sum(counts.values()))
    return {
        "ok": problem_count == 0,
        "problem_count": problem_count,
        "counts": counts,
        "examples": examples,
        "waypoints": int(len(path)),
    }


def validate_path_against_terrain(path, terrain_map, label=""):
    """Nihai yolun arazi güvenliğini denetleyen son güvenlik katmanı."""
    problems = []
    for idx, p in enumerate(path):
        # Tavan asimini ayri etiketle raporla (is_colliding zaten bunu da
        # yakaliyor, ama "zemine carpiyor" ile "tavani asiyor" ayni etikette
        # gorununce sebebi anlamak zorlasir).
        if terrain_map.altitude_ceiling is not None and p[2] > terrain_map.altitude_ceiling:
            problems.append(('ceiling_breach', idx, p))
        elif terrain_map.is_colliding(p[0], p[1], p[2]):
            problems.append(('point', idx, p))
    for idx, (a, b) in enumerate(zip(path[:-1], path[1:])):
        if not terrain_map.line_of_sight_3d(np.array(a), np.array(b)):
            problems.append(('segment', idx, (a, b)))
        if not terrain_map.check_climb_rate(a, b):
            dx = b[0] - a[0]
            dy = b[1] - a[1]
            dz = b[2] - a[2]
            d2d = math.hypot(dx, dy)
            gamma_deg = 90.0 if d2d < 1e-6 else math.degrees(math.atan2(abs(dz), d2d))
            problems.append(('gamma', idx, {'gamma_deg': gamma_deg, 'segment': (a, b)}))

    if problems:
        print(f"\n[UYARI] {label} yol doğrulaması BAŞARISIZ: {len(problems)} sorun bulundu!")
        for kind, idx, data in problems[:10]:
            print(f"   - {kind} #{idx}: {data}")
    else:
        print(f"[OK] {label} yol doğrulaması geçti: çarpışma yok, tavan aşımı yok.")
    return len(problems) == 0


def build_start_goal(terrain_map):
    pay_x = (terrain_map.utm_right - terrain_map.utm_left) * 0.15
    pay_y = (terrain_map.utm_top - terrain_map.utm_bottom) * 0.15

    sx = terrain_map.utm_left + pay_x
    sy = terrain_map.utm_bottom + pay_y
    sz = terrain_map.get_height(sx, sy) + terrain_map.clearance_margin + 2.0

    gx = terrain_map.utm_right - pay_x
    gy = terrain_map.utm_top - pay_y
    gz = terrain_map.get_height(gx, gy) + terrain_map.clearance_margin + 15.0

    ceiling = terrain_map.altitude_ceiling
    if ceiling is not None:
        if sz > ceiling:
            print(f"!!! UYARI: Başlangıç irtifası ({sz:.1f}m) tavanı ({ceiling:.1f}m) aşıyor -> kırpılıyor.")
            sz = ceiling
        if gz > ceiling:
            print(f"!!! UYARI: Hedef irtifası ({gz:.1f}m) tavanı ({ceiling:.1f}m) aşıyor -> kırpılıyor.")
            gz = ceiling

    return [sx, sy, sz], [gx, gy, gz]


def _node_coord(node_id, start_coord=None, goal_coord=None):
    if node_id == VIRTUAL_START_NODE:
        return start_coord
    if node_id == VIRTUAL_GOAL_NODE:
        return goal_coord
    if node_id in TEMP_VIRTUAL_COORDS:
        return TEMP_VIRTUAL_COORDS[node_id]
    return NODES_COORDS[int(node_id)]


def _energy_lower_bound_heuristic(node_id, target_id, start_coord, goal_coord):
    a = _node_coord(node_id, start_coord, goal_coord)
    b = _node_coord(target_id, start_coord, goal_coord)
    if a is None or b is None:
        return 0.0

    dx = b[0] - a[0]
    dy = b[1] - a[1]
    dz = b[2] - a[2]
    d3d = math.sqrt(dx * dx + dy * dy + dz * dz)
    if d3d < 1e-6:
        return 0.0

    d2d = math.hypot(dx, dy)
    t = d3d / CONFIG.v_cruise
    vh = d2d / t if t > 1e-9 else 0.0
    p_induced_min = CONFIG.energy_c_induced / max(vh, 0.5)
    return p_induced_min * t


def _node_macro_cell(node_id, start_coord, goal_coord, macro_context=None):
    if MACRO_ROADMAP is None:
        return None
    if macro_context is None:
        macro_context = {}
    if node_id == VIRTUAL_START_NODE:
        return macro_context.get("start_cell")
    if node_id == VIRTUAL_GOAL_NODE:
        return macro_context.get("goal_cell")

    node_to_cell = MACRO_ROADMAP.get("node_to_cell") or []
    if isinstance(node_id, (int, np.integer)):
        node_id = int(node_id)
        if 0 <= node_id < len(node_to_cell):
            return node_to_cell[node_id]

    coord = _node_coord(node_id, start_coord, goal_coord)
    if coord is None:
        return None
    cell = macro_cell_for_coord(MACRO_ROADMAP, coord)
    if cell in MACRO_ROADMAP["graph"]:
        return cell
    return None


def _combined_astar_heuristic(node_id, target_id, start_coord, goal_coord, macro_context=None):
    energy_lb = _energy_lower_bound_heuristic(node_id, target_id, start_coord, goal_coord)
    if not CONFIG.macro_hub_labels_enabled or MACRO_HUB_LABELS is None:
        return energy_lb

    source_cell = _node_macro_cell(node_id, start_coord, goal_coord, macro_context)
    target_cell = _node_macro_cell(target_id, start_coord, goal_coord, macro_context)
    hub_lb = macro_hub_lower_bound(MACRO_HUB_LABELS, source_cell, target_cell)
    return max(energy_lb, hub_lb)


def _query_spatial_node_ids(coord, k, spatial_index=None, index_node_ids=None):
    if spatial_index is None:
        spatial_index = SPATIAL_INDEX
    _, candidate_ids = spatial_index.query(coord, k=k)
    candidate_ids = np.atleast_1d(candidate_ids)
    if index_node_ids is None:
        return [int(node_id) for node_id in candidate_ids]
    return [int(index_node_ids[int(local_id)]) for local_id in candidate_ids]


def _connect_virtual_endpoint(
    graph,
    virtual_node,
    coord,
    candidate_ids,
    terrain_map,
    checked_ids=None,
    early_exit_edges=None,
    stats=None,
):
    added = 0
    graph.add_node(virtual_node)
    if checked_ids is None:
        checked_ids = set()
    if stats is None:
        stats = {}
    stats.setdefault("candidates_seen", 0)
    stats.setdefault("candidates_checked", 0)
    stats.setdefault("climb_rejected", 0)
    stats.setdefault("los_checked", 0)
    stats.setdefault("los_rejected", 0)
    stats.setdefault("restricted_rejected", 0)
    stats.setdefault("accepted", 0)
    stats.setdefault("early_exit", False)
    for node_id in np.atleast_1d(candidate_ids):
        stats["candidates_seen"] += 1
        if early_exit_edges is not None and graph.degree(virtual_node) >= int(early_exit_edges):
            stats["early_exit"] = True
            break
        node_id = int(node_id)
        if node_id in checked_ids:
            continue
        checked_ids.add(node_id)
        stats["candidates_checked"] += 1
        node_coord = NODES_COORDS[node_id]
        if not terrain_map.check_climb_rate(coord, node_coord):
            stats["climb_rejected"] += 1
            continue
        if runtime_restricted_segment_intersects(coord, node_coord):
            stats["restricted_rejected"] += 1
            continue
        stats["los_checked"] += 1
        if not terrain_map.line_of_sight_3d(np.array(coord), np.array(node_coord)):
            stats["los_rejected"] += 1
            continue
        graph.add_edge(
            virtual_node,
            node_id,
            weight=_segment_energy(coord, node_coord, CONFIG.v_cruise, CONFIG.energy_params),
        )
        added += 1
        stats["accepted"] += 1
    return added


def _endpoint_candidate_counts(total_nodes):
    total_nodes = max(0, int(total_nodes))
    if total_nodes <= 0:
        return []

    initial = max(1, int(getattr(CONFIG, "endpoint_connection_initial_candidates", 48)))
    configured_max = getattr(CONFIG, "endpoint_connection_max_candidates", None)
    if configured_max is None:
        max_candidates = max(initial, int(CONFIG.roadmap_max_neighbors) * 2)
    else:
        max_candidates = max(initial, int(configured_max))
    max_candidates = min(max_candidates, total_nodes)

    counts = []
    k = min(initial, total_nodes)
    while k < max_candidates:
        counts.append(k)
        k = min(k * 2, max_candidates)
    counts.append(max_candidates)
    return sorted(set(int(value) for value in counts if value > 0))


def _add_checked_edge(graph, a_id, a_coord, b_id, b_coord, terrain_map):
    if not terrain_map.check_climb_rate(a_coord, b_coord):
        return False
    if not terrain_map.line_of_sight_3d(np.array(a_coord), np.array(b_coord)):
        return False
    graph.add_edge(
        a_id,
        b_id,
        weight=_segment_energy(a_coord, b_coord, CONFIG.v_cruise, CONFIG.energy_params),
    )
    return True


def _local_endpoint_bridge(
    graph,
    virtual_node,
    coord,
    terrain_map,
    label,
    spatial_index=None,
    index_node_ids=None,
):
    settings = _runtime_roadmap_settings(terrain_map)
    ceiling = terrain_map.altitude_ceiling
    if ceiling is None:
        ceiling = settings["z_ceil"]
    max_z = min(float(ceiling) - 1.0, float(settings["safe_cruise_ceiling"]) - 1.0)
    if max_z <= coord[2] + 1.0:
        print(f"!!! {label}: lokal kopru icin irtifa payi yok.")
        return 0, 0

    tan_gamma = math.tan(terrain_map.gamma_max * 0.82)
    spacing = max(2000.0, settings["typical_spacing"] * 0.45)
    ring_distances = [
        spacing * factor for factor in (0.6, 1.0, 1.6, 2.6, 4.2, 6.8, 10.5, 15.0)
    ]
    ring_distances = [d for d in ring_distances if d <= max(settings["connection_radius"] * 4.0, 120000.0)]
    directions = 24
    local_nodes = []

    for ring_idx, dist in enumerate(ring_distances):
        for dir_idx in range(directions):
            angle = 2.0 * math.pi * dir_idx / directions
            x = coord[0] + math.cos(angle) * dist
            y = coord[1] + math.sin(angle) * dist
            if not (terrain_map.utm_left <= x <= terrain_map.utm_right
                    and terrain_map.utm_bottom <= y <= terrain_map.utm_top):
                continue

            ground = terrain_map.get_height(x, y)
            if ground == float("inf") or np.isnan(ground):
                continue

            terrain_follow_z = ground + terrain_map.clearance_margin + 25.0
            climb_limited_z = coord[2] + tan_gamma * dist
            z = min(max_z, max(terrain_follow_z, climb_limited_z))
            node_coord = [float(x), float(y), float(z)]
            if terrain_map.is_colliding(*node_coord):
                continue

            node_id = f"{virtual_node}_bridge_{ring_idx}_{dir_idx}"
            TEMP_VIRTUAL_COORDS[node_id] = node_coord
            graph.add_node(node_id, coords=node_coord)
            local_nodes.append((node_id, node_coord))

    if not local_nodes:
        print(f"!!! {label}: lokal kopru icin guvenli gecici dugum uretilemedi.")
        return 0, 0

    endpoint_edges = 0
    for node_id, node_coord in local_nodes:
        if _add_checked_edge(graph, virtual_node, coord, node_id, node_coord, terrain_map):
            endpoint_edges += 1

    local_coords = np.array([node_coord for _, node_coord in local_nodes], dtype=float)
    local_index = KDTree(local_coords)
    local_neighbor_count = min(12, len(local_nodes))
    local_edges = 0
    for i, (node_id, node_coord) in enumerate(local_nodes):
        _, neighbor_ids = local_index.query(node_coord, k=local_neighbor_count)
        for j in np.atleast_1d(neighbor_ids):
            if j <= i:
                continue
            other_id, other_coord = local_nodes[j]
            if _add_checked_edge(graph, node_id, node_coord, other_id, other_coord, terrain_map):
                local_edges += 1

    roadmap_edges = 0
    existing_total = len(index_node_ids) if index_node_ids is not None else len(NODES_COORDS)
    existing_k = min(160, existing_total)
    max_existing_dist = max(settings["connection_radius"] * 2.5, spacing * 4.0)
    for node_id, node_coord in local_nodes:
        active_index = spatial_index or SPATIAL_INDEX
        dists, candidate_ids = active_index.query(node_coord, k=existing_k)
        for dist, candidate_id in zip(np.atleast_1d(dists), np.atleast_1d(candidate_ids)):
            if dist > max_existing_dist:
                continue
            if index_node_ids is not None:
                candidate_id = int(index_node_ids[int(candidate_id)])
            else:
                candidate_id = int(candidate_id)
            if not graph.has_node(candidate_id):
                continue
            candidate_coord = NODES_COORDS[candidate_id]
            if _add_checked_edge(graph, node_id, node_coord, candidate_id, candidate_coord, terrain_map):
                roadmap_edges += 1
                if roadmap_edges >= 32:
                    break
        if roadmap_edges >= 32:
            break

    print(
        f"--> {label}: lokal kopru {len(local_nodes)} dugum, "
        f"endpoint={endpoint_edges}, lokal={local_edges}, roadmap={roadmap_edges} kenar."
    )
    if endpoint_edges > 0 and roadmap_edges > 0:
        return graph.degree(virtual_node), len(local_nodes)
    return 0, len(local_nodes)


def _connect_virtual_endpoint_adaptive(
    graph,
    virtual_node,
    coord,
    terrain_map,
    label,
    spatial_index=None,
    index_node_ids=None,
    stats=None,
):
    checked_ids = set()
    total_nodes = len(index_node_ids) if index_node_ids is not None else len(NODES_COORDS)
    last_k = 0
    min_edges = max(1, int(getattr(CONFIG, "endpoint_connection_min_edges", 1)))
    early_exit_edges = getattr(CONFIG, "endpoint_connection_early_exit_edges", None)
    if early_exit_edges is not None:
        early_exit_edges = max(min_edges, int(early_exit_edges))
    if stats is None:
        stats = {}
    for k in _endpoint_candidate_counts(total_nodes):
        last_k = k
        candidate_ids = _query_spatial_node_ids(coord, k, spatial_index, index_node_ids)
        _connect_virtual_endpoint(
            graph,
            virtual_node,
            coord,
            candidate_ids,
            terrain_map,
            checked_ids,
            early_exit_edges=early_exit_edges,
            stats=stats,
        )
        edge_count = graph.degree(virtual_node)
        if edge_count >= min_edges:
            stats["final_candidate_batch"] = int(k)
            stats["final_edges"] = int(edge_count)
            print(f"--> {label}: {edge_count} sanal baglanti bulundu (k={k}).")
            return edge_count, k
        if edge_count > 0:
            print(
                f"--> {label}: {edge_count} sanal baglanti bulundu (k={k}); "
                f"min={min_edges} icin aday genisletiliyor."
            )

    existing_edges = graph.degree(virtual_node)
    if existing_edges > 0:
        stats["final_candidate_batch"] = int(last_k)
        stats["final_edges"] = int(existing_edges)
        print(
            f"--> {label}: {existing_edges} sanal baglanti ile devam ediliyor "
            f"(k={last_k}, min={min_edges} saglanamadi)."
        )
        return existing_edges, last_k

    print(f"!!! {label}: {last_k} aday icinde sanal baglanti bulunamadi.")
    bridge_edges, bridge_nodes = _local_endpoint_bridge(
        graph,
        virtual_node,
        coord,
        terrain_map,
        label,
        spatial_index=spatial_index,
        index_node_ids=index_node_ids,
    )
    if bridge_edges > 0:
        stats["used_bridge"] = True
        stats["final_edges"] = int(bridge_edges)
        return bridge_edges, f"bridge:{bridge_nodes}"
    stats["final_candidate_batch"] = int(last_k)
    stats["final_edges"] = 0
    return 0, last_k


def _hierarchical_search_context(start_coord, goal_coord, radius_cells=None):
    if not CONFIG.hierarchical_planning_enabled or MACRO_ROADMAP is None:
        return GLOBAL_GRAPH, None, None, "tam PRM graf", {}

    node_to_cell = MACRO_ROADMAP.get("node_to_cell")
    start_cell = nearest_macro_cell(
        start_coord,
        SPATIAL_INDEX,
        node_to_cell,
        max_candidates=CONFIG.macro_nearest_cell_candidates,
    )
    goal_cell = nearest_macro_cell(
        goal_coord,
        SPATIAL_INDEX,
        node_to_cell,
        max_candidates=CONFIG.macro_nearest_cell_candidates,
    )
    macro_path = macro_astar_path(MACRO_ROADMAP, start_cell, goal_cell)
    if not macro_path:
        print("--> Macro rota bulunamadi; tam PRM graf ile devam ediliyor.")
        return GLOBAL_GRAPH, None, None, "tam PRM graf", {
            "start_cell": start_cell,
            "goal_cell": goal_cell,
        }

    if radius_cells is None:
        radius_cells = CONFIG.macro_corridor_radius_cells
    radius_cells = max(0, int(radius_cells))

    corridor_ids, corridor_cells = corridor_node_ids(
        MACRO_ROADMAP,
        macro_path,
        radius_cells,
    )
    corridor_ids = sorted(int(node_id) for node_id in corridor_ids if GLOBAL_GRAPH.has_node(int(node_id)))
    if len(corridor_ids) < 2:
        print("--> Macro koridor cok seyrek; tam PRM graf ile devam ediliyor.")
        return GLOBAL_GRAPH, None, None, "tam PRM graf", {
            "start_cell": start_cell,
            "goal_cell": goal_cell,
        }

    local_coords = np.asarray([NODES_COORDS[node_id] for node_id in corridor_ids], dtype=float)
    local_index = KDTree(local_coords)

    print(
        f"--> Macro rota: {len(macro_path)} hucre | "
        f"radius={radius_cells}, koridor: {len(corridor_cells)} hucre, "
        f"{len(corridor_ids)}/{GLOBAL_GRAPH.number_of_nodes()} PRM dugumu."
    )
    return GLOBAL_GRAPH, local_index, np.asarray(corridor_ids, dtype=int), "macro-koridor PRM graf", {
        "start_cell": start_cell,
        "goal_cell": goal_cell,
        "allowed_node_ids": set(corridor_ids),
        "corridor_radius_cells": radius_cells,
    }


def _attempt_graph_astar(
    graph,
    start_coord,
    goal_coord,
    terrain_map,
    label,
    spatial_index=None,
    index_node_ids=None,
    macro_context=None,
):
    start_edges = goal_edges = 0
    start_k = goal_k = 0
    raw_graph_path_ids = None
    allowed_node_ids = None if macro_context is None else macro_context.get("allowed_node_ids")
    if CONFIG.macro_hub_labels_enabled and MACRO_HUB_LABELS is not None:
        heuristic_fn = lambda a, b: _combined_astar_heuristic(
            a,
            b,
            start_coord,
            goal_coord,
            macro_context,
        )
    else:
        heuristic_fn = lambda a, b: _energy_lower_bound_heuristic(a, b, start_coord, goal_coord)

    def node_allowed(node_id):
        if allowed_node_ids is None:
            return True
        return (
            node_id in allowed_node_ids
            or node_id in (VIRTUAL_START_NODE, VIRTUAL_GOAL_NODE)
            or node_id in TEMP_VIRTUAL_COORDS
        )

    def corridor_weight(u, v, data):
        if not node_allowed(u) or not node_allowed(v):
            return None
        return data.get("weight", 1.0)

    try:
        t_endpoint = time.perf_counter()
        start_endpoint_stats = {}
        goal_endpoint_stats = {}
        start_edges, start_k = _connect_virtual_endpoint_adaptive(
            graph,
            VIRTUAL_START_NODE,
            start_coord,
            terrain_map,
            f"Baslangic ({label})",
            spatial_index=spatial_index,
            index_node_ids=index_node_ids,
            stats=start_endpoint_stats,
        )
        goal_edges, goal_k = _connect_virtual_endpoint_adaptive(
            graph,
            VIRTUAL_GOAL_NODE,
            goal_coord,
            terrain_map,
            f"Hedef ({label})",
            spatial_index=spatial_index,
            index_node_ids=index_node_ids,
            stats=goal_endpoint_stats,
        )
        _profile_add("endpoint_connect_s", time.perf_counter() - t_endpoint)
        for prefix, stats in (("endpoint_start", start_endpoint_stats), ("endpoint_goal", goal_endpoint_stats)):
            for key, value in stats.items():
                if isinstance(value, bool):
                    LAST_QUERY_PROFILE[f"{prefix}_{key}"] = float(value)
                elif isinstance(value, (int, float)):
                    LAST_QUERY_PROFILE[f"{prefix}_{key}"] = float(value)

        if start_edges > 0 and goal_edges > 0:
            try:
                backend = getattr(CONFIG, "global_query_backend", "networkx_astar")
                can_use_array = (
                    backend in ("array_astar", "array_dijkstra")
                    and GLOBAL_ARRAY_GRAPH is not None
                    and graph is GLOBAL_GRAPH
                )
                if can_use_array:
                    start_edge_list = [
                        (int(nbr), float(graph[VIRTUAL_START_NODE][nbr].get("weight", 1.0)))
                        for nbr in graph.neighbors(VIRTUAL_START_NODE)
                        if isinstance(nbr, (int, np.integer))
                    ]
                    goal_edge_list = [
                        (int(nbr), float(graph[VIRTUAL_GOAL_NODE][nbr].get("weight", 1.0)))
                        for nbr in graph.neighbors(VIRTUAL_GOAL_NODE)
                        if isinstance(nbr, (int, np.integer))
                    ]
                    t_search = time.perf_counter()
                    if backend == "array_astar":
                        raw_graph_path_ids, array_path_cost = GLOBAL_ARRAY_GRAPH.astar(
                            start_edge_list,
                            goal_edge_list,
                            goal_coord,
                            allowed_ids=allowed_node_ids,
                            blocked_nodes=GLOBAL_BLOCKED_NODES,
                            blocked_edges=GLOBAL_BLOCKED_EDGES,
                            goal_cell=None if macro_context is None else macro_context.get("goal_cell"),
                        )
                    else:
                        raw_graph_path_ids, array_path_cost = GLOBAL_ARRAY_GRAPH.dijkstra(
                            start_edge_list,
                            goal_edge_list,
                            allowed_ids=allowed_node_ids,
                            blocked_nodes=GLOBAL_BLOCKED_NODES,
                            blocked_edges=GLOBAL_BLOCKED_EDGES,
                        )
                    elapsed_search = time.perf_counter() - t_search
                    _profile_add("graph_search_s", elapsed_search)
                    LAST_QUERY_PROFILE["array_path_cost"] = float(array_path_cost)
                    for key, value in GLOBAL_ARRAY_GRAPH.get_last_stats().items():
                        if isinstance(value, (int, float)) and value is not None:
                            LAST_QUERY_PROFILE[f"array_{key}"] = float(value)
                    if backend == "array_astar":
                        _profile_add("array_astar_search_s", elapsed_search)
                    else:
                        _profile_add("array_graph_search_s", elapsed_search)
                if raw_graph_path_ids is None:
                    t_search = time.perf_counter()
                    raw_graph_path_ids = nx.astar_path(
                        graph,
                        VIRTUAL_START_NODE,
                        VIRTUAL_GOAL_NODE,
                        heuristic=heuristic_fn,
                        weight=corridor_weight if allowed_node_ids is not None else "weight",
                    )
                    elapsed_search = time.perf_counter() - t_search
                    _profile_add("graph_search_s", elapsed_search)
                    _profile_add("networkx_graph_search_s", elapsed_search)
                    raw_graph_path_ids = [
                        node_id for node_id in raw_graph_path_ids
                        if node_id not in (VIRTUAL_START_NODE, VIRTUAL_GOAL_NODE)
                    ]
            except nx.NetworkXNoPath:
                raw_graph_path_ids = None
    finally:
        graph.remove_nodes_from(
            [VIRTUAL_START_NODE, VIRTUAL_GOAL_NODE, *list(TEMP_VIRTUAL_COORDS.keys())]
        )

    status = {
        "start_edges": start_edges,
        "start_k": start_k,
        "goal_edges": goal_edges,
        "goal_k": goal_k,
    }
    return raw_graph_path_ids, status


def _invalidate_bad_raw_graph_items(raw_graph_path_ids, start_coord, goal_coord, terrain_map):
    """Remove invalid nodes/edges discovered on a returned global raw graph path."""
    global GLOBAL_BLOCKED_NODES, GLOBAL_BLOCKED_EDGES
    if GLOBAL_GRAPH is None or raw_graph_path_ids is None:
        return {"nodes": 0, "edges": 0}

    ids = [int(node_id) for node_id in raw_graph_path_ids if isinstance(node_id, (int, np.integer))]
    removed_nodes = 0
    removed_edges = 0

    for node_id in ids:
        if node_id in GLOBAL_BLOCKED_NODES:
            continue
        coord = NODES_COORDS[node_id]
        if terrain_map.is_colliding(coord[0], coord[1], coord[2]):
            GLOBAL_BLOCKED_NODES.add(node_id)
            removed_nodes += 1

    # Re-check remaining graph edges. Endpoint virtual edges are rebuilt on retry,
    # so for a bad start/goal transition we remove the adjacent graph node instead.
    raw_points = [start_coord] + [_node_coord(node_id, start_coord, goal_coord) for node_id in ids] + [goal_coord]
    raw_ids = [None] + ids + [None]
    for idx, (a, b) in enumerate(zip(raw_points[:-1], raw_points[1:])):
        if a is None or b is None:
            continue
        ok = (
            terrain_map.check_climb_rate(a, b)
            and terrain_map.line_of_sight_3d(np.asarray(a, dtype=float), np.asarray(b, dtype=float))
        )
        if ok:
            continue

        u = raw_ids[idx]
        v = raw_ids[idx + 1]
        if u is not None and v is not None:
            edge_key = (min(int(u), int(v)), max(int(u), int(v)))
            if edge_key not in GLOBAL_BLOCKED_EDGES:
                GLOBAL_BLOCKED_EDGES.add(edge_key)
                removed_edges += 1
        elif u is not None and int(u) not in GLOBAL_BLOCKED_NODES:
            GLOBAL_BLOCKED_NODES.add(int(u))
            removed_nodes += 1
        elif v is not None and int(v) not in GLOBAL_BLOCKED_NODES:
            GLOBAL_BLOCKED_NODES.add(int(v))
            removed_nodes += 1

    if removed_nodes or removed_edges:
        print(
            f"--> Lazy global graph repair: blocked_nodes={removed_nodes}, "
            f"blocked_edges={removed_edges}; query retry ediliyor."
        )

    return {"nodes": removed_nodes, "edges": removed_edges}


def _restricted_geometry_wgs84(path):
    if not path or not os.path.exists(path):
        return None
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    source_crs = CRS.from_epsg(4326)
    crs_info = data.get("crs")
    if isinstance(crs_info, dict):
        name = crs_info.get("properties", {}).get("name")
        if name:
            source_crs = CRS.from_user_input(name)

    if data.get("type") == "FeatureCollection":
        features = data.get("features", [])
    elif data.get("type") == "Feature":
        features = [data]
    else:
        features = [{"geometry": data}]

    transformer = None
    if source_crs != CRS.from_epsg(4326):
        tx = Transformer.from_crs(source_crs, CRS.from_epsg(4326), always_xy=True)
        transformer = lambda x, y, z=None: tx.transform(x, y)

    geoms = []
    for feature in features:
        geom_data = feature.get("geometry")
        if not geom_data:
            continue
        geom = shape(geom_data)
        if geom.is_empty:
            continue
        if transformer is not None:
            geom = shapely_transform(transformer, geom)
        geoms.append(geom)

    if not geoms:
        return None
    return unary_union(geoms)


def _ensure_global_sqlite_roadmap_loaded(terrain_map):
    global NODES_COORDS, GLOBAL_GRAPH, SPATIAL_INDEX, ROADMAP_METADATA, MACRO_ROADMAP, MACRO_HUB_LABELS
    global GLOBAL_SQLITE_ROUTE_GRAPH, GLOBAL_ARRAY_GRAPH, GLOBAL_BLOCKED_NODES, GLOBAL_BLOCKED_EDGES

    store_path = os.path.abspath(CONFIG.global_roadmap_store)
    terrain_crs = str(terrain_map.dst_crs)
    cache_key = (store_path, terrain_crs)
    if GLOBAL_SQLITE_ROUTE_GRAPH is not None and GLOBAL_SQLITE_ROUTE_GRAPH.get("cache_key") == cache_key:
        return

    if not os.path.exists(store_path):
        raise FileNotFoundError(f"Global roadmap store bulunamadi: {store_path}")

    print(f"[GLOBAL] SQLite roadmap fast_create_path icine yukleniyor: {store_path}")
    load_t0 = time.perf_counter()
    with sqlite3.connect(store_path) as conn:
        node_rows = conn.execute(
            """
            SELECT node_id, lon, lat, z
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
        bounds = conn.execute(
            "SELECT MIN(west), MIN(south), MAX(east), MAX(north) FROM raster_tiles"
        ).fetchone()

    if not node_rows:
        raise ValueError(f"Global roadmap store icinde node yok: {store_path}")

    transformer = Transformer.from_crs("EPSG:4326", terrain_map.dst_crs, always_xy=True)
    validate_global_nodes = bool(getattr(CONFIG, "global_validate_nodes_against_current_terrain", True))
    validate_global_edges = bool(getattr(CONFIG, "global_validate_edges_against_current_terrain", True))
    restricted_geom = None
    if bool(getattr(CONFIG, "global_restricted_edge_mask_enabled", True)):
        restricted_geom = _restricted_geometry_wgs84(CONFIG.restricted_geojson_path)
    id_to_local = {}
    local_lonlat = {}
    nodes = []
    skipped_nodes = 0
    for local_id, (node_id, lon, lat, z) in enumerate(node_rows):
        x, y = transformer.transform(float(lon), float(lat))
        coord = [float(x), float(y), float(z)]
        if validate_global_nodes and terrain_map.is_colliding(coord[0], coord[1], coord[2]):
            skipped_nodes += 1
            continue
        id_to_local[int(node_id)] = len(nodes)
        local_lonlat[len(nodes)] = (float(lon), float(lat))
        nodes.append(coord)

    if not nodes:
        raise ValueError(
            "Global roadmap node'lari mevcut terrain/restricted filtrelerinden sonra bos kaldi. "
            "Harita coverage veya restricted ayarlarini kontrol edin."
        )

    graph = nx.Graph()
    graph.add_nodes_from(range(len(nodes)))
    skipped_edges = 0
    rejected_edges = 0
    restricted_edges = 0
    for u, v, weight, edge_type in edge_rows:
        u_local = id_to_local.get(int(u))
        v_local = id_to_local.get(int(v))
        if u_local is None or v_local is None:
            skipped_edges += 1
            continue
        if restricted_geom is not None:
            lonlat_u = local_lonlat[u_local]
            lonlat_v = local_lonlat[v_local]
            if LineString([lonlat_u, lonlat_v]).intersects(restricted_geom):
                restricted_edges += 1
                continue
        if validate_global_edges:
            a = nodes[u_local]
            b = nodes[v_local]
            if not terrain_map.check_climb_rate(a, b):
                rejected_edges += 1
                continue
            if not terrain_map.line_of_sight_3d(np.asarray(a, dtype=float), np.asarray(b, dtype=float)):
                rejected_edges += 1
                continue
        graph.add_edge(u_local, v_local, weight=float(weight), edge_type=edge_type)

    NODES_COORDS = nodes
    GLOBAL_GRAPH = graph
    SPATIAL_INDEX = KDTree(np.asarray(NODES_COORDS, dtype=float))
    GLOBAL_BLOCKED_NODES = set()
    GLOBAL_BLOCKED_EDGES = set()
    ROADMAP_METADATA = {
        "source": "global_sqlite",
        "store_path": store_path,
        "settings": derive_roadmap_settings(terrain_map, CONFIG),
    }
    if CONFIG.hierarchical_planning_enabled:
        t_macro = time.perf_counter()
        MACRO_ROADMAP = build_macro_roadmap(NODES_COORDS, GLOBAL_GRAPH, terrain_map, CONFIG)
        if CONFIG.macro_hub_labels_enabled:
            MACRO_ROADMAP["hub_labels"] = build_macro_hub_labels(MACRO_ROADMAP, CONFIG)
            MACRO_HUB_LABELS = MACRO_ROADMAP["hub_labels"]
            print(f"--> Global macro hub labels hazir: {MACRO_HUB_LABELS['hub_count']} hub.")
        else:
            MACRO_HUB_LABELS = None
        macro_graph = MACRO_ROADMAP["graph"]
        print(
            f"--> Global macro-grid hazir: {macro_graph.number_of_nodes()} hucre, "
            f"{macro_graph.number_of_edges()} macro koridor "
            f"({(time.perf_counter() - t_macro) * 1000.0:.1f}ms)."
        )
    else:
        MACRO_ROADMAP = None
        MACRO_HUB_LABELS = None

    GLOBAL_ARRAY_GRAPH = ArrayGraph(
        GLOBAL_GRAPH,
        NODES_COORDS,
        config=CONFIG,
        node_to_cell=None if MACRO_ROADMAP is None else MACRO_ROADMAP.get("node_to_cell"),
        hub_labels=MACRO_HUB_LABELS,
    )
    GLOBAL_SQLITE_ROUTE_GRAPH = {
        "cache_key": cache_key,
        "bounds": None if bounds is None or bounds[0] is None else tuple(float(v) for v in bounds),
    }

    print(
        f"--> Global SQLite graph RAM'de: {len(NODES_COORDS)} dugum, "
        f"{GLOBAL_GRAPH.number_of_edges()} kenar "
        f"(skipped_nodes={skipped_nodes}, skipped_edges={skipped_edges}, "
        f"restricted_edges={restricted_edges}, rejected_edges={rejected_edges}, "
        f"load={(time.perf_counter() - load_t0) * 1000.0:.1f}ms)."
    )


def _moving_window_horizon_goal(start_coord, goal_coord, lookahead_m, fraction=0.75):
    fraction = min(0.95, max(0.05, float(fraction)))
    horizon_m = float(lookahead_m) * fraction
    start = np.asarray(start_coord, dtype=float)
    goal = np.asarray(goal_coord, dtype=float)
    delta = goal[:2] - start[:2]
    mission_distance_m = float(np.linalg.norm(delta))
    if mission_distance_m <= horizon_m or mission_distance_m <= 1e-9:
        return goal.tolist(), True
    planning_goal = start.copy()
    planning_goal[:2] = start[:2] + delta / mission_distance_m * horizon_m
    return planning_goal.tolist(), False


def _ensure_global_sqlite_corridor_loaded(terrain_map, start_coord, goal_coord, moving_window_scale=1.0):
    global NODES_COORDS, GLOBAL_GRAPH, SPATIAL_INDEX, ROADMAP_METADATA, MACRO_ROADMAP, MACRO_HUB_LABELS
    global GLOBAL_SQLITE_ROUTE_GRAPH, GLOBAL_ARRAY_GRAPH, GLOBAL_BLOCKED_NODES, GLOBAL_BLOCKED_EDGES

    store_path = os.path.abspath(CONFIG.global_roadmap_store)
    terrain_crs = str(terrain_map.dst_crs)

    if not os.path.exists(store_path):
        raise FileNotFoundError(f"Global roadmap store bulunamadi: {store_path}")

    if bool(getattr(CONFIG, "moving_window_enabled", False)):
        scale = max(1.0, float(moving_window_scale))
        window_config = CONFIG if scale == 1.0 else replace(
            CONFIG,
            moving_window_min_lookahead_m=float(CONFIG.moving_window_min_lookahead_m) * scale,
            moving_window_max_lookahead_m=(
                None
                if CONFIG.moving_window_max_lookahead_m is None
                else float(CONFIG.moving_window_max_lookahead_m) * scale
            ),
            moving_window_lateral_margin_m=float(CONFIG.moving_window_lateral_margin_m) * scale,
            moving_window_trailing_margin_m=float(CONFIG.moving_window_trailing_margin_m) * scale,
        )
        loaded = load_moving_window_graph(
            store_path,
            terrain_map,
            start_coord,
            goal_coord=goal_coord,
            speed_mps=float(getattr(CONFIG, "v_cruise", 40.0)),
            config=window_config,
        )
        if isinstance(terrain_map, GlobalTerrainMosaic):
            terrain_map.configure_mission_safe_cruise_ceiling(loaded["selected_tile_ids"])
        source_label = "global_sqlite_moving_window"
    else:
        loaded = load_corridor_graph(store_path, terrain_map, start_coord, goal_coord, CONFIG)
        source_label = "global_sqlite_corridor"

    planning_goal_coord = list(goal_coord)
    route_complete = True
    if source_label == "global_sqlite_moving_window":
        window = loaded["moving_window"]
        planning_goal_coord, route_complete = _moving_window_horizon_goal(
            start_coord,
            goal_coord,
            window.lookahead_m,
            getattr(CONFIG, "moving_window_goal_fraction", 0.75),
        )

    # Check if the currently built graph matches these selected tiles
    if (GLOBAL_SQLITE_ROUTE_GRAPH is not None and 
        GLOBAL_SQLITE_ROUTE_GRAPH.get("selected_tile_ids") == loaded["selected_tile_ids"] and
        GLOBAL_SQLITE_ROUTE_GRAPH.get("store_path") == store_path and
        GLOBAL_SQLITE_ROUTE_GRAPH.get("terrain_crs") == terrain_crs):
        GLOBAL_SQLITE_ROUTE_GRAPH["planning_goal_coord"] = planning_goal_coord
        GLOBAL_SQLITE_ROUTE_GRAPH["mission_goal_coord"] = list(goal_coord)
        GLOBAL_SQLITE_ROUTE_GRAPH["route_complete"] = route_complete
        GLOBAL_SQLITE_ROUTE_GRAPH["moving_window_scale"] = float(moving_window_scale)
        return

    print(f"[GLOBAL] SQLite tile corridor yukleniyor: {store_path}")
    NODES_COORDS = loaded["nodes"]
    GLOBAL_GRAPH = loaded["graph"]
    SPATIAL_INDEX = loaded["spatial_index"]
    GLOBAL_BLOCKED_NODES = set()
    GLOBAL_BLOCKED_EDGES = set()
    ROADMAP_METADATA = {
        "source": source_label,
        "store_path": store_path,
        "tile_path": loaded["tile_path"],
        "selected_tile_ids": loaded["selected_tile_ids"],
        "settings": derive_roadmap_settings(terrain_map, CONFIG),
    }

    if CONFIG.hierarchical_planning_enabled and GLOBAL_GRAPH.number_of_nodes() > 0:
        t_macro = time.perf_counter()
        MACRO_ROADMAP = build_macro_roadmap(NODES_COORDS, GLOBAL_GRAPH, terrain_map, CONFIG)
        if CONFIG.macro_hub_labels_enabled:
            MACRO_ROADMAP["hub_labels"] = build_macro_hub_labels(MACRO_ROADMAP, CONFIG)
            MACRO_HUB_LABELS = MACRO_ROADMAP["hub_labels"]
        else:
            MACRO_HUB_LABELS = None
        macro_graph = MACRO_ROADMAP["graph"]
        print(
            f"--> Corridor macro-grid hazir: {macro_graph.number_of_nodes()} hucre, "
            f"{macro_graph.number_of_edges()} macro koridor "
            f"({(time.perf_counter() - t_macro) * 1000.0:.1f}ms)."
        )
    else:
        MACRO_ROADMAP = None
        MACRO_HUB_LABELS = None

    landmark_distances = None
    if bool(getattr(CONFIG, "alt_landmark_enabled", False)):
        index_path = getattr(CONFIG, "alt_landmark_index_path", None)
        if not index_path:
            raise ValueError("alt_landmark_enabled requires alt_landmark_index_path")
        alt_index = load_landmark_index(index_path, GLOBAL_GRAPH, loaded["selected_tile_ids"])
        landmark_distances = alt_index.distances

    GLOBAL_ARRAY_GRAPH = ArrayGraph(
        GLOBAL_GRAPH,
        NODES_COORDS,
        config=CONFIG,
        node_to_cell=None if MACRO_ROADMAP is None else MACRO_ROADMAP.get("node_to_cell"),
        hub_labels=MACRO_HUB_LABELS,
        landmark_distances=landmark_distances,
    )
    GLOBAL_SQLITE_ROUTE_GRAPH = {
        "store_path": store_path,
        "terrain_crs": terrain_crs,
        "selected_tile_ids": loaded["selected_tile_ids"],
        "tile_path": loaded["tile_path"],
        "source": source_label,
        "planning_goal_coord": planning_goal_coord,
        "mission_goal_coord": list(goal_coord),
        "route_complete": route_complete,
        "moving_window_scale": float(moving_window_scale),
    }

    print(
        f"--> Global {source_label} RAM'de: tile_path={len(loaded['tile_path'])}, "
        f"selected_tiles={len(loaded['selected_tile_ids'])}, "
        f"{GLOBAL_GRAPH.number_of_nodes()} dugum, {GLOBAL_GRAPH.number_of_edges()} kenar "
        f"(skipped_nodes={loaded['skipped_nodes']}, skipped_edges={loaded['skipped_edges']}, "
        f"restricted_edges={loaded['restricted_edges']}, rejected_edges={loaded['rejected_edges']}, "
        f"load={loaded['load_s'] * 1000.0:.1f}ms)."
    )


def _ensure_tiled_runtime_state(terrain_map):
    global TILE_ROADMAP_CACHE, TILE_TERRAIN_CACHE, GLOBAL_TILE_OVERLAY
    if TILE_ROADMAP_CACHE is None:
        TILE_ROADMAP_CACHE = TileRoadmapCache(CONFIG)
    if TILE_TERRAIN_CACHE is None:
        if isinstance(terrain_map, CompositeTerrainView):
            TILE_TERRAIN_CACHE = terrain_map.terrain_cache
        else:
            TILE_TERRAIN_CACHE = TileTerrainCache(CONFIG)
    if GLOBAL_TILE_OVERLAY is None:
        GLOBAL_TILE_OVERLAY = load_global_overlay(CONFIG.global_graph_path)
    if isinstance(terrain_map, CompositeTerrainView):
        composite_terrain = terrain_map
    else:
        composite_terrain = CompositeTerrainView(CONFIG, TILE_TERRAIN_CACHE, reference_terrain=terrain_map)
    return composite_terrain


def _get_path_tiled(start_coord, goal_coord, terrain_map, collision_fn):
    global NODES_COORDS, GLOBAL_GRAPH, SPATIAL_INDEX, ROADMAP_METADATA, MACRO_ROADMAP, MACRO_HUB_LABELS

    composite_terrain = _ensure_tiled_runtime_state(terrain_map)
    start_tile = composite_terrain.tile_for_xy(start_coord[0], start_coord[1])
    goal_tile = composite_terrain.tile_for_xy(goal_coord[0], goal_coord[1])
    if start_tile is None or goal_tile is None:
        raise ValueError("Start/goal tile_id cozumlenemedi; tiled runtime cografi raster bekliyor.")

    TILE_TERRAIN_CACHE.get_many_protected([start_tile, goal_tile])

    start_overlay = nearest_overlay_node(GLOBAL_TILE_OVERLAY, start_tile, start_coord)
    goal_overlay = nearest_overlay_node(GLOBAL_TILE_OVERLAY, goal_tile, goal_coord)
    if start_overlay is None or goal_overlay is None:
        raise nx.NetworkXNoPath("Global overlay icinde start/goal tile border dugumu bulunamadi.")

    overlay_path = macro_astar_path(GLOBAL_TILE_OVERLAY, start_overlay, goal_overlay)
    if not overlay_path:
        raise nx.NetworkXNoPath("Global tile overlay uzerinde koridor bulunamadi.")

    corridor_tiles = tile_corridor_from_overlay_path(overlay_path, extra_tiles=[start_tile, goal_tile])
    print(f"--> Global tile koridoru: {len(corridor_tiles)} tile.")
    roadmaps = [TILE_ROADMAP_CACHE.get(tile) for tile in corridor_tiles]
    TILE_TERRAIN_CACHE.get_many_protected(corridor_tiles)
    aggregate_metadata = aggregate_corridor_metadata(roadmaps)
    aggregate_settings = (aggregate_metadata or {}).get("settings", {})
    if "safe_cruise_ceiling" in aggregate_settings:
        composite_terrain.set_safe_cruise_ceiling(aggregate_settings["safe_cruise_ceiling"])

    nodes, graph, _ = merge_tile_roadmaps(
        roadmaps,
        global_overlay=GLOBAL_TILE_OVERLAY,
        overlay_path=overlay_path,
    )
    if not nodes:
        raise nx.NetworkXNoPath("Tile koridoru bos roadmap uretmis.")

    NODES_COORDS = nodes
    GLOBAL_GRAPH = graph
    SPATIAL_INDEX = KDTree(np.asarray(NODES_COORDS, dtype=float))
    ROADMAP_METADATA = aggregate_metadata
    MACRO_ROADMAP = None
    MACRO_HUB_LABELS = None

    print(
        f"--> Lazy-load koridor grafi hazir: {len(corridor_tiles)} tile, "
        f"{GLOBAL_GRAPH.number_of_nodes()} dugum, {GLOBAL_GRAPH.number_of_edges()} kenar."
    )
    return get_path_in_milliseconds(
        start_coord,
        goal_coord,
        composite_terrain,
        lambda p: composite_terrain.is_colliding(p[0], p[1], p[2]),
        force_loaded_graph=True,
    )


def get_path_in_milliseconds(start_coord, goal_coord, terrain_map, collision_fn, force_loaded_graph=False):
    global TEMP_VIRTUAL_COORDS
    _profile_reset()
    t0 = time.time()
    _begin_mission_terrain_context(terrain_map)
    requested_goal_coord = list(goal_coord)
    if CONFIG.global_planning_enabled and not force_loaded_graph:
        if bool(getattr(CONFIG, "global_corridor_loading_enabled", False)):
            _ensure_global_sqlite_corridor_loaded(terrain_map, start_coord, requested_goal_coord)
            if bool(getattr(CONFIG, "moving_window_enabled", False)) and GLOBAL_SQLITE_ROUTE_GRAPH is not None:
                requested_goal = list(requested_goal_coord)
                goal_coord = list(GLOBAL_SQLITE_ROUTE_GRAPH.get("planning_goal_coord", goal_coord))
                LAST_QUERY_PROFILE["moving_window_route_complete"] = float(
                    bool(GLOBAL_SQLITE_ROUTE_GRAPH.get("route_complete", True))
                )
                LAST_QUERY_PROFILE["moving_window_requested_distance_m"] = float(
                    np.linalg.norm(np.asarray(requested_goal[:2], dtype=float) - np.asarray(start_coord[:2], dtype=float))
                )
                LAST_QUERY_PROFILE["moving_window_planning_distance_m"] = float(
                    np.linalg.norm(np.asarray(goal_coord[:2], dtype=float) - np.asarray(start_coord[:2], dtype=float))
                )
        else:
            _ensure_global_sqlite_roadmap_loaded(terrain_map)
    elif CONFIG.tiled_planning_enabled and not force_loaded_graph:
        return _get_path_tiled(start_coord, goal_coord, terrain_map, collision_fn)
    elif not force_loaded_graph:
        _ensure_roadmap_loaded(terrain_map)
    TEMP_VIRTUAL_COORDS.clear()
    
    # 1. Macro rota ile daraltilmis micro PRM koridorunda A* aramasi.
    t_phase = time.perf_counter()
    search_graph, search_index, search_node_ids, search_label, macro_context = _hierarchical_search_context(
        start_coord,
        goal_coord,
    )
    _profile_add("hierarchical_context_s", time.perf_counter() - t_phase)
    t_phase = time.perf_counter()
    raw_graph_path_ids, astar_status = _attempt_graph_astar(
        search_graph,
        start_coord,
        goal_coord,
        terrain_map,
        search_label,
        spatial_index=search_index,
        index_node_ids=search_node_ids,
        macro_context=macro_context,
    )
    _profile_add("graph_attempt_total_s", time.perf_counter() - t_phase)

    # A mission-specific zone can disconnect the current local window. Expand
    # only the moving-window footprint, never the shared CSR arrays; otherwise
    # propagate the normal no-path error below.
    if raw_graph_path_ids is None and bool(getattr(CONFIG, "moving_window_enabled", False)):
        for scale in getattr(CONFIG, "moving_window_restricted_fallback_scales", ()):
            if float(scale) <= 1.0:
                continue
            try:
                _ensure_global_sqlite_corridor_loaded(
                    terrain_map,
                    start_coord,
                    requested_goal_coord,
                    moving_window_scale=float(scale),
                )
            except MemoryError:
                LAST_QUERY_PROFILE["moving_window_fallback_memory_rejected"] = float(scale)
                continue
            goal_coord = list(GLOBAL_SQLITE_ROUTE_GRAPH.get("planning_goal_coord", goal_coord))
            TEMP_VIRTUAL_COORDS.clear()
            t_context = time.perf_counter()
            search_graph, search_index, search_node_ids, search_label, macro_context = _hierarchical_search_context(
                start_coord,
                goal_coord,
            )
            _profile_add("hierarchical_context_s", time.perf_counter() - t_context)
            t_attempt = time.perf_counter()
            raw_graph_path_ids, astar_status = _attempt_graph_astar(
                search_graph,
                start_coord,
                goal_coord,
                terrain_map,
                f"{search_label} (moving-window scale={float(scale):g})",
                spatial_index=search_index,
                index_node_ids=search_node_ids,
                macro_context=macro_context,
            )
            _profile_add("graph_attempt_total_s", time.perf_counter() - t_attempt)
            if raw_graph_path_ids is not None:
                LAST_QUERY_PROFILE["moving_window_fallback_scale"] = float(scale)
                break

    if raw_graph_path_ids is None and macro_context.get("allowed_node_ids") is not None:
        current_radius = int(macro_context.get("corridor_radius_cells", CONFIG.macro_corridor_radius_cells))
        max_radius = max(current_radius, int(getattr(CONFIG, "macro_corridor_max_radius_cells", current_radius)))
        for radius in range(current_radius + 1, max_radius + 1):
            print(f"--> Macro koridor A* sonucu vermedi; radius={radius} ile genisletiliyor.")
            TEMP_VIRTUAL_COORDS.clear()
            t_context = time.perf_counter()
            search_graph, search_index, search_node_ids, search_label, macro_context = _hierarchical_search_context(
                start_coord,
                goal_coord,
                radius_cells=radius,
            )
            _profile_add("hierarchical_context_s", time.perf_counter() - t_context)
            if macro_context.get("allowed_node_ids") is None:
                break
            t_phase = time.perf_counter()
            raw_graph_path_ids, astar_status = _attempt_graph_astar(
                search_graph,
                start_coord,
                goal_coord,
                terrain_map,
                search_label,
                spatial_index=search_index,
                index_node_ids=search_node_ids,
                macro_context=macro_context,
            )
            _profile_add("graph_attempt_total_s", time.perf_counter() - t_phase)
            if raw_graph_path_ids is not None:
                LAST_QUERY_PROFILE["macro_corridor_widened_to_radius"] = float(radius)
                break

    if raw_graph_path_ids is None and macro_context.get("allowed_node_ids") is not None:
        print("--> Macro koridor genisletme de sonuc vermedi; emniyet icin tam PRM graf deneniyor.")
        TEMP_VIRTUAL_COORDS.clear()
        t_phase = time.perf_counter()
        raw_graph_path_ids, astar_status = _attempt_graph_astar(
            GLOBAL_GRAPH,
            start_coord,
            goal_coord,
            terrain_map,
            "tam PRM graf",
            macro_context={
                "start_cell": macro_context.get("start_cell"),
                "goal_cell": macro_context.get("goal_cell"),
            },
        )
        _profile_add("graph_attempt_total_s", time.perf_counter() - t_phase)

    if raw_graph_path_ids is None:
        TEMP_VIRTUAL_COORDS.clear()
        raise nx.NetworkXNoPath(
            "Hava sebekesi kopuk veya endpoint'ler ayni bilesene baglanamadi. "
            f"Baslangic edges={astar_status['start_edges']} (k={astar_status['start_k']}), "
            f"hedef edges={astar_status['goal_edges']} (k={astar_status['goal_k']})."
        )
    
    # Gercek kalkis ve inis koordinatlarini enjekte ediyoruz. Global store
    # runtime terrain/restricted ayarlariyla tam uyusmuyorsa, raw path uzerinde
    # yakalanan bozuk node/edge'leri RAM graph'tan atip query'yi tekrar dene.
    t_phase = time.perf_counter()
    raw_path_valid = False
    for repair_attempt in range(3):
        graph_waypoints = [_node_coord(nid, start_coord, goal_coord) for nid in raw_graph_path_ids]
        TEMP_VIRTUAL_COORDS.clear()
        raw_waypoints = [start_coord] + graph_waypoints + [goal_coord]
        raw_report = inspect_path_against_terrain(raw_waypoints, terrain_map, max_examples=3)
        if raw_report["ok"] and not runtime_restricted_path_intersects(raw_waypoints):
            raw_path_valid = True
            break

        repair = _invalidate_bad_raw_graph_items(raw_graph_path_ids, start_coord, goal_coord, terrain_map)
        if repair["nodes"] == 0 and repair["edges"] == 0:
            break

        TEMP_VIRTUAL_COORDS.clear()
        raw_graph_path_ids, astar_status = _attempt_graph_astar(
            GLOBAL_GRAPH,
            start_coord,
            goal_coord,
            terrain_map,
            "tam PRM graf (lazy-repaired)",
        )
        if raw_graph_path_ids is None:
            TEMP_VIRTUAL_COORDS.clear()
            raise nx.NetworkXNoPath(
                "Lazy repair sonrasi guvenli graph yolu bulunamadi. "
                f"Baslangic edges={astar_status['start_edges']} (k={astar_status['start_k']}), "
                f"hedef edges={astar_status['goal_edges']} (k={astar_status['goal_k']})."
            )
    if not raw_path_valid:
        # The final repair may have changed the graph path on the last loop
        # iteration, so validate that final candidate before any smoothing work.
        graph_waypoints = [_node_coord(nid, start_coord, goal_coord) for nid in raw_graph_path_ids]
        TEMP_VIRTUAL_COORDS.clear()
        raw_waypoints = [start_coord] + graph_waypoints + [goal_coord]
        raw_report = inspect_path_against_terrain(raw_waypoints, terrain_map, max_examples=3)
        zone_details = runtime_restricted_path_intersection_details(raw_waypoints)
        if raw_report["ok"] and not zone_details["intersects"]:
            raw_path_valid = True
        else:
            reason = _classify_raw_path_failure(raw_report, zone_details)
            diagnostics = {
                "reason": reason,
                "repair_attempt_limit": 3,
                "raw": raw_report,
                "raw_zone_intersections": zone_details,
            }
            LAST_FAILURE_DEBUG.clear()
            LAST_FAILURE_DEBUG["raw_gate"] = diagnostics
            raise NoSafeRawPathError(reason, diagnostics)
    _profile_add("raw_waypoint_build_s", time.perf_counter() - t_phase)
    
    # -------------------------------------------------------------------------
    # 🌟 OPTİMİZASYON: GERÇEK ÇOK-GEÇİŞLİ, MALİYET-FARKINDA SHORTCUT
    # -------------------------------------------------------------------------
    # NOT (DÜZELTME): Burada eskiden tek-geçişlik, climb-over'sız, maliyet
    # kontrolsüz bir "greedy shortcut" vardı. Dağlık/engebeli arazide görünürlük
    # ilişkisi geçişli olmadığı için (a->c görünüyor diye a->b->c arasındaki HER
    # nokta görünür demek değildir) tek geçiş globalde en kısa yolu bulamaz --
    # bir geçiş yeni komşuluklar açığa çıkarır, o da yeni kısayol fırsatları
    # demektir. Bu yüzden artık aşağıdaki fonksiyonun bizzat kendi tanımladığı
    # ama hiç çağrılmayan çok-geçişli + tepe-üstünden-geçiş (climb-over) +
    # enerji-maliyet-farkında `shortcut_path_by_visibility` kullanılıyor.
    t_phase = time.perf_counter()
    map_settings = _runtime_roadmap_settings(terrain_map)

    # Haritadaki en yüksek tepenin güvenli sınırı (Bu irtifanın üstünde LoS taraması bypass edilecek)
    safe_cruise_ceiling = map_settings["safe_cruise_ceiling"]

    # ONEMLI: safe_cruise_ceiling sadece "terrain acisindan guvenli" demek --
    # SERT MSL tavanindan (terrain_map.altitude_ceiling) HABERSIZ. Eger tavan
    # bu değerden daha alçaksa, terrain_map.line_of_sight_3d / is_colliding
    # zaten tavani ayrica (ve daha once) kontrol ediyor, dolayisiyla guvenlik
    # bozulmaz. Ama climb-over bypass adayinin (_find_climb_over_bypass icindeki
    # mid_z) BOŞUNA tavanin ustunde bir deger uretip sonra reddedilmesini
    # onlemek icin, ona verdigimiz max_altitude'u da gercek tavanla sinirliyoruz.
    if terrain_map.altitude_ceiling is not None:
        effective_max_altitude = min(safe_cruise_ceiling, terrain_map.altitude_ceiling)
    else:
        effective_max_altitude = safe_cruise_ceiling

    # TerrainMap3D.line_of_sight_3d artık bu tavanı biliyorsa, iki nokta da
    # tavanın üstündeyse zemine hiç bakmadan anında True dönüyor (eski inline
    # bloktaki hızlı-çıkış mantığı artık terrain_map seviyesinde, vektörize).
    if not isinstance(terrain_map, GlobalTerrainMosaic):
        terrain_map.safe_cruise_ceiling = safe_cruise_ceiling

    pruned_waypoints = shortcut_path_by_visibility(
        raw_waypoints, terrain_map,
        max_altitude=effective_max_altitude,
        v_cruise=CONFIG.v_cruise,
        energy_params=CONFIG.energy_params,
        max_passes=CONFIG.shortcut_max_passes,
        enable_climb_over=CONFIG.shortcut_enable_climb_over,
    )
    _profile_add("shortcut_s", time.perf_counter() - t_phase)

    # Endpoint rampasi: kalkis/inis waypointlerini ana rota dogrultusunda
    # yeterli yatay mesafeye yay. Bu, fillet-arc'in endpoint'e yakin cok kisa
    # segmentlerde gamma'yi sisirmesini de bastan onler.
    t_phase = time.perf_counter()
    pruned_waypoints = _shift_endpoint_transition_points(pruned_waypoints, terrain_map)

    # DUZELTME: shortcut'in "duz deneme" asamasi gamma_max kontrolu yapmadigi
    # icin (bkz. _fix_steep_segments docstring) ve start/goal grafige enjekte
    # edilirken bu kontrolden hic gecmedigi icin, ozellikle inis/kalkiste 90
    # dereceye yakin dik segmentler kalabiliyordu. Fillet-arc bunu duzeltemez
    # (duzeltecek bir kose yok, segmentin kendisi dik) -- bu yuzden fillet-arc'tan
    # ONCE, dik kalan her segmente kontrollu bir yanlama-kacis (dogleg) ekliyoruz.
    pruned_waypoints = _fix_steep_segments(pruned_waypoints, terrain_map)
    _profile_add("pre_smooth_cleanup_s", time.perf_counter() - t_phase)


    # 2. Hesaplanan Dinamik R_min Değeri
    R_min = tp.compute_min_turn_radius(CONFIG.v_cruise, CONFIG.max_bank)
    
    # 3. Fillet-Arc ile pürüzsüzleştirme
    t_phase = time.perf_counter()
    final_smoothed_path = tp.smooth_trajectory_fillet_arc(
        pruned_waypoints, R_min=R_min, num_points=12,
        collision_check_fn=collision_fn,
        climb_check_fn=terrain_map.check_climb_rate,
    )
    _profile_add("smoothing_s", time.perf_counter() - t_phase)
    t_phase = time.perf_counter()
    final_smoothed_path = _fix_steep_segments(final_smoothed_path, terrain_map)
    final_smoothed_path = _cleanup_endpoint_hook(final_smoothed_path, terrain_map)
    _profile_add("post_smooth_cleanup_s", time.perf_counter() - t_phase)

    returned_graph_path = pruned_waypoints
    t_phase = time.perf_counter()
    LAST_FAILURE_DEBUG.clear()
    smoothed_ok = _validate_runtime_path(final_smoothed_path, terrain_map, label="Smoothed candidate")
    if not smoothed_ok:
        print("!!! UYARI: Smoothed yol guvenlik dogrulamasindan gecemedi; pruned rota deneniyor.")
        pruned_ok = _validate_runtime_path(pruned_waypoints, terrain_map, label="Pruned fallback")
        if pruned_ok:
            final_smoothed_path = pruned_waypoints
        else:
            raw_ok = _validate_runtime_path(raw_waypoints, terrain_map, label="Raw fallback")
            if raw_ok:
                final_smoothed_path = raw_waypoints
                returned_graph_path = raw_waypoints
            else:
                repaired_pruned = _repair_invalid_segments_with_climb_over(
                    pruned_waypoints,
                    terrain_map,
                    max_altitude=effective_max_altitude,
                )
                repaired_pruned = _fix_steep_segments(repaired_pruned, terrain_map)
                repaired_pruned_ok = _validate_runtime_path(repaired_pruned, terrain_map, label="Climb-over repaired pruned fallback")
                if repaired_pruned_ok:
                    final_smoothed_path = repaired_pruned
                    returned_graph_path = repaired_pruned
                else:
                    repaired_raw = _repair_invalid_segments_with_climb_over(
                        raw_waypoints,
                        terrain_map,
                        max_altitude=effective_max_altitude,
                    )
                    repaired_raw = _fix_steep_segments(repaired_raw, terrain_map)
                    repaired_raw_ok = _validate_runtime_path(repaired_raw, terrain_map, label="Climb-over repaired raw fallback")
                    if repaired_raw_ok:
                        final_smoothed_path = repaired_raw
                        returned_graph_path = repaired_raw
                    else:
                        LAST_FAILURE_DEBUG.update({
                            "fallback_attempts": {
                                "smoothed": bool(smoothed_ok),
                                "pruned": bool(pruned_ok),
                                "raw": bool(raw_ok),
                                "repaired_pruned": bool(repaired_pruned_ok),
                                "repaired_raw": bool(repaired_raw_ok),
                            },
                            "zone_intersections": {
                                "smoothed": runtime_restricted_path_intersection_details(final_smoothed_path),
                                "pruned": runtime_restricted_path_intersection_details(pruned_waypoints),
                                "raw": runtime_restricted_path_intersection_details(raw_waypoints),
                                "repaired_pruned": runtime_restricted_path_intersection_details(repaired_pruned),
                                "repaired_raw": runtime_restricted_path_intersection_details(repaired_raw),
                            },
                            "smoothed": inspect_path_against_terrain(final_smoothed_path, terrain_map),
                            "pruned": inspect_path_against_terrain(pruned_waypoints, terrain_map),
                            "raw": inspect_path_against_terrain(raw_waypoints, terrain_map),
                            "repaired_pruned": inspect_path_against_terrain(repaired_pruned, terrain_map),
                            "repaired_raw": inspect_path_against_terrain(repaired_raw, terrain_map),
                        })
                        raise RuntimeError("Post-process sonrasi restricted/collision-free guvenli rota uretilemedi.")
    _profile_add("validation_s", time.perf_counter() - t_phase)
    
    elapsed = (time.time() - t0) * 1000
    LAST_QUERY_PROFILE["total_s"] = elapsed / 1000.0
    print(f"--> Optimize Edilmiş Google Maps Rota Motoru! Süre: {elapsed:.2f} ms")
    return final_smoothed_path, returned_graph_path

def main():
    if not CONFIG.global_planning_enabled:
        require_map_path(CONFIG)

    # 1. Arazi Haritasını Yükle (Metrikler ve doğrulama için gerekli)
    if CONFIG.global_planning_enabled:
        terrain_map = GlobalTerrainMosaic(
            CONFIG.global_roadmap_store,
            clearance_margin=CONFIG.clearance_margin,
            gamma_max_deg=CONFIG.gamma_max_deg,
            horizontal_safety_distance=CONFIG.horizontal_safety_distance,
            restricted_geojson_path=CONFIG.restricted_geojson_path,
            restricted_area_height=(
                CONFIG.absolute_altitude_ceiling_msl + CONFIG.restricted_area_height_buffer
                if CONFIG.absolute_altitude_ceiling_msl is not None
                else None
            ),
            cache_size=CONFIG.global_terrain_cache_size,
        )
    elif CONFIG.tiled_planning_enabled:
        reference_terrain = RasterTerrainReference(
            CONFIG.map_path,
            clearance_margin=CONFIG.clearance_margin,
            gamma_max_deg=CONFIG.gamma_max_deg,
        )
        terrain_map = CompositeTerrainView(
            CONFIG,
            TileTerrainCache(CONFIG),
            reference_terrain=reference_terrain,
        )
    else:
        terrain_map = TerrainMap3D(
            tiff_path=CONFIG.map_path,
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
    # SERT TAVAN: build_roadmap.py'deki ABSOLUTE_CEILING_MSL ile AYNI olmali.
    terrain_map.altitude_ceiling = CONFIG.absolute_altitude_ceiling_msl

    start, goal = build_start_goal(terrain_map)
    collision_fn = lambda p: terrain_map.is_colliding(p[0], p[1], p[2])

    print("\n[START] Yıldırım Hızında Grafik-Tabanlı Planlama Başlatılıyor...")
    
    # 2. Yıldırım hızında rotayı hesapla
    tic = time.time()
    smoothed_waypoints, raw_graph_path = get_path_in_milliseconds(start, goal, terrain_map, collision_fn)
    elapsed_time = time.time() - tic

    # 3. Son Güvenlik Doğrulaması (Raporlama)
    validate_path_against_terrain(smoothed_waypoints, terrain_map, label="Smoothed path")

    # 4. Metriklerin Çıkarılması
    raw_metrics = calculate_metrics(smoothed_waypoints, CONFIG.v_cruise, CONFIG.energy_params)
    print(f"-> A* + Fillet-Arc Tamamlandı: {elapsed_time:.4f}s | Yol Enerjisi: {raw_metrics['energy']:.2f} J | 3D Uzunluk: {raw_metrics['length_3d']:.2f} m")

    # Mentörünüzün istediği veri kaydetme şablonu (Sistem hızı artık 'time' alanında görünecek)
    results = {
        'IBIT*': {  # Eski JSON şemalarıyla tam geriye dönük uyumluluk için anahtar ismi korunmuştur
            'path': raw_graph_path,
            'time': elapsed_time,
            'metrics': raw_metrics
        }
    }

    # 5. Çıktıların JSON Olarak Kaydedilmesi
    print(f"\n[SAVE] Çıktılar kaydediliyor: {CONFIG.output_json}")
    with open(CONFIG.output_json, 'w', encoding='utf-8') as f:
        json.dump(results, f, ensure_ascii=False, indent=4)

    # 6. UTM Koordinatlı CSV Kaydı
    df = pd.DataFrame(smoothed_waypoints, columns=["x", "y", "z"])
    df.to_csv(CONFIG.smoothed_csv, index=False)

    # 7. Coğrafi (Enlem, Boylam, Yükseklik) CSV Kaydı
    rev_transformer = Transformer.from_crs(terrain_map.dst_crs, terrain_map.src_crs, always_xy=True)
    wp_np = np.array(smoothed_waypoints)
    lons, lats = rev_transformer.transform(wp_np[:, 0], wp_np[:, 1])

    df_geo = pd.DataFrame({
        'latitude': lats,
        'longitude': lons,
        'altitude': wp_np[:, 2]
    })
    df_geo.to_csv(CONFIG.smoothed_latlon_csv, index=False)
    print(f"-> Enlem, Boylam, Yükseklik formatındaki nihai yol '{CONFIG.smoothed_latlon_csv}' dosyasına yazıldı.")
    
    # 8. Görselleştirme Scriptini Tetikle
    if CONFIG.launch_visualizer and os.path.exists("test2.py"):
        os.system("C:/Users/PC_9843/AppData/Local/Programs/Python/Python314/python.exe test2.py")
    print("\n=== Fast Pipeline Başarıyla Tamamlandı ===")


if __name__ == '__main__':
    main()
