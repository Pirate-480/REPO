import numpy as np

from physics import SwarmEngine


def test_swarm_aircraft_share_one_read_only_route_allocation(tmp_path):
    route_path = tmp_path / "route.csv"
    route_path.write_text(
        "x,y,z\n500000,4500000,1000\n500100,4500100,1100\n",
        encoding="utf-8",
    )

    swarm = SwarmEngine(
        str(route_path),
        N=3,
        formation_name="V",
        d=15.0,
        crs="EPSG:32635",
    )

    route = swarm.center_uav.route_xyz
    remaining = swarm.center_uav.remaining_xy_m
    assert all(uav.route_xyz is route for uav in swarm.uavs)
    assert all(uav.remaining_xy_m is remaining for uav in swarm.uavs)
    assert not route.flags.writeable
    assert not remaining.flags.writeable
    with np.testing.assert_raises(ValueError):
        route[0, 0] = 0.0
