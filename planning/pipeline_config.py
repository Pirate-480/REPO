import math
import os
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class PipelineConfig:
    # Manual mission inputs
    map_path: str = "terrain.tif"
    output_json: str = "saved_paths.json"
    roadmap_path: str = "tiled_roadmap.sqlite"
    smoothed_csv: str = "smoothed_path.csv"
    smoothed_latlon_csv: str = "smoothed_path_latlon.csv"
    restricted_geojson_path: str | None = "restricted_areas.example.geojson"

    # Vehicle / safety inputs
    clearance_margin: float = 5.0
    gamma_max_deg: float = 20.0
    v_cruise: float = 40.0
    max_bank: float = 25.0
    absolute_altitude_ceiling_msl: float | None = 2400.0
    horizontal_safety_distance: float = 50.0
    # Mission footprint is added to the terrain safety buffer and applied to
    # runtime restricted zones. Keep zero for legacy single-vehicle behavior.
    vehicle_radius_m: float = 0.0
    formation_radius_m: float = 0.0
    position_uncertainty_m: float = 0.0
    zone_extra_safety_margin_m: float = 0.0
    restricted_area_height_buffer: float = 100.0

    # Optional overrides. Keep as None for map-derived defaults.
    num_samples: int | None = None
    connection_radius: float | None = None
    roadmap_max_neighbors: int = 24
    roadmap_seed: int = 42
    roadmap_skip_los_validation: bool = False
    endpoint_connection_initial_candidates: int = 48
    endpoint_connection_min_edges: int = 8
    endpoint_connection_max_candidates: int | None = None
    # Optional hot-path cap. None preserves the historical "validate every
    # candidate in the batch" behavior; a positive value stops once enough
    # nearest safe endpoint edges have been found.
    endpoint_connection_early_exit_edges: int | None = None

    # Tiled global planning. Disabled by default for legacy compatibility.
    tile_size_deg: float = 0.25
    tile_store_dir: str = "tiles/"
    tile_cache_size: int = 12
    tile_roadmap_cache_size: int = 12
    global_graph_path: str = "global_tile_graph.pkl"
    tiled_planning_enabled: bool = False
    tile_build_workers: int = 1
    inter_tile_max_source_nodes_per_pair: int = 128
    inter_tile_max_edges_per_node: int | None = 4
    tile_overlay_max_edges_per_border_node: int = 4

    # Offline global SQLite roadmap backend. This is intentionally separate
    # from the older query-time tiled runtime and stays opt-in.
    global_planning_enabled: bool = False
    global_roadmap_store: str = "global_roadmap_3x3.sqlite"
    global_corridor_loading_enabled: bool = False
    global_corridor_tile_radius: int = 1
    global_validate_nodes_against_current_terrain: bool = True
    global_validate_edges_against_current_terrain: bool = False
    # Production safety mode: only accept CSR blobs rebuilt after offline
    # terrain/LoS validation. Leave false while migrating legacy stores.
    global_require_static_validated_csr: bool = False
    global_restricted_edge_mask_enabled: bool = True
    global_terrain_cache_size: int = 32
    global_query_backend: str = "array_astar"  # "array_astar", "array_dijkstra", or "networkx_astar"
    moving_window_enabled: bool = False
    moving_window_lookahead_seconds: float = 1200.0
    moving_window_min_lookahead_m: float = 20_000.0
    moving_window_max_lookahead_m: float | None = None
    moving_window_lateral_margin_m: float = 20_000.0
    moving_window_trailing_margin_m: float = 10_000.0
    moving_window_max_pinned_tiles: int | None = None
    moving_window_goal_fraction: float = 0.75
    moving_window_restricted_fallback_scales: tuple[float, ...] = (2.0, 4.0, 8.0)
    # Long missions are executed as bounded, safe local legs after the normal
    # moving-window chain reports NoPath or no-safe-raw-path.
    macro_guided_session_enabled: bool = True
    macro_guided_session_trigger_distance_m: float = 30_000.0
    macro_guided_session_waypoint_spacing_m: float = 40_000.0
    macro_guided_session_max_legs: int = 24
    macro_guided_session_total_budget_s: float = 45.0
    macro_guided_session_goal_tolerance_m: float = 2_000.0
    macro_guided_session_min_progress_m: float = 100.0

    # Hierarchical global-local planning
    hierarchical_planning_enabled: bool = True
    macro_grid_cell_size_m: float = 20_000.0
    macro_corridor_radius_cells: int = 1
    macro_corridor_max_radius_cells: int = 3
    macro_nearest_cell_candidates: int = 256
    macro_hub_labels_enabled: bool = True
    macro_hub_count: int = 24
    macro_hub_min_cell_separation: int = 3
    macro_hub_all_pairs_enabled: bool = True
    macro_hub_all_pairs_max_nodes: int = 2000
    alt_landmark_enabled: bool = False
    alt_landmark_index_path: str | None = None

    shortcut_max_passes: int = 2
    shortcut_enable_climb_over: bool = True
    visualization_padding: float = 3000.0
    visualization_max_grid: int = 300
    launch_visualizer: bool = True

    energy_mass: float = 700.0
    energy_g: float = 9.81
    energy_c_parasitic: float = 0.42
    energy_c_induced: float = 235000.0
    energy_c_climb_extra: float = 850.0
 
    roadmap_energy_c_climb_extra: float = 100.0

    @property
    def energy_params(self):
        return {
            "mass": self.energy_mass,
            "g": self.energy_g,
            "c_parasitic": self.energy_c_parasitic,
            "c_induced": self.energy_c_induced,
            "c_climb_extra": self.energy_c_climb_extra,
        }

    @property
    def roadmap_energy_params(self):
        params = self.energy_params.copy()
        params["c_climb_extra"] = self.roadmap_energy_c_climb_extra
        return params

    @property
    def footprint_buffer_m(self):
        """Additional horizontal envelope required by this mission."""
        return max(0.0, float(self.vehicle_radius_m)) + max(0.0, float(self.formation_radius_m)) + max(0.0, float(self.position_uncertainty_m)) + max(0.0, float(self.zone_extra_safety_margin_m))

    @property
    def effective_horizontal_safety_distance_m(self):
        """Terrain inflation: legacy buffer plus the mission footprint."""
        return max(0.0, float(self.horizontal_safety_distance)) + self.footprint_buffer_m

    def __getitem__(self, key):
        if key == "energy_params":
            return self.energy_params
        return getattr(self, key)

    def get(self, key, default=None):
        return getattr(self, key, default)


CONFIG = PipelineConfig()


def require_map_path(config=CONFIG):
    if not os.path.exists(config.map_path):
        raise FileNotFoundError(f"Harita dosyasi bulunamadi: {config.map_path}")
    return config.map_path


def terrain_stats(terrain_map):
    cached = getattr(terrain_map, "_pipeline_terrain_stats_cache", None)
    if cached is not None:
        return cached.copy()

    z_source = getattr(terrain_map, "raw_z_matrix", terrain_map.z_matrix)
    z = np.asarray(z_source, dtype=float)
    finite = z[np.isfinite(z)]
    if finite.size == 0:
        min_z = max_z = 0.0
    else:
        min_z = float(np.nanmin(finite))
        max_z = float(np.nanmax(finite))

    width_m = abs(terrain_map.utm_right - terrain_map.utm_left)
    height_m = abs(terrain_map.utm_top - terrain_map.utm_bottom)
    area_m2 = max(width_m * height_m, 1.0)
    diagonal_m = math.hypot(width_m, height_m)
    stats = {
        "min_z": min_z,
        "max_z": max_z,
        "width_m": width_m,
        "height_m": height_m,
        "area_m2": area_m2,
        "diagonal_m": diagonal_m,
        "mean_resolution_m": (abs(terrain_map.res_x) + abs(terrain_map.res_y)) / 2.0,
    }
    terrain_map._pipeline_terrain_stats_cache = stats.copy()
    return stats


def roadmap_metadata(terrain_map, config=CONFIG):
    """Metadata stored with a precomputed roadmap to prevent map/cache mixups."""
    map_path = os.path.abspath(config.map_path)
    stat = os.stat(map_path)
    settings = derive_roadmap_settings(terrain_map, config)

    return {
        "version": 5,
        "tile_id": (0, 0),
        "map_path": map_path,
        "map_size_bytes": int(stat.st_size),
        "map_mtime_ns": int(stat.st_mtime_ns),
        "terrain_shape": [int(terrain_map.height), int(terrain_map.width)],
        "terrain_crs": str(terrain_map.crs),
        "terrain_bounds": [
            float(terrain_map.utm_left),
            float(terrain_map.utm_right),
            float(terrain_map.utm_bottom),
            float(terrain_map.utm_top),
        ],
        "config": {
            "clearance_margin": float(config.clearance_margin),
            "gamma_max_deg": float(config.gamma_max_deg),
            "absolute_altitude_ceiling_msl": (
                None if config.absolute_altitude_ceiling_msl is None
                else float(config.absolute_altitude_ceiling_msl)
            ),
            "horizontal_safety_distance": float(config.horizontal_safety_distance),
            "vehicle_radius_m": float(config.vehicle_radius_m),
            "formation_radius_m": float(config.formation_radius_m),
            "position_uncertainty_m": float(config.position_uncertainty_m),
            "zone_extra_safety_margin_m": float(config.zone_extra_safety_margin_m),
            "effective_horizontal_safety_distance_m": float(config.effective_horizontal_safety_distance_m),
            "restricted_geojson_path": config.restricted_geojson_path,
            "num_samples": config.num_samples,
            "connection_radius": config.connection_radius,
            "roadmap_max_neighbors": int(config.roadmap_max_neighbors),
            "roadmap_seed": int(config.roadmap_seed),
            "roadmap_skip_los_validation": bool(config.roadmap_skip_los_validation),
            "tile_size_deg": float(config.tile_size_deg),
            "tile_build_workers": int(config.tile_build_workers),
            "inter_tile_max_source_nodes_per_pair": int(config.inter_tile_max_source_nodes_per_pair),
            "inter_tile_max_edges_per_node": config.inter_tile_max_edges_per_node,
            "tile_overlay_max_edges_per_border_node": int(config.tile_overlay_max_edges_per_border_node),
            "hierarchical_planning_enabled": bool(config.hierarchical_planning_enabled),
            "macro_grid_cell_size_m": float(config.macro_grid_cell_size_m),
            "macro_corridor_radius_cells": int(config.macro_corridor_radius_cells),
            "macro_corridor_max_radius_cells": int(config.macro_corridor_max_radius_cells),
            "macro_nearest_cell_candidates": int(config.macro_nearest_cell_candidates),
            "macro_hub_labels_enabled": bool(config.macro_hub_labels_enabled),
            "macro_hub_count": int(config.macro_hub_count),
            "macro_hub_min_cell_separation": int(config.macro_hub_min_cell_separation),
            "macro_hub_all_pairs_enabled": bool(config.macro_hub_all_pairs_enabled),
            "macro_hub_all_pairs_max_nodes": int(config.macro_hub_all_pairs_max_nodes),
        },
        "settings": {
            "num_samples": int(settings["num_samples"]),
            "typical_spacing": float(settings["typical_spacing"]),
            "connection_radius": float(settings["connection_radius"]),
            "max_neighbors": int(settings["max_neighbors"]),
            "z_ceil": float(settings["z_ceil"]),
            "z_floor_extra": float(settings["z_floor_extra"]),
            "safe_cruise_ceiling": float(settings["safe_cruise_ceiling"]),
        },
    }


def derive_roadmap_settings(terrain_map, config=CONFIG):
    stats = terrain_stats(terrain_map)

    if config.num_samples is None:
        # Keep small maps dense and large maps bounded. The spacing target grows
        # slowly with map size so Turkey-scale maps do not explode in build time.
        target_spacing = max(500.0, min(12000.0, stats["diagonal_m"] / 220.0))
        num_samples = int(np.clip(stats["area_m2"] / (target_spacing ** 2), 3000, 20000))
    else:
        num_samples = int(config.num_samples)

    typical_spacing = math.sqrt(stats["area_m2"] / max(num_samples, 1))
    if config.connection_radius is None:
        radius_factor = 3.4 if stats["diagonal_m"] >= 250_000.0 else 2.8
        connection_radius = max(4000.0, typical_spacing * radius_factor)
    else:
        connection_radius = float(config.connection_radius)

    ceiling = config.absolute_altitude_ceiling_msl
    if ceiling is None:
        z_ceil = stats["max_z"] + max(300.0, terrain_map.clearance_margin + 50.0)
    else:
        z_ceil = float(ceiling)

    z_floor_extra = max(5.0, terrain_map.clearance_margin)

    return {
        **stats,
        "num_samples": num_samples,
        "attempt_limit": num_samples * 8,
        "typical_spacing": typical_spacing,
        "connection_radius": connection_radius,
        "max_neighbors": max(
            1,
            int(config.roadmap_max_neighbors),
            48 if stats["diagonal_m"] >= 1_000_000.0 else 36 if stats["diagonal_m"] >= 250_000.0 else 24,
        ),
        "z_ceil": z_ceil,
        "z_floor_extra": z_floor_extra,
        "safe_cruise_ceiling": min(
            stats["max_z"] + terrain_map.clearance_margin,
            z_ceil if ceiling is not None else float("inf"),
        ),
    }
