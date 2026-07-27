"""LoS + gamma + clearance + ceiling + zone dogrulama katmani.

Hem offline build (statik edge, invariant 1) hem runtime dinamik edge
(invariant 2) hem raw-path gate / final validation (invariant 3-4) ayni
validator'i kullanir — tek dogruluk kaynagi.
"""
from __future__ import annotations

import math

import numpy as np

from .config import PlannerConfig
from .terrain import TerrainGrid
from .zones import InflatedZone


class Validator:
    """LoS/gamma/clearance/ceiling/zone dogrulamasinin tek kaynagi.

    Offline build (statik CSR kenar dogrulamasi), dinamik endpoint-attach
    kenarlari ve postprocess'teki raw-path/final-validate gate'leri HEP AYNI
    `Validator` metodlarini cagirir — boylece "offline'da guvenli sayilan bir
    kenarin runtime'da farkli kurallarla degerlendirilmesi" gibi bir tutarsizlik
    riski yapisal olarak ortadan kalkar.
    """

    def __init__(self, terrain: TerrainGrid, cfg: PlannerConfig):
        self.terrain = terrain
        self.cfg = cfg

    # ---------- nokta ----------

    def point_ok(self, p, zones: list[InflatedZone] | None = None) -> bool:
        """Tek bir 3B nokta guvenli mi? (tavan + arazi clearance + kapsam + zone)."""
        x, y, z = float(p[0]), float(p[1]), float(p[2])
        if z > self.cfg.ceiling_m:
            return False
        if not bool(self.terrain.in_bounds(np.array([x]), np.array([y]))[0]):
            # Kapsam disi nokta: sample() kenara kirpar, o deger bu konumun
            # GERCEK arazi yuksekligi degildir — bilinmeyen arazi asla
            # guvenli sayilmaz (bkz. TerrainGrid.in_bounds).
            return False
        if z < self.terrain.sample_one(x, y) + self.cfg.vertical_clearance_m:
            return False
        if zones:
            for zn in zones:
                if zn.blocks_point(x, y, z):
                    return False
        return True

    # ---------- segment ----------

    def segment_ok(self, p0, p1, zones: list[InflatedZone] | None = None) -> bool:
        """Tek 3B segment: gamma + ceiling + LoS(clearance) + zone."""
        p0 = np.asarray(p0, dtype=np.float64)
        p1 = np.asarray(p1, dtype=np.float64)
        d = p1 - p0
        l3d = float(np.linalg.norm(d))
        if l3d < 1e-9:
            return self.point_ok(p0, zones)
        # gamma
        if abs(math.asin(np.clip(d[2] / l3d, -1.0, 1.0))) > self.cfg.max_gamma_rad + 1e-12:
            return False
        # ceiling (iki uc; segment dogrusal, aradaki z uclarin arasindadir)
        if max(p0[2], p1[2]) > self.cfg.ceiling_m:
            return False
        # LoS: araziye clearance kadar mesafe
        n = max(2, int(math.ceil(l3d / self.cfg.los_sample_step_m)) + 1)
        t = np.linspace(0.0, 1.0, n)
        xs = p0[0] + t * d[0]
        ys = p0[1] + t * d[1]
        zs = p0[2] + t * d[2]
        if not np.all(self.terrain.in_bounds(xs, ys)):
            return False
        tz = self.terrain.sample(xs, ys)
        if np.any(zs < tz + self.cfg.vertical_clearance_m - 1e-9):
            return False
        if zones:
            for zn in zones:
                if zn.blocks_segment(p0, p1):
                    return False
        return True

    def segments_ok(self, P0: np.ndarray, P1: np.ndarray) -> np.ndarray:
        """Vektorize segment dogrulama (offline build hot-path'i; zone'suz).

        P0, P1: (m, 3). Donus: bool(m) — gamma + ceiling + LoS.
        """
        P0 = np.asarray(P0, dtype=np.float64)
        P1 = np.asarray(P1, dtype=np.float64)
        D = P1 - P0
        L = np.linalg.norm(D, axis=1)
        ok = L > 1e-9
        gamma = np.zeros_like(L)
        nz = ok
        gamma[nz] = np.abs(np.arcsin(np.clip(D[nz, 2] / L[nz], -1.0, 1.0)))
        ok &= gamma <= self.cfg.max_gamma_rad + 1e-12
        ok &= np.maximum(P0[:, 2], P1[:, 2]) <= self.cfg.ceiling_m

        if not np.any(ok):
            return ok
        # LoS: batch icindeki max uzunluga gore ortak ornek sayisi
        lmax = float(L[ok].max())
        n = max(2, int(math.ceil(lmax / self.cfg.los_sample_step_m)) + 1)
        t = np.linspace(0.0, 1.0, n)  # (n,)
        idx = np.nonzero(ok)[0]
        p0 = P0[idx]  # (k,3)
        d = D[idx]
        xs = p0[:, 0:1] + t[None, :] * d[:, 0:1]
        ys = p0[:, 1:2] + t[None, :] * d[:, 1:2]
        zs = p0[:, 2:3] + t[None, :] * d[:, 2:3]
        in_bounds = self.terrain.in_bounds(xs.ravel(), ys.ravel()).reshape(xs.shape)
        tz = self.terrain.sample(xs.ravel(), ys.ravel()).reshape(xs.shape)
        los_ok = np.all((zs >= tz + self.cfg.vertical_clearance_m - 1e-9) & in_bounds, axis=1)
        ok[idx] = los_ok
        return ok

    # ---------- polyline / rota ----------

    def path_ok(
        self, pts: np.ndarray, zones: list[InflatedZone] | None = None
    ) -> tuple[bool, str | None]:
        """Polyline butunuyle guvenli mi? (raw-path gate icin)"""
        pts = np.asarray(pts, dtype=np.float64)
        if len(pts) < 2:
            return False, "path has <2 points"
        for i, p in enumerate(pts):
            if not self.point_ok(p, zones):
                return False, f"point {i} unsafe"
        for i in range(len(pts) - 1):
            if not self.segment_ok(pts[i], pts[i + 1], zones):
                return False, f"segment {i}->{i + 1} unsafe"
        return True, None

    def sampled_points_ok(
        self, pts: np.ndarray, zones: list[InflatedZone] | None = None
    ) -> bool:
        """Onceden orneklenmis nokta dizisi (ör. fillet arc'i) guvenli mi?

        Arc dogrulamasi yayin KENDISINI ornekler (belge §10) — bu fonksiyon o
        ornek noktalarini nokta-bazli + ardisik-cift LoS ile denetler.
        """
        pts = np.asarray(pts, dtype=np.float64)
        if not np.all(self.terrain.in_bounds(pts[:, 0], pts[:, 1])):
            return False
        tz = self.terrain.sample(pts[:, 0], pts[:, 1])
        if np.any(pts[:, 2] < tz + self.cfg.vertical_clearance_m - 1e-9):
            return False
        if np.any(pts[:, 2] > self.cfg.ceiling_m):
            return False
        if zones:
            for zn in zones:
                if np.any(zn.blocks_nodes(pts)):
                    return False
        # ardisik ornekler arasi kisa segmentleri de denetle (ornekleme araligi
        # los_sample_step'ten buyukse ara noktalar kacmasin)
        for i in range(len(pts) - 1):
            if not self.segment_ok(pts[i], pts[i + 1], zones):
                return False
        return True
