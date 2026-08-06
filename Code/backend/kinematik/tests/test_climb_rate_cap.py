# kinematik/tests/test_climb_rate_cap.py
# CoordinatedUAVEngine's climb_rate_cap_mps (physics.py#update, wired from
# models.py#MissionPayload.climb_rate_limit_mps via mission_tasks.py) — built
# directly against SwarmEngine with a synthetic route, same DEM-free pattern
# as test_post_takeoff_behavior.py's _make_swarm (no /plan pipeline needed).
from physics import SwarmEngine

START_Z = 1000.0
CLIMB_M = 400.0
LENGTH_M = 2000.0  # ~11.3deg required gamma at CLIMB_M/LENGTH_M — well under gamma_max (15deg)


def _make_climbing_swarm(tmp_path, *, climb_speed_cap_mps=None, climb_rate_cap_mps=None):
    route_path = tmp_path / "route.csv"
    route_path.write_text(
        "x,y,z\n"
        f"500000,4500000,{START_Z}\n"
        f"{500000 + LENGTH_M},4500000,{START_Z + CLIMB_M}\n",
        encoding="utf-8",
    )
    return SwarmEngine(
        str(route_path), N=1, formation_name="LINE", d=15.0, crs="EPSG:32635",
        climb_speed_cap_mps=climb_speed_cap_mps, climb_rate_cap_mps=climb_rate_cap_mps,
    )


def _run_ticks(swarm, ticks=400, dt=0.05):
    swarm.start_flight()
    max_abs_vz = 0.0
    for _ in range(ticks):
        swarm.update(dt)
        max_abs_vz = max(max_abs_vz, abs(swarm.center_uav.vz_mps))
        if swarm.center_uav.current_idx >= swarm.center_uav.total_points:
            break
    return max_abs_vz


def test_climb_rate_cap_defaults_to_none_and_does_not_limit_vz(tmp_path):
    swarm = _make_climbing_swarm(tmp_path)
    assert swarm.center_uav.climb_rate_cap_mps is None
    _run_ticks(swarm)  # does not raise; angle-only gamma_max clamp still applies


def test_climb_rate_cap_limits_vertical_speed_below_the_angle_only_clamp(tmp_path):
    uncapped = _make_climbing_swarm(tmp_path)
    uncapped_max_vz = _run_ticks(uncapped)
    assert uncapped_max_vz > 2.0  # sanity: the uncapped climb actually moves vertically

    capped = _make_climbing_swarm(tmp_path, climb_rate_cap_mps=2.0)
    capped_max_vz = _run_ticks(capped)
    assert capped_max_vz <= 2.0 + 1e-6
    assert capped_max_vz < uncapped_max_vz


def test_climb_speed_cap_limits_leader_v_max_but_not_followers(tmp_path):
    swarm = _make_climbing_swarm(tmp_path, climb_speed_cap_mps=8.0)
    assert swarm.center_uav.V_max <= 8.0
    for uav in swarm.uavs:
        assert uav.V_max > 8.0  # followers keep their correction-speed margin
