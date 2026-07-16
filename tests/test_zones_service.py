"""Adim 7-8: zone maskesi (idempotent) + cold-load/hot service + regresyon seti."""
import numpy as np
import pytest

from route_core.config import PlannerConfig
from route_core.gridgraph import build_grid
from route_core.offline import build_store
from route_core.service import PlannerService
from route_core.tileprovider import SQLiteTileProvider
from route_core.zonemask import ZoneMaskManager
from route_core.zones import NoFlyZone


@pytest.fixture
def small_cfg():
    return PlannerConfig(
        grid_spacing_m=1000.0,
        alt_layers_m=(1000.0, 1500.0, 2000.0, 2500.0, 3000.0),
        ceiling_m=3000.0,
        tile_size_m=8000.0,
        load_margin_m=2000.0,
    )


@pytest.fixture
def graph(hill_terrain, small_cfg):
    return build_grid(hill_terrain, small_cfg, (0, 0, 20_000, 20_000), origin_xy=(0, 0))


@pytest.fixture
def service(hill_terrain, small_cfg, tmp_path):
    db = tmp_path / "svc.db"
    build_store(
        (0, 0, 20_000, 20_000), small_cfg, db,
        terrain_fn=lambda bbox: hill_terrain, origin_xy=(0, 0),
    )
    return PlannerService(
        SQLiteTileProvider(db), terrain_fn=lambda bbox: hill_terrain, cfg=small_cfg
    )


ZONE = NoFlyZone("nfz1", [(8000, 2000), (12_000, 2000), (12_000, 6000), (8000, 6000)])


# ---------- zone maskesi ----------

def test_zone_add_remove_idempotent(graph, small_cfg):
    """Regresyon 7: add/remove idempotent (refcount); graph eski haline doner."""
    zm = ZoneMaskManager(graph, small_cfg)
    assert not zm.blocked_nodes.any() and not zm.blocked_edges.any()
    assert zm.add(ZONE) is True
    n_blocked = zm.blocked_nodes.sum()
    e_blocked = zm.blocked_edges.sum()
    assert n_blocked > 0 and e_blocked > 0
    assert zm.add(ZONE) is False  # ikinci ekleme no-op
    assert zm.blocked_nodes.sum() == n_blocked
    assert zm.remove("nfz1") is True
    assert not zm.blocked_nodes.any() and not zm.blocked_edges.any()
    assert zm.remove("nfz1") is False  # ikinci silme no-op
    assert not zm.blocked_nodes.any()


def test_zone_masks_only_relevant_nodes(graph, small_cfg):
    """Invariant 5: yalnizca ilgili node/edge maskelenir."""
    zm = ZoneMaskManager(graph, small_cfg)
    zm.add(ZONE)
    blocked_xyz = graph.xyz[zm.blocked_nodes]
    buf = small_cfg.horizontal_buffer_m
    assert np.all(blocked_xyz[:, 0] >= 8000 - buf - 1)
    assert np.all(blocked_xyz[:, 0] <= 12_000 + buf + 1)
    assert np.all(blocked_xyz[:, 1] >= 2000 - buf - 1)
    assert np.all(blocked_xyz[:, 1] <= 6000 + buf + 1)


# ---------- servis ----------

def test_service_plan_ready_and_safe(service):
    r = service.plan((1000, 1000, 1000), (19_000, 19_000, 1200))
    assert r["state"] == "READY", r["error_details"]
    assert r["route"], "rota bos"
    assert r["total_length_m"] > 0
    assert r["route_direct_ratio"] >= 1.0
    t = r["stats"]["timings"]
    assert set(t) >= {"cold_load_s", "attach_s", "astar_s", "gate_s",
                      "shortcut_s", "fillet_s", "final_validation_s"}


def test_hot_service_no_reload(service):
    r1 = service.plan((1000, 1000, 1000), (19_000, 19_000, 1200))
    assert r1["stats"]["timings"]["cold_load_s"] > 0
    r2 = service.plan((2000, 3000, 1000), (18_000, 17_000, 1200))
    assert r2["stats"]["timings"]["cold_load_s"] == 0.0  # sicak: reload yok


def test_tile_lru_hits_and_corridor_is_narrower_than_bbox(service):
    provider = service.provider
    bbox = (0, 0, 20_000, 20_000)
    provider.get_tiles(bbox)
    before = provider.cache_stats()
    provider.get_tiles(bbox)
    after = provider.cache_stats()
    assert after["hits_total"] > before["hits_total"]

    corridor = provider.corridor_tile_coords([(0, 0), (20_000, 20_000)], 1_000.0)
    rectangular = provider.store.tile_coords_for_bbox((-1_000, -1_000, 21_000, 21_000), provider.meta)
    assert 0 < len(corridor) < len(rectangular)


def test_determinism(service):
    """Regresyon (belge §14): ayni sorgu ayni sonucu uretmeli."""
    a = service.plan((1000, 1000, 1000), (19_000, 19_000, 1200), mission_id="m")
    b = service.plan((1000, 1000, 1000), (19_000, 19_000, 1200), mission_id="m")
    assert a["route"] == b["route"]
    assert a["total_length_m"] == b["total_length_m"]
    assert a["total_energy"] == b["total_energy"]


def test_no_state_leak_between_missions(service):
    """Regresyon 3: ardisik sorgular birbirine sizmaz (zone'lu gorevden sonra
    zone'suz gorev eski sonucu birebir uretir)."""
    base = service.plan((1000, 1000, 1000), (19_000, 3000, 1000))
    service.add_zone(NoFlyZone("mid", [(8000, 0), (12_000, 0), (12_000, 6000), (8000, 6000)]))
    with_zone = service.plan((1000, 1000, 1000), (19_000, 3000, 1000))
    service.remove_zone("mid")
    after = service.plan((1000, 1000, 1000), (19_000, 3000, 1000))
    assert base["state"] == after["state"] == "READY"
    assert base["route"] == after["route"], "zone kaldirilinca graph eski haline donmeli"
    if with_zone["state"] == "READY":
        assert with_zone["route"] != base["route"]
        assert with_zone["total_length_m"] > base["total_length_m"]


def test_endpoint_edge_rejected_in_zone(service):
    """Regresyon 4: endpoint aktif zone icindeyse baglanti reddedilir (FAILED)."""
    service.add_zone(ZONE)
    r = service.plan((10_000, 4000, 1500), (19_000, 19_000, 1200))
    assert r["state"] == "FAILED"
    assert "NoPath" in r["error_details"]
    service.remove_zone("nfz1")
    r2 = service.plan((10_000, 4000, 1500), (19_000, 19_000, 1200))
    assert r2["state"] == "READY"


def test_route_avoids_active_zone(service, small_cfg):
    service.add_zone(ZONE)
    r = service.plan((1000, 4000, 1500), (19_000, 4000, 1500))
    service.remove_zone("nfz1")
    if r["state"] != "READY":
        pytest.skip("zone ile cozum bulunamadi (grid cozunurlugu)")
    infl = ZONE.inflated(small_cfg)
    for seg in r["route"]:
        if seg["type"] == "line":
            assert not infl.blocks_segment(seg["from"], seg["to"]), seg


def test_wgs84_export(service, small_cfg):
    r = service.plan((1000, 1000, 1000), (19_000, 19_000, 1200))
    w = service.to_wgs84(r)
    first = w["route"][0]
    assert "from_wgs84" in first
    lon, lat, z = first["from_wgs84"]
    # sentetik metrik koordinatlar LCC origin cevresinde -> Turkiye civari
    assert 20 < lon < 50 and 30 < lat < 45
