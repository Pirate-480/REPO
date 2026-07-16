"""Adim 1 temel katman testleri: config, terrain, validator, zone, enerji."""
import math

import numpy as np
import pytest

from route_core.config import PlannerConfig, G
from route_core.energy import e_min_per_m, edge_cost, edge_costs, heuristic, isa_density, p_level
from route_core.terrain import TerrainGrid
from route_core.validate import Validator
from route_core.zones import NoFlyZone


# ---------- config ----------

def test_r_min_formula(cfg):
    expected = cfg.v_cruise_mps**2 / (G * math.tan(math.radians(cfg.max_bank_deg)))
    assert cfg.r_min_m == pytest.approx(expected)
    assert cfg.r_min_m > 0


def test_config_immutable(cfg):
    with pytest.raises(Exception):
        cfg.ceiling_m = 9999.0


def test_horizontal_buffer_sum(cfg):
    assert cfg.horizontal_buffer_m == pytest.approx(
        cfg.vehicle_radius_m + cfg.horizontal_safety_distance_m
        + cfg.position_uncertainty_m + cfg.zone_extra_safety_margin_m
        + cfg.formation_radius_m
    )


# ---------- terrain ----------

def test_bilinear_exact_at_nodes():
    z = np.array([[0.0, 10.0], [20.0, 30.0]], np.float32)
    t = TerrainGrid(0, 0, 100.0, z)
    assert t.sample_one(0, 0) == pytest.approx(0.0)
    assert t.sample_one(100, 0) == pytest.approx(10.0)
    assert t.sample_one(0, 100) == pytest.approx(20.0)
    assert t.sample_one(50, 50) == pytest.approx(15.0)


def test_sample_clips_outside():
    z = np.array([[1.0, 2.0], [3.0, 4.0]], np.float32)
    t = TerrainGrid(0, 0, 100.0, z)
    assert t.sample_one(-500, -500) == pytest.approx(1.0)
    assert t.sample_one(9999, 9999) == pytest.approx(4.0, abs=1e-3)


# ---------- validator: nokta ----------

def test_point_below_clearance_rejected(flat_terrain, cfg):
    v = Validator(flat_terrain, cfg)
    assert not v.point_ok((1000, 1000, 500 + cfg.vertical_clearance_m - 1))
    assert v.point_ok((1000, 1000, 500 + cfg.vertical_clearance_m + 1))


def test_point_above_ceiling_rejected(flat_terrain, cfg):
    v = Validator(flat_terrain, cfg)
    assert not v.point_ok((1000, 1000, cfg.ceiling_m + 1))


# ---------- validator: segment ----------

def test_gamma_limit(flat_terrain, cfg):
    v = Validator(flat_terrain, cfg)
    # 1000 m yatay, gamma tam sinirda ve biraz ustunde
    dz_ok = 1000 * math.tan(cfg.max_gamma_rad * 0.99)
    dz_bad = 1000 * math.tan(cfg.max_gamma_rad * 1.05)
    p0 = (0, 0, 1000.0)
    assert v.segment_ok(p0, (1000, 0, 1000 + dz_ok))
    assert not v.segment_ok(p0, (1000, 0, 1000 + dz_bad))


def test_los_through_hill_rejected(hill_terrain, cfg):
    # Bu test 2700 m emniyetli hattini sinar; genel varsayilan ceiling daha
    # dusuk tutulsa bile testin fiziksel on kosulu acikca burada belirtilir.
    v = Validator(hill_terrain, PlannerConfig(ceiling_m=3000.0))
    # tepe ~2500 m; 1500 m'de tepenin icinden gecen segment
    assert not v.segment_ok((2000, 10_000, 1500), (18_000, 10_000, 1500))
    # ayni hat tavana yakin gecerse guvenli (2500+100 uzeri) — ceiling icinde
    assert v.segment_ok((2000, 10_000, 2700), (18_000, 10_000, 2700))


def test_segments_ok_vectorized_matches_scalar(hill_terrain, cfg):
    v = Validator(hill_terrain, cfg)
    rng = np.random.default_rng(42)
    P0 = np.column_stack([
        rng.uniform(0, 20_000, 200), rng.uniform(0, 20_000, 200), rng.uniform(600, 4500, 200)
    ])
    P1 = P0 + np.column_stack([
        rng.uniform(-3000, 3000, 200), rng.uniform(-3000, 3000, 200), rng.uniform(-500, 500, 200)
    ])
    vec = v.segments_ok(P0, P1)
    for i in range(200):
        assert vec[i] == v.segment_ok(P0[i], P1[i]), f"mismatch at {i}"


# ---------- zone ----------

def test_zone_blocks_point_and_segment(cfg):
    z = NoFlyZone("z1", [(0, 0), (1000, 0), (1000, 1000), (0, 1000)]).inflated(cfg)
    assert z.blocks_point(500, 500, 1000)
    # tampon disinda
    far = 1000 + cfg.horizontal_buffer_m + 10
    assert not z.blocks_point(far, far, 1000)
    # kesen segment
    assert z.blocks_segment((-2000, 500, 1000), (3000, 500, 1000))
    assert not z.blocks_segment((-2000, far, 1000), (3000, far, 1000))


def test_zone_altitude_band(cfg):
    z = NoFlyZone("z2", [(0, 0), (1000, 0), (1000, 1000), (0, 1000)], zmin=0, zmax=2000).inflated(cfg)
    assert z.blocks_point(500, 500, 1500)
    assert not z.blocks_point(500, 500, 2500)
    assert not z.blocks_segment((500, 500, 2500), (600, 600, 2600))


def test_validator_zone_integration(flat_terrain, cfg):
    v = Validator(flat_terrain, cfg)
    zones = [NoFlyZone("z", [(4000, 4000), (6000, 4000), (6000, 6000), (4000, 6000)]).inflated(cfg)]
    assert not v.segment_ok((0, 5000, 1000), (10_000, 5000, 1000), zones)
    assert v.segment_ok((0, 5000, 1000), (10_000, 5000, 1000))  # zone'suz gecer


# ---------- enerji ----------

def test_isa_density_decreases():
    assert isa_density(0) == pytest.approx(1.225, abs=1e-3)
    assert isa_density(4000) < isa_density(2000) < isa_density(0)


def test_high_cruise_cheaper_parasitic(cfg):
    # ayni yatay mesafe: yuksek irtifada seviye ucus daha ucuz olmali
    # (parasitic baskin TEST ucagi varsayiminda). RouteCore aerodinamik katsayilari
    # henuz kalibre edilmediginden bu genel model testi RouteCore runtime config'ine
    # bagli olmamali.
    test_cfg = PlannerConfig(mass_kg=25.0, v_cruise_mps=30.0)
    e_low = edge_cost((0, 0, 1000), (10_000, 0, 1000), test_cfg)
    e_high = edge_cost((0, 0, 4000), (10_000, 0, 4000), test_cfg)
    assert e_high < e_low


def test_climb_costs_descent_credits(cfg):
    level = edge_cost((0, 0, 2000), (5000, 0, 2000), cfg)
    climb = edge_cost((0, 0, 2000), (5000, 0, 2500), cfg)
    desc = edge_cost((0, 0, 2500), (5000, 0, 2000), cfg)
    assert climb > level
    assert desc < level
    assert desc > 0  # taban kirpma: asla negatif/net uretim yok


def test_edge_costs_always_positive(cfg):
    rng = np.random.default_rng(7)
    P0 = np.column_stack([rng.uniform(0, 1e5, 500), rng.uniform(0, 1e5, 500), rng.uniform(500, 4500, 500)])
    P1 = P0 + np.column_stack([rng.uniform(-5000, 5000, 500), rng.uniform(-5000, 5000, 500), rng.uniform(-1500, 1500, 500)])
    assert np.all(edge_costs(P0, P1, cfg) > 0)


def test_e_min_is_lower_bound_over_v_and_rho(cfg):
    emin = e_min_per_m(cfg)
    for h in (0, 1000, 2500, 4500):
        rho = float(isa_density(h))
        for v in np.linspace(8, 80, 100):
            assert p_level(v, rho, cfg) / v >= emin - 1e-9


def test_heuristic_admissible_on_random_paths(cfg):
    """h(start,goal) hicbir rastgele coklu-edge yolun gercek maliyetini asmasin."""
    rng = np.random.default_rng(123)
    for _ in range(300):
        k = rng.integers(2, 8)
        pts = np.column_stack([
            rng.uniform(0, 50_000, k), rng.uniform(0, 50_000, k), rng.uniform(500, 4500, k)
        ])
        true_cost = float(np.sum(edge_costs(pts[:-1], pts[1:], cfg)))
        h = heuristic(pts[0], pts[-1], cfg)
        assert h <= true_cost + 1e-6, f"h={h} > cost={true_cost}"


def test_heuristic_zero_at_goal(cfg):
    g = np.array([1000.0, 2000.0, 3000.0])
    assert heuristic(g, g, cfg) == pytest.approx(0.0, abs=1e-9)
