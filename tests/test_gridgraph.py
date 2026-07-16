"""Adim 2: 3B grid uretimi — node filtresi ve statik edge dogrulama testleri."""
import numpy as np
import pytest

from route_core.config import PlannerConfig
from route_core.gridgraph import build_grid, climb_offsets
from route_core.validate import Validator


@pytest.fixture
def small_cfg():
    return PlannerConfig(
        grid_spacing_m=1000.0,
        alt_layers_m=(1000.0, 1500.0, 2000.0, 2500.0, 3000.0),
        ceiling_m=3000.0,
    )


def test_node_filter_respects_terrain_and_ceiling(hill_terrain, small_cfg):
    g = build_grid(hill_terrain, small_cfg, (0, 0, 20_000, 20_000))
    assert g.n_nodes > 0
    v = Validator(hill_terrain, small_cfg)
    # her node gecerli olmali
    for i in range(g.n_nodes):
        assert v.point_ok(g.xyz[i]), f"node {i} = {g.xyz[i]} gecersiz"
    # tepe merkezinin ustunde alcak katman node'u olmamali (terrain ~2500)
    center = g.xyz[(np.abs(g.xyz[:, 0] - 10_000) < 500) & (np.abs(g.xyz[:, 1] - 10_000) < 500)]
    assert np.all(center[:, 2] >= 2500), "tepe ustunde alcak node dogmus"


def test_every_stored_edge_is_statically_safe(hill_terrain, small_cfg):
    """Invariant 1: store'a giren her edge LoS+gamma+clearance+ceiling guvenli."""
    g = build_grid(hill_terrain, small_cfg, (0, 0, 20_000, 20_000))
    assert g.n_edges > 0
    v = Validator(hill_terrain, small_cfg)
    src = np.repeat(np.arange(g.n_nodes), np.diff(g.indptr))
    ok = v.segments_ok(g.xyz[src], g.xyz[g.indices])
    assert np.all(ok), f"{np.sum(~ok)} guvensiz edge store'da!"


def test_edges_have_positive_costs_and_asymmetry(hill_terrain, small_cfg):
    g = build_grid(hill_terrain, small_cfg, (0, 0, 20_000, 20_000))
    assert np.all(g.weights > 0)
    # tirmanis edge'i ile ters inis edge'inin maliyeti farkli olmali
    src = np.repeat(np.arange(g.n_nodes), np.diff(g.indptr))
    dz = g.xyz[g.indices][:, 2] - g.xyz[src][:, 2]
    climb_i = np.nonzero(dz > 0)[0]
    assert len(climb_i) > 0, "hic tirmanis edge'i yok"
    i = climb_i[0]
    u, vtx = src[i], g.indices[i]
    # ters edge'i bul
    s, e = g.indptr[vtx], g.indptr[vtx + 1]
    rev = np.nonzero(g.indices[s:e] == u)[0]
    assert len(rev) == 1
    assert g.weights[i] > g.weights[s + rev[0]]


def test_climb_offsets_satisfy_gamma(small_cfg):
    import math
    offs = climb_offsets(small_cfg, 500.0)
    assert offs
    for di, dj in offs:
        lh = math.hypot(di, dj) * small_cfg.grid_spacing_m
        gamma = math.atan2(500.0, lh)
        assert gamma <= small_cfg.max_gamma_rad + 1e-9


def test_graph_connectivity_reasonable(flat_terrain, small_cfg):
    """Duz arazide grid iyi bagli olmali (ortalama derece > 10)."""
    g = build_grid(flat_terrain, small_cfg, (0, 0, 20_000, 20_000))
    assert g.n_edges / g.n_nodes > 10
    assert g.meta["validated_static"] and g.meta["csr_static_validated"]
