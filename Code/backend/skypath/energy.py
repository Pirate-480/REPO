"""Enerji maliyet modeli + admissible A* heuristic (belge §5).

Sabit kanatli guc modeli:
  P_level(v, rho) = 0.5*rho*v^3*S*C_D0  +  2*W^2 / (rho*v*S*pi*e*AR)

Tirmanis/inis:
  E_climb = W * max(0, dh)
  E_descent_credit = eta * W * min(0, dh)   (eta in [0, ~0.3])

Heuristic alt siniri:
  min_v P_level(v, rho)/v = 2*W*sqrt(C_D0 / (pi*e*AR))   — rho'dan BAGIMSIZ,
  dolayisiyla her irtifa ve her hizda gercek seviye-ucus maliyetinin alt siniri.
  Potansiyel terim: dh>0 icin W*dh (tam tirmanistan az olamaz), dh<0 icin
  eta*W*dh (maksimum kredi). Ikisi birlikte admissible (test_energy dogrular).
"""
from __future__ import annotations

import math

import numpy as np

from .config import PlannerConfig

RHO0 = 1.225  # kg/m^3, deniz seviyesi ISA


def isa_density(h_m):
    """ISA troposfer yogunluk modeli."""
    h = np.asarray(h_m, dtype=np.float64)
    return RHO0 * np.power(np.clip(1.0 - 2.25577e-5 * h, 0.05, 1.0), 4.2561)


def p_level(v: float, rho, cfg: PlannerConfig):
    """Seviye ucus gucu [W]."""
    W = cfg.weight_n
    S = cfg.wing_area_m2
    parasitic = 0.5 * rho * v**3 * S * cfg.c_d0
    induced = 2.0 * W**2 / (rho * v * S * math.pi * cfg.oswald_e * cfg.aspect_ratio)
    return parasitic + induced


def e_min_per_m(cfg: PlannerConfig) -> float:
    """En ucuz enerji/metre alt siniri: 2W*sqrt(C_D0/(pi*e*AR)). rho'dan bagimsiz."""
    return 2.0 * cfg.weight_n * math.sqrt(
        cfg.c_d0 / (math.pi * cfg.oswald_e * cfg.aspect_ratio)
    )


def edge_costs(P0: np.ndarray, P1: np.ndarray, cfg: PlannerConfig) -> np.ndarray:
    """Vektorize edge maliyeti [J]. P0, P1: (m,3).

    Maliyet kucuk pozitif tabana kirpilir (A* negatif agirlik kabul etmez);
    kirpma maliyeti artirabilecegi icin heuristic admissibility'yi bozmaz.
    """
    P0 = np.asarray(P0, dtype=np.float64)
    P1 = np.asarray(P1, dtype=np.float64)
    D = P1 - P0
    L = np.linalg.norm(D, axis=1)
    dh = D[:, 2]
    rho = isa_density(0.5 * (P0[:, 2] + P1[:, 2]))
    t = L / cfg.v_cruise_mps
    E = p_level(cfg.v_cruise_mps, rho, cfg) * t
    W = cfg.weight_n
    E += W * np.maximum(0.0, dh)
    E += cfg.descent_credit_eta * W * np.minimum(0.0, dh)
    # taban: asla negatif/sifir maliyet (A* + "net uretim yok" kurali);
    # sifir-uzunluk (cakisan nokta) edge'i icin mutlak minik taban
    return np.maximum(E, np.maximum(1e-3 * L, 1e-9))


def edge_cost(p0, p1, cfg: PlannerConfig) -> float:
    """`edge_costs`'un tek-kenar kolaylik sarmalayicisi (skalar sonuc doner)."""
    return float(edge_costs(np.asarray(p0)[None], np.asarray(p1)[None], cfg)[0])


def heuristic(xyz: np.ndarray, goal: np.ndarray, cfg: PlannerConfig) -> np.ndarray:
    """Admissible enerji heuristic. xyz: (n,3) veya (3,), goal: (3,)."""
    xyz = np.asarray(xyz, dtype=np.float64)
    single = xyz.ndim == 1
    if single:
        xyz = xyz[None]
    goal = np.asarray(goal, dtype=np.float64)
    d = np.linalg.norm(goal[None, :] - xyz, axis=1)
    dh = goal[2] - xyz[:, 2]
    W = cfg.weight_n
    pot = np.where(dh > 0, W * dh, cfg.descent_credit_eta * W * dh)
    h = e_min_per_m(cfg) * d + pot
    h = np.maximum(h, 0.0)
    return float(h[0]) if single else h
