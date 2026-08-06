# kinematik/tests/test_final_heading.py
# Regression tests for the "aircraft rotates to the wrong/opposite direction
# after a route completes" bug (Taxi/Takeoff/Route/... — any route-following
# operation). Two DISTINCT, independently-confirmed root causes, both in
# physics.py:
#
# 1. CoordinatedUAVEngine.update() (the LEADER's own yaw) could re-derive
#    desired_yaw from an atan2(dy, dx) where dx/dy are both near-zero once
#    the aircraft is essentially at rest exactly at the route's endpoint —
#    a numerically undefined/noisy direction. Fixed by not updating yaw when
#    the horizontal distance to the current lookahead target is negligible.
#
# 2. SwarmEngine._fly_towards (what EVERY swarm.uavs[i] actually uses — the
#    array telemetry is broadcast FROM, even for a solo N=1 mission; the
#    leader's own correct yaw is never itself transmitted) could overshoot
#    the leader's position by a few centimeters once the leader stops
#    (especially abruptly, as (1) above describes), and the correction to
#    walk that overshoot back naturally points BACKWARD — reversing yaw
#    ~180° from the true direction of travel, then permanently locking in
#    once the follower itself comes to rest. Fixed by only updating a
#    follower's yaw while the leader it's chasing is still actually moving.
#
# These tests exercise the real SwarmEngine/CoordinatedUAVEngine physics
# directly (no FastAPI/HTTP layer, no DEM/routing data needed — a route is
# just a hand-written CSV) and assert on swarm.uavs[i] specifically (NOT
# swarm.center_uav), since that array is what actually reaches the frontend
# (see mavlink_codec.py#encode_swarm_mavlink_batch/telemetry_rows).
import math

from physics import SwarmEngine


def _make_swarm(tmp_path, name, points, n=1, altitude=300.0, formation="LINE", d=15.0):
    route_path = tmp_path / f"{name}.csv"
    lines = ["x,y,z"] + [f"{x},{y},{altitude}" for x, y in points]
    route_path.write_text("\n".join(lines), encoding="utf-8")
    return SwarmEngine(str(route_path), N=n, formation_name=formation, d=d, crs="EPSG:32635")


def _run_to_stop(swarm, dt=0.05, max_ticks=6000):
    for _ in range(max_ticks):
        swarm.update(dt)
        if swarm.center_uav.current_idx >= swarm.center_uav.total_points and swarm.center_uav.speed == 0.0:
            return True
    return False


def _bearing_deg(a, b):
    (ax, ay), (bx, by) = a, b
    return math.degrees(math.atan2(by - ay, bx - ax))


def _angle_diff_deg(a, b):
    return (a - b + 540) % 360 - 180


def test_single_aircraft_keeps_final_segment_heading_on_a_straight_route(tmp_path):
    points = [(500000, 4500000), (500100, 4500000)]
    swarm = _make_swarm(tmp_path, "straight", points, n=1)
    swarm.start_flight()
    assert _run_to_stop(swarm), "route never completed"

    expected = _bearing_deg(points[-2], points[-1])
    actual = math.degrees(swarm.uavs[0].yaw)
    assert abs(_angle_diff_deg(actual, expected)) < 5.0, (
        f"aircraft finished facing {actual:.1f} degrees, expected close to {expected:.1f} "
        f"(a ~180 degree diff means the reversed-overshoot-correction bug regressed)"
    )


def test_single_aircraft_keeps_final_segment_heading_on_a_bent_route(tmp_path):
    # A turn partway through — the aircraft must end up facing the LAST
    # segment's direction (90 degrees), not frozen on the FIRST segment's
    # (0 degrees) from freezing yaw updates too early/too broadly.
    points = [(500000, 4500000), (500080, 4500000), (500080, 4500060)]
    swarm = _make_swarm(tmp_path, "bent", points, n=1)
    swarm.start_flight()
    assert _run_to_stop(swarm), "route never completed"

    expected = _bearing_deg(points[-2], points[-1])
    actual = math.degrees(swarm.uavs[0].yaw)
    assert abs(_angle_diff_deg(actual, expected)) < 15.0, (
        f"aircraft finished facing {actual:.1f} degrees, expected close to {expected:.1f} "
        f"(the final turn wasn't reflected — yaw froze on an earlier segment)"
    )


def test_formation_followers_also_keep_final_segment_heading(tmp_path):
    # The original bug reproduced on swarm.uavs[i] specifically (what's
    # actually broadcast), not swarm.center_uav (whose own yaw was already
    # correct) — this must hold for every follower in a real multi-aircraft
    # formation too, including through a turn.
    points = [(500000, 4500000), (500300, 4500000), (500300, 4500200)]
    swarm = _make_swarm(tmp_path, "formation-bent", points, n=3, formation="V")
    swarm.start_flight()
    assert _run_to_stop(swarm), "route never completed"

    expected = _bearing_deg(points[-2], points[-1])
    for i, uav in enumerate(swarm.uavs):
        actual = math.degrees(uav.yaw)
        assert abs(_angle_diff_deg(actual, expected)) < 15.0, (
            f"uavs[{i}] finished facing {actual:.1f} degrees, expected close to {expected:.1f}"
        )
