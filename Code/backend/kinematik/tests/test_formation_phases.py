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
