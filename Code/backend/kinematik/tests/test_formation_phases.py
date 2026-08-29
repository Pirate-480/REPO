from physics import SwarmEngine


def test_swarm_transitions_line_to_cruise_to_terminal_without_repositioning(tmp_path):
    route_path = tmp_path / "route.csv"
    route_path.write_text(
        "x,y,z\n"
        "500000,4500000,1000\n"
        "505000,4500000,1000\n"
        "510000,4500000,1000\n",
        encoding="utf-8",
    )
    swarm = SwarmEngine(
        str(route_path),
        N=3,
        formation_name="V",
        d=15.0,
        crs="EPSG:32635",
        takeoff_line_switch_m=1_000.0,
        terminal_line_switch_m=3_000.0,
    )
    assert swarm.formation_name == "LINE"

    swarm.start_flight()
    swarm.center_uav.route_remaining_m = 8_500.0
    swarm.update(0.01)
    assert swarm.formation_name == "V"
    assert not swarm.takeoff_line_active

    swarm.center_uav.route_remaining_m = 2_500.0
    swarm.update(0.01)
    assert swarm.formation_name == "LINE"
    assert swarm.terminal_formation_engaged


def _make_formation_swarm(tmp_path, name, **engine_kwargs):
    route_path = tmp_path / f"{name}.csv"
    route_path.write_text(
        "x,y,z\n"
        "500000,4500000,1000\n"
        "505000,4500000,1000\n"
        "510000,4500000,1000\n",
        encoding="utf-8",
    )
    return SwarmEngine(
        str(route_path), N=3, formation_name="V", d=15.0, crs="EPSG:32635",
        takeoff_line_switch_m=1_000.0, terminal_line_switch_m=3_000.0,
        **engine_kwargs,
    )


def test_formation_transition_altitude_delays_leaving_line_until_climbed(tmp_path):
    # Regression test: Takeoff's distance is mostly covered LOW (ground/
    # climb-out), so the existing distance-only switch could reform the
    # group into its cruise formation while still low. formation_transition_
    # altitude_m adds a real altitude gate on TOP of the existing distance one.
    swarm = _make_formation_swarm(tmp_path, "alt-gate", formation_transition_altitude_m=500.0)
    swarm.start_flight()

    swarm.center_uav.route_remaining_m = 8_500.0  # clears the 1_000m distance switch
    swarm.center_uav.z = 100.0  # still well below the 500m gate
    swarm.update(0.01)
    assert swarm.formation_name == "LINE", "reformed while still too low"
    assert swarm.takeoff_line_active

    # update()'s own route-following physics recomputes route_remaining_m
    # from the (barely-moved) real position each tick — re-set it fresh
    # before this second check, same as the existing two-phase test above.
    swarm.center_uav.route_remaining_m = 8_500.0
    swarm.center_uav.z = 600.0  # now clears the altitude gate too
    swarm.update(0.01)
    assert swarm.formation_name == "V"
    assert not swarm.takeoff_line_active


def test_taxi_locked_to_line_formation_never_leaves_line(tmp_path):
    # A Taxi mission never climbs — ground-safe lateral spacing must hold for
    # its ENTIRE duration, not just until some arbitrary horizontal distance
    # is covered (which the plain distance-based switch alone would allow).
    swarm = _make_formation_swarm(tmp_path, "taxi-locked", taxi_locked_to_line_formation=True)
    swarm.start_flight()
    swarm.center_uav.route_remaining_m = 8_500.0  # comfortably clears the distance switch

    swarm.update(0.01)

    assert swarm.formation_name == "LINE"
    assert swarm.takeoff_line_active
