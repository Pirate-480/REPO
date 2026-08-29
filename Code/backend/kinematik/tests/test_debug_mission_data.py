# kinematik/tests/test_debug_mission_data.py
# GET /debug/missions/{mission_id}/data (routes.py#api_debug_mission_data) —
# the JSON endpoint the new /debug/missions/{mission_id} detail page loads.
# Exercises _build_mission_debug_row directly via state, not a real /plan ->
# READY round trip (no DEM dependency, no waiting) — see test_main_smoke.py's
# skipif for why a full pipeline test isn't reliable in every checkout.
import pytest
from fastapi.testclient import TestClient

import state
from main import app


@pytest.fixture(autouse=True)
def _clean_state():
    saved = (
        dict(state.mission_requests), dict(state.mission_statuses),
        dict(state.mission_completed_at), dict(state.mission_failure_geometry),
        dict(state.mission_route_packets), dict(state.mission_route_cache_stats),
        dict(state.mission_corridor_widening),
    )
    state.mission_requests.clear()
    state.mission_statuses.clear()
    state.mission_completed_at.clear()
    state.mission_failure_geometry.clear()
    state.mission_route_packets.clear()
    state.mission_route_cache_stats.clear()
    state.mission_corridor_widening.clear()
    yield
    (mr, ms, mc, mf, mrp, mrcs, mcw) = saved
    state.mission_requests.clear(); state.mission_requests.update(mr)
    state.mission_statuses.clear(); state.mission_statuses.update(ms)
    state.mission_completed_at.clear(); state.mission_completed_at.update(mc)
    state.mission_failure_geometry.clear(); state.mission_failure_geometry.update(mf)
    state.mission_route_packets.clear(); state.mission_route_packets.update(mrp)
    state.mission_route_cache_stats.clear(); state.mission_route_cache_stats.update(mrcs)
    state.mission_corridor_widening.clear(); state.mission_corridor_widening.update(mcw)


def _seed_mission_request(mission_id, **payload_overrides):
    payload = {
        "formation": "V", "N": 3,
        "start": {"lat": 40.98, "lon": 29.02, "alt": 300.0},
        "goal": {"lat": 41.02, "lon": 29.15, "alt": 300.0},
        "waypoints": [], "restricted_areas": None,
        "orbit_center": None, "orbit_radius_m": None,
        **payload_overrides,
    }
    state.mission_requests[mission_id] = {
        "received_at": 1_700_000_000.0,
        "payload": payload,
        "request_bytes": 123,
    }


def test_returns_the_same_shape_as_a_row_in_the_full_mission_list():
    _seed_mission_request("m1")
    state.mission_statuses["m1"] = "READY"
    with TestClient(app) as client:
        list_res = client.get("/debug/missions/data")
        single_res = client.get("/debug/missions/m1/data")
    assert single_res.status_code == 200
    [row] = [m for m in list_res.json()["missions"] if m["mission_id"] == "m1"]
    assert single_res.json() == row


def test_planning_seconds_alias_matches_canonical_duration_and_preserves_diagnostics():
    _seed_mission_request(
        "m-compatible",
        checkpoint_mode="PASS_THROUGH",
        checkpoint_capture_radius_m=400.0,
        mission_ceiling_msl=3000.0,
    )
    state.mission_statuses["m-compatible"] = "READY"
    state.mission_completed_at["m-compatible"] = 1_700_000_002.345
    state.mission_route_cache_stats["m-compatible"] = {"assembled_graph_cache": {"hits_total": 2}}
    state.mission_corridor_widening["m-compatible"] = {"legs_widened": 0, "total_legs": 1}

    with TestClient(app) as client:
        response = client.get("/debug/missions/m-compatible/data")

    row = response.json()
    assert row["planning_duration_seconds"] == 2.35
    assert row["planning_seconds"] == row["planning_duration_seconds"]
    assert row["route_cache_stats"] == {"assembled_graph_cache": {"hits_total": 2}}
    assert row["corridor_widening"] == {"legs_widened": 0, "total_legs": 1}
    assert "alarm_count" in row
    assert "alarm_max_severity" in row
    assert row["checkpoint_mode"] == "PASS_THROUGH"
    assert row["checkpoint_capture_radius_m"] == 400.0
    assert row["mission_ceiling_msl"] == 3000.0


def test_route_cache_stats_is_null_until_the_workers_snapshot_arrives():
    _seed_mission_request("m-nocache")
    state.mission_statuses["m-nocache"] = "READY"
    with TestClient(app) as client:
        res = client.get("/debug/missions/m-nocache/data")
    assert res.json()["route_cache_stats"] is None


def test_route_cache_stats_surfaces_the_workers_snapshot_once_recorded():
    # Simulates what mission_tasks.py#plan_mission_task does with the
    # meta["route_cache_stats"] a worker process attaches (bkz. uav_bridge.py)
    # once its run_in_executor call returns — this test only exercises the
    # read side (routes.py#_build_mission_debug_row), not the worker plumbing.
    _seed_mission_request("m-cache")
    state.mission_statuses["m-cache"] = "READY"
    stats = {
        "tile_blob_cache": {"hits_total": 12, "misses_total": 3, "cached_tiles": 5,
                             "cached_bytes": 4096, "budget_bytes": 2**31, "evictions_total": 0},
        "assembled_graph_cache": {"hits_total": 4, "misses_total": 1, "cached_graphs": 2,
                                   "cached_bytes": 8192, "budget_bytes": 2**30, "evictions_total": 0},
    }
    state.mission_route_cache_stats["m-cache"] = stats
    with TestClient(app) as client:
        res = client.get("/debug/missions/m-cache/data")
    assert res.json()["route_cache_stats"] == stats


def test_health_reports_the_most_recently_recorded_mission_cache_snapshot():
    # /health can't query a worker process live (see routes.py#
    # _last_known_route_cache_stats' docstring for why) — it reports whichever
    # mission's snapshot was recorded most recently.
    state.mission_route_cache_stats["m-old"] = {"tile_blob_cache": {"hits_total": 1}}
    state.mission_route_cache_stats["m-new"] = {"tile_blob_cache": {"hits_total": 99}}
    with TestClient(app) as client:
        res = client.get("/health")
    assert res.json()["route_core"]["cache"] == {"tile_blob_cache": {"hits_total": 99}}


def test_health_skips_a_trailing_null_snapshot_to_find_the_last_real_one():
    # A later mission whose worker had no cache to report (e.g. resident-mmap
    # profile, bkz. uav_adapter.route_cache_stats' docstring) must not blank
    # out an earlier, genuinely useful snapshot.
    state.mission_route_cache_stats["m-real"] = {"tile_blob_cache": {"hits_total": 7}}
    state.mission_route_cache_stats["m-none"] = None
    with TestClient(app) as client:
        res = client.get("/health")
    assert res.json()["route_core"]["cache"] == {"tile_blob_cache": {"hits_total": 7}}


def test_corridor_widening_is_null_until_recorded():
    _seed_mission_request("m-no-widening")
    state.mission_statuses["m-no-widening"] = "READY"
    with TestClient(app) as client:
        res = client.get("/debug/missions/m-no-widening/data")
    assert res.json()["corridor_widening"] is None


def test_corridor_widening_surfaces_once_recorded():
    # Simulates what mission_tasks.py stores from meta["corridor_widening"]
    # (bkz. uav_adapter.py#plan_uav_mission, which sums PlannerService.plan()'s
    # per-leg stats.corridor_widening_count) — read-side only, like the
    # route_cache_stats tests above.
    _seed_mission_request("m-widened")
    state.mission_statuses["m-widened"] = "READY"
    widening = {"legs_widened": 1, "total_legs": 3, "widening_steps_total": 2, "max_widening_count": 2}
    state.mission_corridor_widening["m-widened"] = widening
    with TestClient(app) as client:
        res = client.get("/debug/missions/m-widened/data")
    assert res.json()["corridor_widening"] == widening


def test_404_for_a_mission_id_that_was_never_planned():
    with TestClient(app) as client:
        res = client.get("/debug/missions/does-not-exist/data")
    assert res.status_code == 404


def test_detail_page_and_architecture_page_render_without_a_seeded_mission():
    # Pure static-HTML routes (like the pre-existing /debug/missions) — just
    # confirm they return 200 HTML, not a 500 from a template/import error.
    with TestClient(app) as client:
        detail_res = client.get("/debug/missions/some-mission-id")
        architecture_res = client.get("/debug/architecture")
    assert detail_res.status_code == 200
    assert "text/html" in detail_res.headers["content-type"]
    assert architecture_res.status_code == 200
    assert "text/html" in architecture_res.headers["content-type"]
