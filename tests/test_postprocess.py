"""Adim 5-6: raw-path gate, cok-gecisli shortcut, kose-bazli fillet."""
import math

import numpy as np
import pytest

from route_core.config import PlannerConfig
from route_core.errors import NoSafeRawPathError
from route_core.postprocess import (
    ArcSeg,
    LineSeg,
    fillet_path,
    final_validate,
    raw_path_gate,
    route_points,
    shortcut_multipass,
)
from route_core.validate import Validator
from route_core.zones import NoFlyZone


@pytest.fixture
def v_flat(flat_terrain, cfg):
    return Validator(flat_terrain, cfg)


# ---------- raw-path gate ----------

def test_gate_rejects_underground_path(v_flat, cfg):
    """Regresyon 2: bilincli gecersiz raw path gate tarafindan reddedilir."""
    pts = np.array([[0, 0, 1000], [5000, 0, 400], [10_000, 0, 1000]], float)
    with pytest.raises(NoSafeRawPathError):
        raw_path_gate(pts, v_flat)


def test_gate_rejects_zone_crossing(v_flat, cfg):
    zones = [NoFlyZone("z", [(4000, -1000), (6000, -1000), (6000, 1000), (4000, 1000)]).inflated(cfg)]
    pts = np.array([[0, 0, 1000], [10_000, 0, 1000]], float)
    with pytest.raises(NoSafeRawPathError):
        raw_path_gate(pts, v_flat, zones)
    raw_path_gate(pts, v_flat)  # zone'suz gecer


# ---------- shortcut ----------

def test_shortcut_removes_zigzag_multipass(v_flat):
    """Cok gecis: tek greedy gecisin birakacagi noktalar da temizlenmeli."""
    xs = np.arange(0, 10_001, 1000, dtype=float)
    ys = np.where((np.arange(len(xs)) % 2) == 0, 0.0, 800.0)
    pts = np.column_stack([xs, ys, np.full(len(xs), 1000.0)])
    out = shortcut_multipass(pts, v_flat)
    assert len(out) == 2  # duz arazide dumduz cozulmeli
    assert np.allclose(out[0], pts[0]) and np.allclose(out[-1], pts[-1])


def test_shortcut_respects_obstacle(hill_terrain, cfg):
    v = Validator(hill_terrain, cfg)
    # tepenin iki yaninda dolasan yol: kestirme tepe icinden gecemez
    pts = np.array([
        [2000, 2000, 1200], [2000, 10_000, 1200], [2000, 18_000, 1200],
        [10_000, 18_000, 1200], [18_000, 18_000, 1200],
    ], float)
    out = shortcut_multipass(pts, v)
    ok, why = v.path_ok(out)
    assert ok, why
    assert len(out) >= 3  # dogrudan (2000,2000)->(18000,18000) tepeyi keser


# ---------- fillet ----------

def zigzag_path():
    return np.array([
        [0, 0, 1000], [4000, 0, 1000], [6000, 3000, 1000],
        [10_000, 3000, 1000], [14_000, 0, 1000], [18_000, 0, 1000],
    ], float)


def test_fillet_produces_arcs_at_rmin(v_flat, cfg):
    route = fillet_path(zigzag_path(), v_flat, cfg)
    arcs = [s for s in route if isinstance(s, ArcSeg)]
    assert len(arcs) == 4  # 4 ic kose
    for a in arcs:
        assert a.radius == pytest.approx(cfg.r_min_m)
    final_validate(route, v_flat)  # tumu gecerli


def test_fillet_continuity(v_flat, cfg):
    """Segment uclari birbirine deymeli (sureklilik)."""
    route = fillet_path(zigzag_path(), v_flat, cfg)
    for a, b in zip(route[:-1], route[1:]):
        pa = a.p1 if isinstance(a, LineSeg) else a.end
        pb = b.p0 if isinstance(b, LineSeg) else b.start
        assert np.linalg.norm(pa - pb) < 0.5, f"sureklilik kopugu: {pa} vs {pb}"


class _CornerHostileValidator(Validator):
    """Belirli bir kose cevresindeki YAY orneklerini reddeden validator —
    'kasitli bozulan kose' senaryosu (regresyon 6)."""

    def __init__(self, terrain, cfg, hostile_xy, radius=1500.0):
        super().__init__(terrain, cfg)
        self.hxy = np.asarray(hostile_xy, float)
        self.r = radius

    def sampled_points_ok(self, pts, zones=None):
        pts = np.asarray(pts, float)
        d = np.linalg.norm(pts[:, :2] - self.hxy[None], axis=1)
        if np.any(d < self.r):
            return False
        return super().sampled_points_ok(pts, zones)


def test_fillet_corner_isolation(flat_terrain, cfg):
    """Regresyon 6: bir kose kasitli bozulunca digerlerinin yaylari korunur;
    rota-geneli pruned fallback YASAK."""
    pts = zigzag_path()
    hostile = pts[2, :2]  # 2. ic kose (6000,3000) bozuk
    v = _CornerHostileValidator(flat_terrain, cfg, hostile)
    route = fillet_path(pts, v, cfg)
    arcs = [s for s in route if isinstance(s, ArcSeg)]
    assert len(arcs) == 3, "diger 3 kosenin yayi korunmali"
    # bozuk kose keskin: (6000,3000) noktasi rotada birebir gecmeli
    all_pts = route_points(route)
    d = np.linalg.norm(all_pts[:, :2] - hostile[None], axis=1)
    assert d.min() < 1.0, "bozuk kose keskin nokta olarak kalmali"


def test_fillet_arc_itself_sampled_not_chord(cfg):
    """Yayin kirisi guvenli gorunurken yayin kendisi araziyi kesiyorsa yay
    reddedilmeli (kiris kontrolu S2 'collision veriyor' kok nedeniydi).

    Kurgu: 90 derece kose (0,0); R_min yayinin orta noktasi (~-47,47) uzerine
    dar bir arazi spike'i konur. Kiris spike'tan ~42 m uzaktan gecer (guvenli
    gorunur), yayin kendisi spike'in ustunden gecer (guvensiz). Dogru davranis:
    r=R_min yayi reddedilir, kucuk r ile yeniden denenir ve kabul edilen rota
    final validation'dan gecer."""
    from route_core.terrain import TerrainGrid

    res = 10.0
    n = 241  # -1200..1200
    xs = -1200 + np.arange(n) * res
    X, Y = np.meshgrid(xs, xs, indexing="xy")
    spike = 1500.0 * np.exp(-(((X + 47) ** 2 + (Y - 47) ** 2) / (2 * 15.0**2)))
    tg = TerrainGrid(-1200, -1200, res, (500.0 + spike).astype(np.float32))
    v = Validator(tg, cfg)

    pts = np.array([[-1000, 0, 1000], [0, 0, 1000], [0, 1000, 1000]], float)
    ok, why = v.path_ok(pts)
    assert ok, why  # keskin kose ve segmentler guvenli

    # R_min yayinin KIRISI guvenli gorunuyor (kiris kontrolu yaniltici olurdu)
    import math as _m
    r = cfg.r_min_m
    d = r * _m.tan(_m.pi / 4)
    t1 = np.array([-d, 0.0, 1000.0])
    t2 = np.array([0.0, d, 1000.0])
    assert v.segment_ok(t1, t2), "kurgu hatasi: kiris guvenli olmali"

    route = fillet_path(pts, v, cfg)
    final_validate(route, v)  # kabul edilen her yay kendisi orneklenerek gecti
    arcs = [s for s in route if isinstance(s, ArcSeg)]
    if arcs:  # yay kabul edildiyse kuculmus r ile olmali (R_min yayi spike'a basar)
        assert arcs[0].radius < cfg.r_min_m


def test_final_validate_catches_bad_arc(v_flat, cfg, flat_terrain):
    bad = [
        LineSeg(np.array([0, 0, 1000.0]), np.array([1000, 0, 1000.0])),
        ArcSeg(center_xy=np.array([1000.0, 200.0]), radius=200.0,
               a0=-math.pi / 2, a1=math.pi / 2, z=550.0),  # clearance alti
    ]
    with pytest.raises(NoSafeRawPathError):
        final_validate(bad, Validator(flat_terrain, cfg))
