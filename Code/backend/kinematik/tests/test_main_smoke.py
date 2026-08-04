# kinematik/tests/test_main_smoke.py
# main.py modülerleştirmesinin (bkz. CHANGELOG.md) regresyon güvencesi —
# `main.py`'nin şu ana kadar hiç test coverage'ı olmayan gerçek uçtan uca
# akışını (POST /plan -> READY -> WS telemetri) doğrular. `from main import
# app` main.py'nin sys.path bootstrap'ını tetikler — `uvicorn main:app`'in
# güvendiği AYNI mekanizma (bkz. conftest.py).
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import skypath_adapter as uav_adapter
import state
from main import app

# Bilinen, DEM kapsamındaki bir start/goal çifti — mevcut bir mission'ın
# (kinematik/missions/*/request.json) daha önce başarıyla READY olduğu
# gerçek koordinatlar, elle tekrar doğrulandı.
START = {"lat": 40.9769, "lon": 28.8136, "alt": 0.0}
GOAL = {"lat": 40.9775, "lon": 28.8049, "alt": 0.0}

ROUTING_DATA_AVAILABLE = (
    uav_adapter.PLANNER_PROFILE == "global"
    and Path(uav_adapter.UAV_PATHS.artifact_dir).is_dir()
) or uav_adapter.DEM_DIR.exists()

pytestmark = pytest.mark.skipif(
    not ROUTING_DATA_AVAILABLE,
    reason="route planner deployment data is not installed",
)


def test_health():
    with TestClient(app) as client:
        res = client.get("/health")
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "ok"
        route_core = body["route_core"]
        assert route_core["planner_profile"] == "global"
        assert route_core["store_role"] == "legacy_fallback"
        assert route_core["artifact_dir_exists"] is True
        assert route_core["regional_catalog"]["regions"] == 7
        assert route_core["regional_catalog"]["load_errors"] == {}
        assert route_core["regional_catalog"]["missing_artifacts"] == {}


def test_plan_to_ready_and_ws_telemetry():
    with TestClient(app) as client:
        res = client.post("/plan", json={"start": START, "goal": GOAL, "formation": "V", "N": 3})
        assert res.status_code == 200
        mission_id = res.json()["mission_id"]
        assert res.json()["status"] == "ACCEPTED"

        status = None
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            status_res = client.get(f"/plan/status/{mission_id}")
            assert status_res.status_code == 200
            status = status_res.json()["status"]
            if status == "READY" or (isinstance(status, str) and status.startswith(("FAILED", "REJECTED"))):
                break
            time.sleep(0.5)

        assert status == "READY", f"Mission READY olmadi: {status}"
        cache_stats = state.mission_route_cache_stats[mission_id]
        assert "resident_derived_cache" in cache_stats

        with client.websocket_connect(f"/ws/telemetry-json/{mission_id}") as ws:
            frame = ws.receive_json()
            assert isinstance(frame, list)
            assert len(frame) == 3  # N=3
            assert len(frame[0]) == 7  # [id, formation, lat, lon, alt, heading, speed]


def test_ws_mission_varinca_backend_tarafindan_temiz_kapatilir():
    # ROADMAP.md B-Faz 1: gerçek bir mission'ı BAŞTAN SONA uçurup beklemek
    # yerine (gerçek zamanlı simülasyon dakikalar sürebilir), READY olduktan
    # HEMEN sonra lider'in current_idx'ini kendi total_points'ine zorlayıp
    # (bkz. physics.py#SwarmEngine.is_finished — SADECE bu ikisine bakıyor)
    # WS bağlanır bağlanmaz "zaten bitmiş" bir mission simüle ediyoruz. Bu,
    # routes.py#websocket_telemetry'nin gerçek asyncio akışını (accept ->
    # send_bytes -> is_finished kontrolü -> close(code=1000)) UÇTAN UCA
    # test eder, sadece varışın kendisini hızlandırır.
    with TestClient(app) as client:
        res = client.post("/plan", json={"start": START, "goal": GOAL, "formation": "V", "N": 1})
        assert res.status_code == 200
        mission_id = res.json()["mission_id"]

        status = None
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            status_res = client.get(f"/plan/status/{mission_id}")
            status = status_res.json()["status"]
            if status == "READY" or (isinstance(status, str) and status.startswith(("FAILED", "REJECTED"))):
                break
            time.sleep(0.5)
        assert status == "READY", f"Mission READY olmadi: {status}"

        swarm = state.active_missions[mission_id]
        swarm.center_uav.current_idx = swarm.center_uav.total_points
        assert swarm.is_finished is True

        with client.websocket_connect(f"/ws/telemetry/{mission_id}") as ws:
            ws.receive_bytes()  # backend'in gönderdiği SON frame (gerçek son konum)
            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws.receive_bytes()
            assert exc_info.value.code == 1000

        # mission_statuses'un "ARRIVED"e geçmesi WS'in kapanmasından AYRI bir
        # arka plan görevinde olur (simulation_loop#_mark_arrived_missions,
        # 50Hz) — WS zaten kapandığına göre is_finished KESİN True, sadece
        # arka plan tick'inin de bunu YAKALADIĞINI kısa bir bekleme ile
        # doğruluyoruz (yarış durumu güvenliği, bkz. dosya başı notu).
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and state.mission_statuses.get(mission_id) != "ARRIVED":
            time.sleep(0.1)
        assert state.mission_statuses.get(mission_id) == "ARRIVED"
        assert mission_id in state.mission_arrived_at
