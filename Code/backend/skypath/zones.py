"""No-fly zone geometrisi (runtime, yalnizca maske — belge §9).

Zone'lar mission footprint (yatay emniyet tamponu) ile inflate edilir ve
yalnizca node/edge maskeleme icin kullanilir; grid secimini, KD-tree sirasini
veya tile yuklemesini degistirmez (invariant 5).
"""
from __future__ import annotations

import numpy as np
import shapely
from shapely.geometry import Polygon, LineString, Point
from shapely.prepared import prep

from .config import PlannerConfig


class NoFlyZone:
    """2B polygon + opsiyonel irtifa araligi [zmin, zmax] (MSL)."""

    def __init__(
        self,
        zone_id: str,
        polygon_xy: list[tuple[float, float]] | Polygon,
        zmin: float = -np.inf,
        zmax: float = np.inf,
    ):
        self.zone_id = zone_id
        self.polygon = polygon_xy if isinstance(polygon_xy, Polygon) else Polygon(polygon_xy)
        self.zmin = float(zmin)
        self.zmax = float(zmax)

    def inflated(self, cfg: PlannerConfig) -> "InflatedZone":
        """Yatay guvenlik payi (`cfg.horizontal_buffer_m`) ile sisirilmis kopya uretir.

        Cig zone poligonu asla dogrudan sorgulanmaz; arac boyutu/emniyet
        payini hesaba katmak icin her zaman bu sisirilmis versiyon (`InflatedZone`)
        uzerinden node/edge maskeleme yapilir.
        """
        return InflatedZone(self, self.polygon.buffer(cfg.horizontal_buffer_m))


class InflatedZone:
    """Tampon eklenmis zone; hizli sorgu icin prepared geometry tutar."""

    def __init__(self, zone: NoFlyZone, poly: Polygon):
        self.zone = zone
        self.poly = poly
        self._prep = prep(poly)
        self.bounds = poly.bounds  # (minx, miny, maxx, maxy)

    def _z_overlaps(self, z0: float, z1: float) -> bool:
        lo, hi = (z0, z1) if z0 <= z1 else (z1, z0)
        return hi >= self.zone.zmin and lo <= self.zone.zmax

    def blocks_point(self, x: float, y: float, z: float) -> bool:
        """Tek bir 3B nokta zone tarafindan engelleniyor mu (irtifa bandi + yatay poligon)."""
        if not (self.zone.zmin <= z <= self.zone.zmax):
            return False
        return self._prep.intersects(Point(x, y))

    def blocks_segment(self, p0, p1) -> bool:
        """3B segment zone'u kesiyor mu? (yatay kesisim + irtifa araligi)"""
        if not self._z_overlaps(p0[2], p1[2]):
            return False
        minx, miny, maxx, maxy = self.bounds
        if max(p0[0], p1[0]) < minx or min(p0[0], p1[0]) > maxx:
            return False
        if max(p0[1], p1[1]) < miny or min(p0[1], p1[1]) > maxy:
            return False
        return self._prep.intersects(LineString([(p0[0], p0[1]), (p1[0], p1[1])]))

    def blocks_nodes(self, xyz: np.ndarray) -> np.ndarray:
        """Vektorize node maskesi: (n,3) -> bool(n).

        GEOS'un C-seviyesi vektorize point-in-polygon testini kullanir
        (shapely.vectorized.contains) — Python dongusunde node basina bir
        shapely cagrisi YASAK (buyuk zone/graf'ta baskin maliyetti)."""
        minx, miny, maxx, maxy = self.bounds
        cand = (
            (xyz[:, 0] >= minx) & (xyz[:, 0] <= maxx)
            & (xyz[:, 1] >= miny) & (xyz[:, 1] <= maxy)
            & (xyz[:, 2] >= self.zone.zmin) & (xyz[:, 2] <= self.zone.zmax)
        )
        out = np.zeros(len(xyz), dtype=bool)
        idx = np.nonzero(cand)[0]
        if len(idx):
            out[idx] = shapely.contains_xy(self.poly, xyz[idx, 0], xyz[idx, 1])
        return out
