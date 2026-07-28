"""Duzenli 3B grid graph uretimi (belge §6) ve CSR yapisi.

- Yatay: metrik uzayda grid_spacing_m araliginda lattice.
- Dikey: mutlak MSL katmanlar (alt_layers_m); node ancak
  terrain + clearance <= layer <= ceiling ise dogar.
- Komsuluk: any-angle — ayni katmanda 16 yon; katman gecisleri gamma sinirini
  saglayan daha uzun yatay offsetlerle (zigzag'i kaynaginda kesmek icin).
- Her edge statik dogrulanir (LoS+gamma+clearance+ceiling, invariant 1) ve
  enerji maliyeti alir. Graph YONLU'dur: tirmanis ile inis maliyeti farklidir,
  guvenlik dogrulamasi ise simetrik oldugundan cift basina bir kez yapilir.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .config import PlannerConfig
from .energy import edge_costs
from .terrain import TerrainGrid
from .validate import Validator

# Ayni katman (dk=0) yarim-duzlem offsetleri: 16 yonun tekil yarisi.
_LEVEL_OFFSETS = [(1, 0), (0, 1), (1, 1), (1, -1), (2, 1), (1, 2), (2, -1), (1, -2)]


def climb_offsets(cfg: PlannerConfig, alt_step_m: float) -> list[tuple[int, int]]:
    """Katman gecisi (dk=+1) icin gamma'yi saglayan yatay offset kumesi.

    L_h * tan(max_gamma) >= alt_step olan en kisa coprime offsetler; tam cember
    (her iki isaret) doner cunku dk=+1 edge'inin tersi zaten inis edge'idir.
    """
    need = alt_step_m / math.tan(cfg.max_gamma_rad)
    s = cfg.grid_spacing_m
    cands: list[tuple[float, tuple[int, int]]] = []
    for di in range(-4, 5):
        for dj in range(-4, 5):
            if di == 0 and dj == 0:
                continue
            if math.gcd(abs(di), abs(dj)) != 1:
                continue
            lh = math.hypot(di, dj) * s
            if lh >= need:
                cands.append((lh, (di, dj)))
    if not cands:
        raise ValueError(
            f"grid_spacing={s} ile alt_step={alt_step_m} icin gamma uyumlu offset yok; "
            "spacing'i buyut ya da katman araligini kucult"
        )
    cands.sort()
    lmin = cands[0][0]
    # gereksiz uzun offsetleri alma (edge patlamasini onle)
    return [o for l, o in cands if l <= lmin * 1.5]


@dataclass
class GridGraph:
    """RAM'de tek birlesik CSR array graph (NumPy; NetworkX degil)."""

    xyz: np.ndarray        # (n,3) float64 — metrik koordinatlar
    indptr: np.ndarray     # (n+1,) int64
    indices: np.ndarray    # (m,) int64
    weights: np.ndarray    # (m,) float64 — enerji [J]
    meta: dict = field(default_factory=dict)
    keys: np.ndarray | None = None  # (n,3) int32 global lattice (i,j,k); store icin

    @property
    def n_nodes(self) -> int:
        """Graftaki toplam node sayisi."""
        return len(self.xyz)

    @property
    def n_edges(self) -> int:
        """Graftaki toplam yonlu kenar sayisi."""
        return len(self.indices)

    def neighbors(self, u: int) -> tuple[np.ndarray, np.ndarray]:
        """`u` dugumunun CSR'daki komsu id dizisini ve karsilik gelen kenar agirliklarini doner."""
        s, e = self.indptr[u], self.indptr[u + 1]
        return self.indices[s:e], self.weights[s:e]


def _build_csr(n: int, src: np.ndarray, dst: np.ndarray, w: np.ndarray):
    order = np.argsort(src, kind="stable")
    src, dst, w = src[order], dst[order], w[order]
    indptr = np.zeros(n + 1, dtype=np.int64)
    np.add.at(indptr, src + 1, 1)
    np.cumsum(indptr, out=indptr)
    return indptr, dst.astype(np.int64), w.astype(np.float64)


def build_grid(
    terrain: TerrainGrid,
    cfg: PlannerConfig,
    bbox: tuple[float, float, float, float],
    origin_xy: tuple[float, float] | None = None,
) -> GridGraph:
    """bbox icin dogrulanmis 3B grid graph uret (offline on isleme).

    origin_xy verilirse lattice global origin'e hizalanir ve node'lara global
    (i,j,k) anahtarlari yazilir (tile store icin gerekli).
    """
    xmin, ymin, xmax, ymax = bbox
    s = cfg.grid_spacing_m
    i_off = j_off = 0
    if origin_xy is not None:
        ox, oy = origin_xy
        i_off = int(math.ceil((xmin - ox) / s - 1e-9))
        j_off = int(math.ceil((ymin - oy) / s - 1e-9))
        xmin = ox + i_off * s
        ymin = oy + j_off * s
    layers = np.asarray(cfg.alt_layers_m, dtype=np.float64)
    nk = len(layers)
    ni = int(math.floor((xmax - xmin) / s + 1e-9)) + 1
    nj = int(math.floor((ymax - ymin) / s + 1e-9)) + 1

    xs = xmin + np.arange(ni) * s
    ys = ymin + np.arange(nj) * s
    X, Y = np.meshgrid(xs, ys, indexing="ij")      # (ni, nj)
    tz = terrain.sample(X.ravel(), Y.ravel()).reshape(ni, nj)
    floor = tz + cfg.vertical_clearance_m

    # node varlik filtresi: floor <= layer <= ceiling  -> exists (ni, nj, nk)
    exists = (layers[None, None, :] >= floor[:, :, None]) & (
        layers[None, None, :] <= cfg.ceiling_m
    )
    node_id = np.full((ni, nj, nk), -1, dtype=np.int64)
    flat_idx = np.nonzero(exists.ravel())[0]
    node_id.ravel()[flat_idx] = np.arange(len(flat_idx))
    n = len(flat_idx)

    ii, jj, kk = np.unravel_index(flat_idx, (ni, nj, nk))
    xyz = np.column_stack([xmin + ii * s, ymin + jj * s, layers[kk]]).astype(np.float64)

    validator = Validator(terrain, cfg)
    alt_steps = np.diff(layers)
    uniform_step = float(alt_steps[0]) if nk > 1 else 0.0
    if nk > 1 and not np.allclose(alt_steps, uniform_step):
        raise ValueError("alt_layers_m esit aralikli olmali (climb offset seti tek katman farki icin kurulur)")

    src_all: list[np.ndarray] = []
    dst_all: list[np.ndarray] = []
    w_all: list[np.ndarray] = []

    def add_offset_class(di: int, dj: int, dk: int):
        """Bir offset sinifinin tum edge ciftlerini vektorize dogrula+ekle."""
        i0s, i0e = max(0, -di), min(ni, ni - di)
        j0s, j0e = max(0, -dj), min(nj, nj - dj)
        k0s, k0e = max(0, -dk), min(nk, nk - dk)
        if i0s >= i0e or j0s >= j0e or k0s >= k0e:
            return
        a = node_id[i0s:i0e, j0s:j0e, k0s:k0e].ravel()
        b = node_id[i0s + di:i0e + di, j0s + dj:j0e + dj, k0s + dk:k0e + dk].ravel()
        m = (a >= 0) & (b >= 0)
        if not np.any(m):
            return
        u, v = a[m], b[m]
        ok = validator.segments_ok(xyz[u], xyz[v])
        u, v = u[ok], v[ok]
        if len(u) == 0:
            return
        # yonlu maliyetler (tirmanis != inis)
        w_uv = edge_costs(xyz[u], xyz[v], cfg)
        w_vu = edge_costs(xyz[v], xyz[u], cfg)
        src_all.append(np.concatenate([u, v]))
        dst_all.append(np.concatenate([v, u]))
        w_all.append(np.concatenate([w_uv, w_vu]))

    for di, dj in _LEVEL_OFFSETS:
        add_offset_class(di, dj, 0)
    if nk > 1:
        for di, dj in climb_offsets(cfg, uniform_step):
            add_offset_class(di, dj, +1)

    if src_all:
        src = np.concatenate(src_all)
        dst = np.concatenate(dst_all)
        w = np.concatenate(w_all)
    else:
        src = dst = np.zeros(0, np.int64)
        w = np.zeros(0, np.float64)

    indptr, indices, weights = _build_csr(n, src, dst, w)
    meta = {
        "bbox": list(bbox),
        "grid_spacing_m": s,
        "alt_layers_m": list(map(float, layers)),
        "validated_static": True,
        "csr_static_validated": True,
    }
    keys = None
    if origin_xy is not None:
        keys = np.column_stack([ii + i_off, jj + j_off, kk]).astype(np.int32)
    return GridGraph(
        xyz=xyz, indptr=indptr, indices=indices, weights=weights, meta=meta, keys=keys
    )
