"""Offline on isleme: bolgeyi tile tile insa edip CSR SQLite store'a yazar.

Saatlerce surebilir; runtime bunu URETMEZ, sadece okur (belge §2).
"""
from __future__ import annotations

import math
import time
from pathlib import Path
from typing import Callable

import numpy as np

from .config import PlannerConfig
from .gridgraph import build_grid
from .store import CSRStore
from .terrain import TerrainGrid, load_terrain

# En uzun komsuluk offseti 4 hucre; halo bunu kapsamali.
_HALO_CELLS = 4


def build_store(
    bbox: tuple[float, float, float, float],
    cfg: PlannerConfig,
    db_path: str | Path,
    terrain_fn: Callable[[tuple[float, float, float, float]], TerrainGrid],
    origin_xy: tuple[float, float] | None = None,
    progress: Callable[[str], None] | None = None,
    format_version: int = 2,
) -> CSRStore:
    """bbox'i tile_size_m'lik tile'lara bolerek store insa et.

    terrain_fn(bbox) -> TerrainGrid  (gercek DEM icin make_dem_terrain_fn kullan;
    testlerde sentetik arazi gecirilebilir).
    """
    xmin, ymin, xmax, ymax = bbox
    ox, oy = origin_xy if origin_xy is not None else (xmin, ymin)
    T = cfg.tile_size_m
    s = cfg.grid_spacing_m
    halo = _HALO_CELLS * s

    if format_version not in (1, 2):
        raise ValueError("format_version 1 veya 2 olmali")
    store = CSRStore(db_path)
    store.init_schema(cfg, (ox, oy))

    tx0 = int(math.floor((xmin - ox) / T))
    tx1 = int(math.floor((xmax - ox) / T - 1e-9))
    ty0 = int(math.floor((ymin - oy) / T))
    ty1 = int(math.floor((ymax - oy) / T - 1e-9))

    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            t0 = time.time()
            core = (ox + tx * T, oy + ty * T, ox + (tx + 1) * T, oy + (ty + 1) * T)
            hbox = (core[0] - halo, core[1] - halo, core[2] + halo, core[3] + halo)
            terrain = terrain_fn(hbox)
            g = build_grid(terrain, cfg, hbox, origin_xy=(ox, oy))
            if g.n_nodes == 0:
                store.write_tile(
                    tx, ty,
                    np.zeros((0, 3), np.int32), np.zeros(1, np.int64),
                    np.zeros((0, 3), np.int32), np.zeros(0, np.float32),
                )
                continue

            # own node: lattice x'i core icinde (kaynak taraf tile sahipligi);
            # global build bbox'ina da kirpilir (kenar tile'lari tasirmasin)
            gx = g.xyz[:, 0]
            gy = g.xyz[:, 1]
            own = (gx >= core[0] - 1e-6) & (gx < core[2] - 1e-6) & \
                  (gy >= core[1] - 1e-6) & (gy < core[3] - 1e-6) & \
                  (gx >= xmin - 1e-6) & (gx <= xmax + 1e-6) & \
                  (gy >= ymin - 1e-6) & (gy <= ymax + 1e-6)
            own_ids = np.nonzero(own)[0]

            deg = np.diff(g.indptr)
            src = np.repeat(np.arange(g.n_nodes), deg)
            emask = own[src]
            esrc = src[emask]
            etgt = g.indices[emask]
            ew = g.weights[emask]

            # own node'lari kendi icinde 0..n-1'e indeksle (kaynak sirali CSR)
            local = np.full(g.n_nodes, -1, np.int64)
            local[own_ids] = np.arange(len(own_ids))
            lsrc = local[esrc]
            so = np.argsort(lsrc, kind="stable")
            lsrc, etgt, ew = lsrc[so], etgt[so], ew[so]
            indptr = np.zeros(len(own_ids) + 1, np.int64)
            np.add.at(indptr, lsrc + 1, 1)
            np.cumsum(indptr, out=indptr)

            store.write_tile(
                tx, ty,
                g.keys[own_ids], indptr, g.keys[etgt], ew.astype(np.float32),
            )
            if progress:
                progress(
                    f"tile ({tx},{ty}): {len(own_ids)} node, {len(etgt)} edge, "
                    f"{time.time() - t0:.1f}s"
                )
    if format_version == 2:
        store.migrate_v1_to_v2(progress=progress)
    return store


def make_dem_terrain_fn(dem_dir: str | Path, cfg: PlannerConfig, res_m: float = 90.0):
    """`build_store`'un `terrain_fn` parametresi icin gercek DEM'den bir kapanis uretir.

    Her tile icin ayri ayri `load_terrain` cagirmak yerine tek bir fabrika
    fonksiyonu dondurur; boylece testlerde sentetik arazi ureten baska bir
    `terrain_fn` ile ayni arayuz uzerinden kolayca degistirilebilir.
    """
    def fn(bbox):
        return load_terrain(bbox, cfg, dem_dir, res_m=res_m)
    return fn
