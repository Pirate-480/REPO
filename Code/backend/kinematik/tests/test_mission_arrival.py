# kinematik/tests/test_mission_arrival.py
# ROADMAP.md B-Faz 1 (Mission Yaşam Döngüsü Ownership) regresyon güvencesi:
# SwarmEngine.is_finished'in True/False geçişleri (orbit hariç tutma dahil)
# ve simulation._mark_arrived_missions'ın idempotent "ARRIVED" işaretlemesi.
#
# is_finished SADECE center_uav.orbit_loop_start_idx/current_idx/
# total_points'e bakan saf bir property (physics.py) — gerçek CoordinatedUAV
# Engine'i (CSV/DEM okuyan ağır kurucu) İNŞA ETMEDEN, property'yi hafif bir
# sahte (fake) center_uav taşıyan nesne üzerinde çağırıyoruz (test_orphan_
# cleanup.py'nin sentinel-nesne deseniyle aynı ruhta).
import pytest

import physics
import simulation
import state


class _FakeCenterUav:
    def __init__(self, current_idx, total_points, orbit_loop_start_idx=None, post_takeoff_behavior=None):
        self.current_idx = current_idx
        self.total_points = total_points
        self.orbit_loop_start_idx = orbit_loop_start_idx
        self.post_takeoff_behavior = post_takeoff_behavior


class _FakeSwarm:
    """physics.SwarmEngine.is_finished'in GERÇEK property mantığını, ağır
    __init__ (CSV/DEM) olmadan çalıştırmak için — bkz. dosya başı notu."""
    def __init__(self, current_idx, total_points, orbit_loop_start_idx=None, post_takeoff_behavior=None):
        self.center_uav = _FakeCenterUav(current_idx, total_points, orbit_loop_start_idx, post_takeoff_behavior)

    is_finished = physics.SwarmEngine.is_finished


def test_is_finished_false_rota_devam_ederken():
    swarm = _FakeSwarm(current_idx=5, total_points=10)
    assert swarm.is_finished is False


def test_is_finished_true_lider_sona_ulasinca():
    swarm = _FakeSwarm(current_idx=10, total_points=10)
    assert swarm.is_finished is True


def test_is_finished_current_idx_toplami_asarsa_da_true():
    # update()'in son adımı total_points'i AŞABİLİR (>=) — >= karşılaştırması
    # ile bu durum da "bitti" sayılmalı.
    swarm = _FakeSwarm(current_idx=11, total_points=10)
    assert swarm.is_finished is True


def test_is_finished_orbit_mission_asla_true_olmaz():
    # Lider rotanın sonuna ulaşmış olsa BİLE orbit_loop_start_idx VERİLMİŞSE
    # (get_derived_metrics'teki "orbit asla DONE olmaz" kuralıyla AYNI)
    # is_finished HER ZAMAN False olmalı.
    swarm = _FakeSwarm(current_idx=10, total_points=10, orbit_loop_start_idx=3)
    assert swarm.is_finished is False


@pytest.mark.parametrize("behavior", ["LOITER", "CONTINUE", "CLIMB_THEN_LOITER"])
def test_is_finished_false_when_post_takeoff_behavior_set_even_at_route_end(behavior):
    # Regression test: a Takeoff mission with post_takeoff_behavior set must
    # NEVER report finished once the drawn route ends — update() transitions
    # it into that behavior (hold/continue/climb forever) at EXACTLY this
    # same current_idx>=total_points condition. Before this fix, is_finished
    # went True on that same tick, routes.py's websocket_telemetry closed the
    # WS immediately, and not a single hold/continue/climb frame was ever
    # sent ("after take off plans doesn't work").
    swarm = _FakeSwarm(current_idx=10, total_points=10, post_takeoff_behavior=behavior)
    assert swarm.is_finished is False


def test_is_finished_true_when_post_takeoff_behavior_is_none_default_freeze():
    # Every other command type (post_takeoff_behavior always None) keeps its
    # existing, unchanged behavior — this is not a blanket "Takeoff never
    # finishes," only "Takeoff with an explicit post-takeoff behavior".
    swarm = _FakeSwarm(current_idx=10, total_points=10, post_takeoff_behavior=None)
    assert swarm.is_finished is True


@pytest.fixture(autouse=True)
def _clean_state():
    """test_orphan_cleanup.py'nin izolasyon desenini izler — paylaşılan
    state'e sızıntı olmasın."""
    saved = (dict(state.active_missions), dict(state.mission_statuses), dict(state.mission_arrived_at))
    state.active_missions.clear()
    state.mission_statuses.clear()
    state.mission_arrived_at.clear()
    yield
    (am, ms, ma) = saved
    state.active_missions.clear(); state.active_missions.update(am)
    state.mission_statuses.clear(); state.mission_statuses.update(ms)
    state.mission_arrived_at.clear(); state.mission_arrived_at.update(ma)


def test_mark_arrived_missions_biten_missioni_isaretler():
    state.active_missions["bitti"] = _FakeSwarm(current_idx=10, total_points=10)
    simulation._mark_arrived_missions()
    assert state.mission_statuses["bitti"] == "ARRIVED"
    assert "bitti" in state.mission_arrived_at


def test_mark_arrived_missions_devam_eden_missioni_isaretlemez():
    state.active_missions["devam"] = _FakeSwarm(current_idx=3, total_points=10)
    simulation._mark_arrived_missions()
    assert "devam" not in state.mission_statuses
    assert "devam" not in state.mission_arrived_at


def test_mark_arrived_missions_orbit_missioni_asla_isaretlemez():
    state.active_missions["cember"] = _FakeSwarm(current_idx=10, total_points=10, orbit_loop_start_idx=0)
    simulation._mark_arrived_missions()
    assert "cember" not in state.mission_statuses
    assert "cember" not in state.mission_arrived_at


def test_mark_arrived_missions_idempotent_zaman_damgasi_korunur():
    swarm = _FakeSwarm(current_idx=10, total_points=10)
    state.active_missions["bitti"] = swarm
    simulation._mark_arrived_missions()
    first_ts = state.mission_arrived_at["bitti"]

    # Aynı mission'a tekrar tekrar tick atılsa da (50Hz'de HER tick çağrılıyor)
    # damga İLK varış anında SABİT kalmalı, her tick'te yeniden yazılmamalı.
    simulation._mark_arrived_missions()
    simulation._mark_arrived_missions()
    assert state.mission_arrived_at["bitti"] == first_ts
    assert state.mission_statuses["bitti"] == "ARRIVED"
