# kinematik/tests/test_mission_debug_log_eviction.py
# Regresyon guvencesi: mission_statuses/mission_completed_at/mission_arrived_at/
# mission_failure_geometry, /plan CAGRISI BASINA yeni bir mission_id ile
# BUYUYORDU ve hicbir yerde (cleanup_orphaned_missions dahil, bkz. o
# fonksiyonun kendi yorumu) kirpilmiyordu — surecin TUM omru boyunca sinirsiz
# buyume. mission_requests (AYNI sekilde /plan basina dolan, GERCEKTEN
# MISSION_REQUEST_LOG_MAX'a kirpilan "kardes" sozluk) evict ettigi ayni
# mission_id'yi bu dorduyle de simdi birlikte siliyor (bkz.
# routes.py#_record_mission_request) — bunu dogrular.
import pytest

import routes
import state
from models import GeoPoint, MissionPayload


@pytest.fixture(autouse=True)
def _clean_state():
    saved = (
        dict(state.mission_requests), dict(state.mission_statuses),
        dict(state.mission_completed_at), dict(state.mission_arrived_at),
        dict(state.mission_failure_geometry), dict(state.mission_route_cache_stats),
        dict(state.mission_corridor_widening),
    )
    state.mission_requests.clear()
    state.mission_statuses.clear()
    state.mission_completed_at.clear()
    state.mission_arrived_at.clear()
    state.mission_failure_geometry.clear()
    state.mission_route_cache_stats.clear()
    state.mission_corridor_widening.clear()
    yield
    (mr, ms, mc, ma, mf, mrcs, mcw) = saved
    state.mission_requests.clear()
    state.mission_requests.update(mr)
    state.mission_statuses.clear()
    state.mission_statuses.update(ms)
    state.mission_completed_at.clear()
    state.mission_completed_at.update(mc)
    state.mission_arrived_at.clear()
    state.mission_arrived_at.update(ma)
    state.mission_failure_geometry.clear()
    state.mission_failure_geometry.update(mf)
    state.mission_route_cache_stats.clear()
    state.mission_route_cache_stats.update(mrcs)
    state.mission_corridor_widening.clear()
    state.mission_corridor_widening.update(mcw)


def _payload():
    point = GeoPoint(lat=40.9, lon=28.8, alt=0)
    return MissionPayload(start=point, goal=point)


def test_evicting_oldest_mission_request_also_evicts_its_debug_state():
    payload = _payload()
    first_id = "mission-0000"
    routes._record_mission_request(first_id, payload, 0)
    # These four are populated by the real /plan flow at various points in a
    # mission's life (routes.py#api_plan, mission_tasks.py, simulation.py) —
    # simulated directly here since only the eviction behavior is under test.
    state.mission_statuses[first_id] = "ARRIVED"
    state.mission_completed_at[first_id] = 1.0
    state.mission_arrived_at[first_id] = 2.0
    state.mission_failure_geometry[first_id] = {"points": [[0, 0]]}
    state.mission_route_cache_stats[first_id] = {"tile_blob_cache": {"hits_total": 1}}
    state.mission_corridor_widening[first_id] = {"legs_widened": 1, "total_legs": 3}

    for i in range(1, state.MISSION_REQUEST_LOG_MAX + 1):
        routes._record_mission_request(f"mission-{i:04d}", payload, 0)

    assert first_id not in state.mission_requests
    assert first_id not in state.mission_statuses
    assert first_id not in state.mission_completed_at
    assert first_id not in state.mission_arrived_at
    assert first_id not in state.mission_failure_geometry
    assert first_id not in state.mission_route_cache_stats
    assert first_id not in state.mission_corridor_widening
    assert len(state.mission_requests) == state.MISSION_REQUEST_LOG_MAX


def test_eviction_leaves_other_missions_debug_state_untouched():
    payload = _payload()
    routes._record_mission_request("mission-keep", payload, 0)
    state.mission_statuses["mission-keep"] = "READY"

    # MAX-1 more (MAX total including mission-keep) — right at the cap, not
    # over it, so no eviction fires yet and mission-keep must still be here.
    for i in range(state.MISSION_REQUEST_LOG_MAX - 1):
        routes._record_mission_request(f"mission-filler-{i:04d}", payload, 0)

    assert "mission-keep" in state.mission_requests
    assert state.mission_statuses["mission-keep"] == "READY"


def test_record_mission_request_bounds_restricted_area_debug_geometry():
    point = GeoPoint(lat=40.9, lon=28.8, alt=0)
    ring = [[28.8 + index * 0.000001, 40.9] for index in range(1_000)]
    payload = MissionPayload(
        start=point,
        goal=point,
        restricted_areas=[
            {
                "type": "Feature",
                "properties": {"name": "large-zone"},
                "geometry": {"type": "Polygon", "coordinates": [ring]},
            }
        ],
    )

    routes._record_mission_request("mission-summary", payload, 1234)

    entry = state.mission_requests["mission-summary"]
    assert "restricted_areas" not in entry["payload"]
    assert entry["request_bytes"] == 1234
    [summary] = entry["restricted_areas_summary"]
    assert summary["name"] == "large-zone"
    assert summary["point_count"] == 1_000
    assert summary["points_truncated"] is True
    assert len(summary["points_lonlat"]) == 64
