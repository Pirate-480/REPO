import fast_create_path
from global_terrain import GlobalTerrainMosaic


def fake_global_mosaic():
    terrain = object.__new__(GlobalTerrainMosaic)
    terrain.clearance_margin = 5.0
    terrain.altitude_ceiling = 2400.0
    terrain.utm_left = 0.0
    terrain.utm_right = 1_000_000.0
    terrain.utm_bottom = 0.0
    terrain.utm_top = 500_000.0
    terrain.res_x = 250.0
    terrain.res_y = 250.0
    terrain._pipeline_terrain_stats_cache = {
        "min_z": 0.0,
        "max_z": 0.0,
        "width_m": 1_000_000.0,
        "height_m": 500_000.0,
        "area_m2": 500_000_000_000.0,
        "diagonal_m": 1_118_033.0,
        "mean_resolution_m": 250.0,
    }
    terrain.safe_cruise_ceiling = None
    terrain._mission_safe_tile_ids = set()
    return terrain


def run():
    terrain = fake_global_mosaic()
    previous = fast_create_path.ROADMAP_METADATA
    try:
        # Simulate legacy metadata produced while the mosaic had max_z=0.
        fast_create_path.ROADMAP_METADATA = {
            "settings": {
                "connection_radius": 10_000.0,
                "safe_cruise_ceiling": 5.0,
                "typical_spacing": 2_000.0,
                "z_ceil": 2400.0,
                "z_floor_extra": 5.0,
            }
        }
        settings = fast_create_path._runtime_roadmap_settings(terrain)
        assert settings["safe_cruise_ceiling"] == 2400.0

        # Mission 1 may set a temporary value; mission 2 must never inherit it.
        fast_create_path._begin_mission_terrain_context(terrain)
        terrain.safe_cruise_ceiling = 5.0
        fast_create_path._begin_mission_terrain_context(terrain)
        assert terrain.safe_cruise_ceiling is None
    finally:
        fast_create_path.ROADMAP_METADATA = previous
    print("[GLOBAL MOSAIC STATE TEST] per-mission ceiling reset and placeholder override ok")


if __name__ == "__main__":
    run()
