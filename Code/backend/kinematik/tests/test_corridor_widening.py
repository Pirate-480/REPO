# kinematik/tests/test_corridor_widening.py
# Regresyon guvencesi: uav/service.py#PlannerService.plan()'in A* NoPathError
# aldiginda koridoru W,2W,4W,8W genisleterek yeniden denemesi (corridor_
# max_expansions=3, bkz. uav/config.py) hic test edilmiyordu. Bu dosya (a)
# genisletmenin gercekten TETIKLENDIGINI ve dogru sayildigini, (b) genisletme
# TUKENIP mission basarisiz olsa BILE bu bilginin artik stats'ta kaybolmadigini
# (bkz. service.py'nin FAILED dalina eklenen corridor_widening_count/
# corridor_width_m), (c) ZoneMaskManager'in zone'suz gorevlerde artik O(n_edges)
# _src dizisini BOSA kurmadigini dogrular. astar/attach_endpoints/postprocess
# adimlari gercek geometri/terrain kurmadan MONKEYPATCH'lenir — bu dosyanin
# kapsami SADECE widening-retry sayma/raporlama mantigi, arama algoritmasinin
# kendisi degil.
import types

import numpy as np
import pytest

import skypath.service as service_mod
from skypath.config import PlannerConfig
from skypath.errors import NoPathError
from skypath.postprocess import LineSeg
from skypath.service import PlannerService
from skypath.zonemask import ZoneMaskManager


def _fake_graph():
    return types.SimpleNamespace(
        n_nodes=2, meta={"tile_cache": {}},
        xyz=np.array([[0.0, 0.0, 0.0], [100.0, 0.0, 0.0]]),
    )


def _make_service():
    cfg = PlannerConfig()
    svc = PlannerService(provider=None, terrain_fn=lambda bbox: None, cfg=cfg)

    def fake_ensure_corridor(self, start, goal, half_width_m):
        self.graph = _fake_graph()
        self.terrain = None
        self.validator = None
        self.zones = types.SimpleNamespace(active_zones=[], blocked_nodes=None, blocked_edges=None)
        self.tree = None
        self.region = (0.0, 0.0, 1.0, 1.0)
        self._corridor_tiles = frozenset()
        self.last_load_breakdown = {"reused_superset": False, "tiles": 0}
        return True

    svc.ensure_corridor = types.MethodType(fake_ensure_corridor, svc)
    return svc


@pytest.fixture(autouse=True)
def _fake_plan_collaborators(monkeypatch):
    """attach_endpoints/astar/postprocess adimlarini gercek geometriye
    ihtiyac duymayan sabit degerlerle degistirir — bu dosya sadece
    PlannerService.plan()'in widening-retry SAYMA/RAPORLAMA mantigini
    hedefler, arama algoritmasinin kendisini degil."""
    def fake_attach_endpoints(graph, tree, validator, cfg, start, goal, zones=None, blocked=None, incoming_heading=None):
        return {}, {}, 0, 1

    monkeypatch.setattr(service_mod, "attach_endpoints", fake_attach_endpoints)
    monkeypatch.setattr(service_mod, "raw_path_gate", lambda pts, validator, active: None)
    monkeypatch.setattr(service_mod, "shortcut_multipass", lambda pts, validator, active: pts)
    monkeypatch.setattr(
        service_mod, "fillet_path",
        lambda pts, validator, cfg, active: [LineSeg(np.array([0.0, 0.0, 0.0]), np.array([100.0, 0.0, 0.0]))],
    )
    monkeypatch.setattr(service_mod, "final_validate", lambda route, validator, active: None)


def test_plan_retries_with_wider_corridor_after_nopatherror(monkeypatch):
    call_count = {"n": 0}

    def fake_astar(graph, cfg, sid, gid, **kwargs):
        call_count["n"] += 1
        if call_count["n"] <= 2:
            raise NoPathError("forced test failure")
        return [0, 1], 10.0, 5

    monkeypatch.setattr(service_mod, "astar", fake_astar)
    svc = _make_service()

    result = svc.plan(np.array([0.0, 0.0, 0.0]), np.array([100.0, 0.0, 0.0]))

    assert result["state"] == "READY"
    assert call_count["n"] == 3  # failed twice, succeeded on the 3rd (2 widenings)
    assert result["stats"]["corridor_widening_count"] == 2
    assert result["stats"]["corridor_width_m"] == pytest.approx(svc.cfg.corridor_half_width_m * 4)


def test_plan_gives_up_after_max_expansions_and_still_reports_widening_state(monkeypatch):
    def fake_astar(graph, cfg, sid, gid, **kwargs):
        raise NoPathError("forced test failure — never succeeds")

    monkeypatch.setattr(service_mod, "astar", fake_astar)
    svc = _make_service()

    result = svc.plan(np.array([0.0, 0.0, 0.0]), np.array([100.0, 0.0, 0.0]))

    assert result["state"] == "FAILED"
    # Regression: before this session, the FAILED branch's stats dict only
    # carried `timings` — corridor_widening_count/corridor_width_m were
    # silently dropped exactly in the case (total failure) where knowing how
    # much widening was already tried matters most.
    assert result["stats"]["corridor_widening_count"] == svc.cfg.corridor_max_expansions
    assert result["stats"]["corridor_width_m"] == pytest.approx(
        svc.cfg.corridor_half_width_m * (2 ** svc.cfg.corridor_max_expansions)
    )


def test_plan_does_not_widen_below_the_configured_cap(monkeypatch):
    call_count = {"n": 0}

    def fake_astar(graph, cfg, sid, gid, **kwargs):
        call_count["n"] += 1
        raise NoPathError("forced test failure — never succeeds")

    monkeypatch.setattr(service_mod, "astar", fake_astar)
    svc = _make_service()

    svc.plan(np.array([0.0, 0.0, 0.0]), np.array([100.0, 0.0, 0.0]))

    # One base attempt + corridor_max_expansions retries, never more.
    assert call_count["n"] == svc.cfg.corridor_max_expansions + 1


def test_zone_mask_manager_does_not_build_src_until_first_add():
    graph = types.SimpleNamespace(
        n_nodes=2, n_edges=1,
        indptr=np.array([0, 1, 1], dtype=np.int64),
        indices=np.array([1], dtype=np.int64),
        xyz=np.array([[0.0, 0.0, 0.0], [100.0, 0.0, 0.0]]),
    )
    cfg = PlannerConfig()
    zm = ZoneMaskManager(graph, cfg)

    # Zone-less missions (the common case a NoPathError's corridor-widening
    # retry usually hits) must not pay for the O(n_edges) _src array at all.
    assert zm._src_cache is None

    # Reading _src (as _edge_mask does, only from add()) computes it lazily.
    src = zm._src
    assert src.shape == (graph.n_edges,)
    assert zm._src_cache is not None
