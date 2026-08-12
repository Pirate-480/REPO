# kinematik/tests/test_climb_rate_limit.py
# climb_rate_limit_mps (see models.py#MissionPayload.climb_rate_limit_mps
# and physics.py#CoordinatedUAVEngine.update's dynamic-gamma-ceiling
# comment) — independent of gamma_max/climb_speed_mps, only ever TIGHTENS
# the flight-path-angle clamp, never replaces it. Exercised directly against
# CoordinatedUAVEngine/MissionPayload with a synthetic straight-line route
# (no CSV file, no DEM/routing deployment data), unlike its sibling coverage
# in test_taxi_takeoff_climb.py which needs a real /plan round trip and is
# skipped when that data isn't installed.
import math

import numpy as np
import pytest

from models import MissionPayload
from physics import CoordinatedUAVEngine

START = {"lat": 40.9769, "lon": 28.8136, "alt": 300.0}
GOAL = {"lat": 40.9775, "lon": 28.8049, "alt": 300.0}


def _payload(**overrides):
    base = dict(start=START, goal=GOAL, formation="LINE", N=1)
    base.update(overrides)
    return base


def _steep_climb_engine(**kwargs):
    # 500m up over 1000m forward — steep enough that the desired climb angle
    # exceeds gamma_max (15 degrees) on its own, so an unlimited engine
    # climbs at gamma_max's own vertical rate and a rate-limited one must
    # visibly cut that rate down further.
    route_xyz = np.array([[0.0, 0.0, 0.0], [1000.0, 0.0, 500.0]], dtype=float)
    remaining_xy_m = np.array([1000.0, 0.0], dtype=float)
    return CoordinatedUAVEngine("unused.csv", shared_route=(route_xyz, remaining_xy_m), **kwargs)


def test_climb_rate_limit_mps_rejected_above_30():
    with pytest.raises(ValueError, match="climb_rate_limit_mps"):
        MissionPayload(**_payload(climb_rate_limit_mps=30.1))


def test_climb_rate_limit_mps_accepted_at_the_30_boundary():
    MissionPayload(**_payload(climb_rate_limit_mps=30.0))  # does not raise


def test_climb_rate_limit_mps_caps_vertical_speed_more_tightly_than_gamma_max_alone():
    unlimited = _steep_climb_engine()
    unlimited.status = "FLYING"
    unlimited.speed = 20.0
    unlimited.update(dt=0.1)
    # update() also ramps self.speed itself (max_accel=4.0 m/s^2 toward
    # V_max=25.0) within this same call, so vz_mps is speed-AFTER-ramp *
    # sin(gamma_max), not the pre-update speed set above.
    assert unlimited.vz_mps == pytest.approx(unlimited.speed * math.sin(unlimited.gamma_max))

    limited = _steep_climb_engine(climb_rate_limit_mps=2.0)
    limited.status = "FLYING"
    limited.speed = 20.0
    limited.update(dt=0.1)
    assert limited.vz_mps <= 2.0 + 1e-6
    assert limited.vz_mps < unlimited.vz_mps


def test_climb_rate_limit_mps_imposes_no_extra_restriction_at_low_speed():
    # At a low enough speed, even a 90-degree climb can't exceed the rate
    # limit — asin(rate/speed) saturates to 90 degrees, so gamma_max (15
    # degrees) alone remains the binding constraint, unchanged.
    unlimited = _steep_climb_engine()
    unlimited.status = "FLYING"
    unlimited.speed = 1.0
    unlimited.update(dt=0.1)

    limited = _steep_climb_engine(climb_rate_limit_mps=30.0)
    limited.status = "FLYING"
    limited.speed = 1.0
    limited.update(dt=0.1)

    assert limited.vz_mps == pytest.approx(unlimited.vz_mps)


def test_climb_rate_limit_mps_defaults_to_none_and_leaves_behavior_unchanged():
    default = _steep_climb_engine()
    assert default.climb_rate_limit_mps is None

    baseline = _steep_climb_engine()
    default.status = baseline.status = "FLYING"
    default.speed = baseline.speed = 20.0
    default.update(dt=0.1)
    baseline.update(dt=0.1)
    assert default.vz_mps == pytest.approx(baseline.vz_mps)


def test_climb_rate_limit_mps_never_touches_gamma_max_itself():
    engine = _steep_climb_engine(climb_rate_limit_mps=1.0)
    assert engine.gamma_max == pytest.approx(math.radians(15))
    engine.status = "FLYING"
    engine.speed = 20.0
    engine.update(dt=0.1)
    assert engine.gamma_max == pytest.approx(math.radians(15))
