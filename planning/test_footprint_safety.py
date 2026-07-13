from dataclasses import replace

from pipeline_config import CONFIG
from runtime_restricted_zones import RuntimeRestrictedZoneManager
from shapely.geometry import Point


def main():
    profile = replace(
        CONFIG,
        horizontal_safety_distance=50.0,
        vehicle_radius_m=3.0,
        formation_radius_m=20.0,
        position_uncertainty_m=4.0,
        zone_extra_safety_margin_m=8.0,
    )
    assert profile.footprint_buffer_m == 35.0
    assert profile.effective_horizontal_safety_distance_m == 85.0

    manager = RuntimeRestrictedZoneManager()
    manager.add("zone", Point(0.0, 0.0).buffer(10.0), buffer_m=35.0)
    # This segment is outside the legal zone but inside the mission footprint.
    assert manager.segment_intersects_active_zone((40.0, -5.0, 0.0), (40.0, 5.0, 0.0))
    assert not manager.segment_intersects_active_zone((46.0, -5.0, 0.0), (46.0, 5.0, 0.0))
    print("PASS: footprint terrain/zone safety semantics")


if __name__ == "__main__":
    main()
