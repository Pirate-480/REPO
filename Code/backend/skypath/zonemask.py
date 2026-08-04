"""No-fly zone runtime maskesi (belge §9).

- Zone yalnizca node/edge maskeler; grid secimini / KD-tree sirasini / tile
  yuklemesini degistirmez (invariant 5).
- add/remove idempotent (refcount): zone eklenip cikinca graph eski haline doner.
- Yeniden on isleme ASLA tetiklenmez; Contraction Hierarchies YASAK — bu tasarim
  statik graph + mask ile onu tumden atlatir.
"""
from __future__ import annotations

import numpy as np
import shapely

from .config import PlannerConfig
from .gridgraph import GridGraph
from .zones import InflatedZone, NoFlyZone


class ZoneMaskManager:
    """Sabit bir `GridGraph` uzerinde refcounted node/edge NFZ maskesi tutar.

    Zone ekleme/cikarma graph'i hic degistirmez, sadece `_node_ref`/`_edge_ref`
    sayaclarini gunceller; ayni node'u kesen iki zone ustuste eklenip biri
    kaldirilirsa node hala engelli kalir (refcount > 0). Bu tasarim sayesinde
    zone add/remove ASLA yeniden on-isleme veya Contraction Hierarchies gibi
    pahali bir yeniden-insa tetiklemez — dogrudan modul docstring'indeki
    invariant 5'in uygulanma bicimidir.
    """

    def __init__(self, graph: GridGraph, cfg: PlannerConfig):
        self.graph = graph
        self.cfg = cfg
        self._node_ref = np.zeros(graph.n_nodes, np.int32)
        self._edge_ref = np.zeros(graph.n_edges, np.int32)
        self._zones: dict[str, tuple[InflatedZone, np.ndarray, np.ndarray]] = {}
        # Edge kaynak dizisi — SADECE _edge_mask (yalniz add()'ten cagrilir)
        # tarafindan okunur. Bir mission'in HIC no-fly zone'u yoksa (yaygin
        # durum — ozellikle corridor-widening'in NoPathError sonrasi tekrar
        # tekrar YENI bir ZoneMaskManager kurdugu, genellikle zone'suz "arazi
        # dar/koridor cok kisitli" hatalarinda) bu O(n_edges) dizinin her
        # widening adiminda yeniden kurulmasi tamamen bosa giderdi. Lazy:
        # ilk add() cagrisina kadar hesaplanmaz.
        self._src_cache: np.ndarray | None = None

    @property
    def _src(self) -> np.ndarray:
        if self._src_cache is None:
            self._src_cache = np.repeat(
                np.arange(self.graph.n_nodes, dtype=np.int64), np.diff(self.graph.indptr)
            )
        return self._src_cache

    # ---------- sorgu ----------

    @property
    def blocked_nodes(self) -> np.ndarray:
        return self._node_ref > 0

    @property
    def blocked_edges(self) -> np.ndarray:
        return self._edge_ref > 0

    @property
    def active_zones(self) -> list[InflatedZone]:
        """Endpoint/dinamik edge dogrulamasi AYNI maske kaynagini kullanir."""
        return [z for z, _, _ in self._zones.values()]

    # ---------- add / remove (idempotent) ----------

    def add(self, zone: NoFlyZone) -> bool:
        """Zone'u sisirip maskeye ekler; ayni id zaten varsa idempotent no-op doner (`False`)."""
        if zone.zone_id in self._zones:
            return False  # idempotent no-op
        infl = zone.inflated(self.cfg)
        nmask = infl.blocks_nodes(self.graph.xyz)
        emask = self._edge_mask(infl, nmask)
        self._node_ref += nmask.astype(np.int32)
        self._edge_ref += emask.astype(np.int32)
        self._zones[zone.zone_id] = (infl, nmask, emask)
        return True

    def remove(self, zone_id: str) -> bool:
        """Zone'u refcount'tan duser; id bulunamazsa idempotent no-op doner (`False`)."""
        entry = self._zones.pop(zone_id, None)
        if entry is None:
            return False  # idempotent no-op
        _, nmask, emask = entry
        self._node_ref -= nmask.astype(np.int32)
        self._edge_ref -= emask.astype(np.int32)
        return True

    # ---------- ic ----------

    def _edge_mask(self, infl: InflatedZone, nmask: np.ndarray) -> np.ndarray:
        """Zone'u kesen edge'ler: uc node'u maskeli olanlar + ince zone'u
        uclari disarida kalarak kesenler (bbox + irtifa on-filtre, sonra
        GEOS'un vektorize `shapely.intersects` ufunc'i — edge basina Python
        seviyesinde shapely cagrisi YASAK, buyuk koridorda baskin maliyetti)."""
        g = self.graph
        emask = nmask[self._src] | nmask[g.indices]
        if g.n_edges == 0:
            return emask
        p0 = g.xyz[self._src]
        p1 = g.xyz[g.indices]
        minx, miny, maxx, maxy = infl.bounds
        z_lo = np.minimum(p0[:, 2], p1[:, 2])
        z_hi = np.maximum(p0[:, 2], p1[:, 2])
        cand = (
            ~emask
            & (np.maximum(p0[:, 0], p1[:, 0]) >= minx)
            & (np.minimum(p0[:, 0], p1[:, 0]) <= maxx)
            & (np.maximum(p0[:, 1], p1[:, 1]) >= miny)
            & (np.minimum(p0[:, 1], p1[:, 1]) <= maxy)
            & (z_hi >= infl.zone.zmin) & (z_lo <= infl.zone.zmax)
        )
        idx = np.nonzero(cand)[0]
        if len(idx):
            coords = np.stack((p0[idx, :2], p1[idx, :2]), axis=1)
            segs = shapely.linestrings(coords)
            emask[idx[shapely.intersects(segs, infl.poly)]] = True
        return emask
