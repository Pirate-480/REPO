# kinematik/tests/test_join_swarm.py
# SwarmEngine.absorb_aircraft (physics.py) plus the /plan/join/{mission_id}
# endpoint (routes.py#api_join_swarm) — built directly against two
# SwarmEngines, mirroring test_leave_swarm.py's/test_immediate_dive.py's
# pattern (no DEM dependency, no full /plan pipeline).
import math

import pytest
from fastapi.testclient import TestClient

import state
from main import app
from physics import SwarmEngine


def _make_swarm(tmp_path, name, *, n=2, altitude=1000.0, x0=500000, y0=4500000, crs="EPSG:32635"):
    route_path = tmp_path / f"{name}.csv"
    route_path.write_text(
        "x,y,z\n"
        f"{x0},{y0},{altitude}\n"
        f"{x0 + 5000},{y0},{altitude}\n"
        f"{x0 + 10000},{y0},{altitude}\n",
        encoding="utf-8",
    )
    return SwarmEngine(str(route_path), N=n, formation_name="LINE", d=15.0, crs=crs)


# ── SwarmEngine.absorb_aircraft ─────────────────────────────────────────────

def test_absorb_aircraft_rejects_an_empty_list(tmp_path):
    target = _make_swarm(tmp_path, "target", n=2)
    with pytest.raises(ValueError, match="En az bir ucak"):
        target.absorb_aircraft([])


def test_absorb_aircraft_rejects_an_unknown_formation(tmp_path):
    target = _make_swarm(tmp_path, "target", n=2)
    with pytest.raises(ValueError, match="Gecersiz formasyon"):
        target.absorb_aircraft([{"x": 0, "y": 0, "z": 0, "yaw": 0, "speed": 10}], formation_name="NOT_A_FORMATION")


def test_absorb_aircraft_grows_n_and_returns_the_new_sysid(tmp_path):
    target = _make_swarm(tmp_path, "target", n=2)
    target.start_flight()
    assert target.N == 2

    new_ids = target.absorb_aircraft([{"x": 500100, "y": 4500100, "z": 1000, "yaw": 0.5, "speed": 20}])

    assert new_ids == [3]
    assert target.N == 3
    assert len(target.uavs) == 3
    assert len(target.alarm_managers) == 3


def test_absorbed_aircraft_starts_at_its_real_incoming_position_not_teleported(tmp_path):
    target = _make_swarm(tmp_path, "target", n=1)
    target.start_flight()

    target.absorb_aircraft([{"x": 999999, "y": 8888888, "z": 1234.0, "yaw": 1.1, "speed": 17.0, "battery": 55.0}])

    joined = target.uavs[-1]
    assert (joined.x, joined.y, joined.z) == (999999, 8888888, 1234.0)
    assert joined.yaw == pytest.approx(1.1)
    assert joined.speed == pytest.approx(17.0)
    assert joined.battery == pytest.approx(55.0)
    assert joined.status == "FLYING"


def test_absorbed_aircraft_joins_active_formation_and_converges_to_its_slot(tmp_path):
    target = _make_swarm(tmp_path, "target", n=1)
    target.start_flight()
    original_offset_count = len(target.offsets)

    target.absorb_aircraft([{"x": 550000, "y": 4550000, "z": 1000, "yaw": 0.0, "speed": 20}])
    assert len(target.active_uav_indices) == 2
    assert len(target.offsets) == original_offset_count + 1

    joined = target.uavs[-1]
    x_before = joined.x
    for _ in range(400):
        target.update(0.05)
    # It actually moved toward the formation, not frozen at its join point.
    assert math.hypot(joined.x - x_before, joined.y - x_before) > 100.0


# ── /plan/join/{mission_id} endpoint (two live missions) ───────────────────

@pytest.fixture(autouse=True)
def _clean_active_missions():
    saved_missions = dict(state.active_missions)
    saved_log = {key: list(value) for key, value in state.mission_command_log.items()}
    saved_client_ids = dict(state.mission_client_aircraft_ids)
    state.active_missions.clear()
    state.mission_command_log.clear()
    state.mission_client_aircraft_ids.clear()
    yield
    state.active_missions.clear()
    state.active_missions.update(saved_missions)
    state.mission_command_log.clear()
    state.mission_command_log.update(saved_log)
    state.mission_client_aircraft_ids.clear()
    state.mission_client_aircraft_ids.update(saved_client_ids)


def test_api_join_swarm_moves_an_aircraft_between_two_live_missions_in_different_utm_zones(tmp_path):
    # Neighboring UTM zones (35N vs 36N) — proves the lon/lat round trip
    # actually reconciles two DIFFERENT projections, not just the same one
    # twice.
    source = _make_swarm(tmp_path, "source", n=2, x0=500000, y0=4500000, crs="EPSG:32635")
    target = _make_swarm(tmp_path, "target", n=1, x0=300000, y0=4500000, crs="EPSG:32636")
    source.start_flight()
    target.start_flight()
    state.active_missions["source-mission"] = source
    state.active_missions["target-mission"] = target

    source_uav = source.uavs[1]
    expected_lon, expected_lat = source.geo_transformer.transform(source_uav.x, source_uav.y)

    with TestClient(app) as client:
        response = client.post("/plan/join/target-mission", json={
            "source_mission_id": "source-mission", "aircraft_ids": [2],
        })
    assert response.status_code == 200
    body = response.json()
    assert body["aircraft_ids"] == [2]  # target had N=1, joined aircraft becomes sysid 2
    assert body["source_mission_id"] == "source-mission"

    # Target's new aircraft really is at the source aircraft's real-world position.
    joined = target.uavs[-1]
    joined_lon, joined_lat = target.geo_transformer.transform(joined.x, joined.y)
    assert joined_lon == pytest.approx(expected_lon, abs=1e-6)
    assert joined_lat == pytest.approx(expected_lat, abs=1e-6)
    assert joined.status == "FLYING"

    # Source's copy is retired, not left frozen-but-"FLYING".
    assert source.uavs[1].status == "MERGED"
    assert 1 not in source.active_uav_indices

    target_log = list(state.mission_command_log["target-mission"])
    assert target_log[-1]["command_type"] == "JOIN_SWARM"
    assert target_log[-1]["status"] == "COMPLETED"
    source_log = list(state.mission_command_log["source-mission"])
    assert source_log[-1]["command_type"] == "JOIN_SWARM"
    assert source_log[-1]["status"] == "COMPLETED"


def test_api_join_swarm_returns_404_for_an_unknown_target_mission(tmp_path):
    source = _make_swarm(tmp_path, "source", n=1)
    source.start_flight()
    state.active_missions["source-mission"] = source

    with TestClient(app) as client:
        response = client.post("/plan/join/does-not-exist", json={
            "source_mission_id": "source-mission", "aircraft_ids": [1],
        })
    assert response.status_code == 404


def test_api_join_swarm_returns_404_for_an_unknown_source_mission(tmp_path):
    target = _make_swarm(tmp_path, "target", n=1)
    target.start_flight()
    state.active_missions["target-mission"] = target

    with TestClient(app) as client:
        response = client.post("/plan/join/target-mission", json={
            "source_mission_id": "does-not-exist", "aircraft_ids": [1],
        })
    assert response.status_code == 404


def test_api_join_swarm_rejects_the_same_mission_as_source_and_target(tmp_path):
    swarm = _make_swarm(tmp_path, "solo", n=2)
    swarm.start_flight()
    state.active_missions["solo-mission"] = swarm

    with TestClient(app) as client:
        response = client.post("/plan/join/solo-mission", json={
            "source_mission_id": "solo-mission", "aircraft_ids": [1],
        })
    assert response.status_code == 400


def test_api_join_swarm_rejects_a_non_flying_source_aircraft(tmp_path):
    source = _make_swarm(tmp_path, "source", n=1)  # start_flight() NOT called — still READY
    target = _make_swarm(tmp_path, "target", n=1)
    target.start_flight()
    state.active_missions["source-mission"] = source
    state.active_missions["target-mission"] = target

    with TestClient(app) as client:
        response = client.post("/plan/join/target-mission", json={
            "source_mission_id": "source-mission", "aircraft_ids": [1],
        })
    assert response.status_code == 400

    log = list(state.mission_command_log["source-mission"])
    assert log[-1]["command_type"] == "JOIN_SWARM"
    assert log[-1]["status"] == "FAILED"


def test_api_join_swarm_updates_target_mission_client_aircraft_ids_roster(tmp_path):
    # Regression test: absorb_aircraft grows target_swarm.N, but until this
    # fix the target mission's client_aircraft_ids roster was never extended
    # to match — desyncing it from N (see routes.py#api_join_swarm's comment)
    # and, once flight-state tracking is added, silently losing track of the
    # absorbed aircraft's identity for legality checks.
    source = _make_swarm(tmp_path, "source", n=2)
    target = _make_swarm(tmp_path, "target", n=1)
    source.start_flight()
    target.start_flight()
    state.active_missions["source-mission"] = source
    state.active_missions["target-mission"] = target
    state.mission_client_aircraft_ids["source-mission"] = ["fleet-A", "fleet-B"]
    state.mission_client_aircraft_ids["target-mission"] = ["fleet-C"]

    with TestClient(app) as client:
        response = client.post("/plan/join/target-mission", json={
            "source_mission_id": "source-mission", "aircraft_ids": [2],
        })
    assert response.status_code == 200
    assert state.mission_client_aircraft_ids["target-mission"] == ["fleet-C", "fleet-B"]
    assert len(state.mission_client_aircraft_ids["target-mission"]) == target.N


def test_api_join_swarm_reforms_the_remaining_source_formation(tmp_path):
    source = _make_swarm(tmp_path, "source", n=3)
    target = _make_swarm(tmp_path, "target", n=1)
    source.start_flight()
    target.start_flight()
    state.active_missions["source-mission"] = source
    state.active_missions["target-mission"] = target

    with TestClient(app) as client:
        response = client.post("/plan/join/target-mission", json={
            "source_mission_id": "source-mission", "aircraft_ids": [2],
        })
    assert response.status_code == 200
    assert sorted(source.active_uav_indices) == [0, 2]
    assert len(source.offsets) == 2
