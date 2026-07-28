"""Endpoint attachment: start/goal'u en yakin node'lara dinamik edge ile bagla.

Her dinamik edge ayni validator'dan (LoS+gamma+zone) gecer — "yakinlik" yeterli
degildir (invariant 2, YASAK: LoS/gamma'siz stitch).
"""
from __future__ import annotations

import numpy as np
from scipy.spatial import cKDTree

from .config import PlannerConfig
from .energy import edge_cost
from .errors import NoPathError
from .gridgraph import GridGraph
from .validate import Validator
from .zones import InflatedZone


def _turn_fits(p0: np.ndarray, p1: np.ndarray, p2: np.ndarray, cfg: PlannerConfig) -> bool:
    """p0->p1->p2 donusunun r_min yari-capli yatay yayi sigdirip sigdirmadigi."""
    incoming, outgoing = p1[:2] - p0[:2], p2[:2] - p1[:2]
    li, lo = np.linalg.norm(incoming), np.linalg.norm(outgoing)
    if li < 1e-6 or lo < 1e-6:
        return False
    theta = float(np.arccos(np.clip(np.dot(incoming, outgoing) / (li * lo), -1.0, 1.0)))
    if theta < np.deg2rad(1.0):
        return True
    if theta > np.deg2rad(175.0):
        return False
    return cfg.r_min_m * np.tan(theta / 2.0) <= 0.5 * min(li, lo)


def _continuation_feasible(
    graph: GridGraph, candidate: int, endpoint: np.ndarray, outgoing: bool,
    validator: Validator, cfg: PlannerConfig, zones, blocked: np.ndarray | None,
) -> bool:
    """Sanal edge ile en az bir statik devam kenarinin r_min donusu uyumlu mu?"""
    q = graph.xyz[candidate]
    nbrs, _ = graph.neighbors(candidate)
    if len(nbrs) == 0:
        # Kenarsiz hafif graf (S3-Lite dugum-grafi): devam kenari bilgisi yok —
        # fizibilite BILINMIYOR sayilir ve eski (mesafe+dogrulama) davranisa
        # birakilir. Merged grafta derece-0 dugum zaten erisilemez oldugundan
        # bu kisa devre orada davranis degistirmez. Bu koruma olmadan tum
        # adaylar elenip k-eskalasyon n'e tirmaniyordu (korpus askisi).
        return True
    for nxt in nbrs:
        nxt = int(nxt)
        if blocked is not None and blocked[nxt]:
            continue
        r = graph.xyz[nxt]
        # Graph yonlu olsa da statik guvenlik simetrik; goal icin q->nxt,
        # fiziksel olarak nxt->q giris bacağı olarak okunur.
        p0, p1, p2 = (endpoint, q, r) if outgoing else (r, q, endpoint)
        if validator.segment_ok(q, r, zones) and _turn_fits(p0, p1, p2, cfg):
            return True
    return False


def _z_scale(cfg: PlannerConfig) -> float:
    """KDTree icin z ekseni olcegi: gamma kisiti altinda dz kadar irtifa degisimi
    en az dz/tan(gamma_max) yatay mesafe gerektirir. z'yi bu katsayiyla olcekleyince
    "en yakin" adaylar erisilebilirlikle hizalanir (dik ustteki node'lar one gecmez)."""
    return 1.0 / np.tan(cfg.max_gamma_rad)


def build_kdtree(graph: GridGraph, cfg: PlannerConfig) -> cKDTree:
    """Endpoint attachment icin graph node'larindan bir KDTree kurar.

    z ekseni `_z_scale` ile olceklenir ki KDTree'nin Oklid "en yakinlik"
    sirasi, gamma kisitli gercek erisilebilirlikle hizali olsun (aksi halde
    tam ustteki bir node yanindaki bir node'dan daha "yakin" gorunup
    ulasilamaz bir aday olarak on plana cikardi).
    """
    pts = graph.xyz.copy()
    pts[:, 2] *= _z_scale(cfg)
    return cKDTree(pts)


def attach_endpoints(
    graph: GridGraph,
    tree: cKDTree,
    validator: Validator,
    cfg: PlannerConfig,
    start: np.ndarray,
    goal: np.ndarray,
    zones: list[InflatedZone] | None = None,
    blocked: np.ndarray | None = None,
    incoming_heading: np.ndarray | None = None,
) -> tuple[dict[int, list[tuple[int, float]]], dict[int, np.ndarray], int, int]:
    """Sanal start/goal node'lari icin dogrulanmis dinamik edge'ler uret.

    incoming_heading: verilirse (cok-bacakli/waypoint gorevlerde onceki bacagin
    gercek varis yonu; start ile ayni boyutta (3,) bir vektor — yalniz xy
    bileseni kullanilir), start'in devam kenarlari SADECE bu yonle r_min-uyumlu
    donus yapanlar arasindan secilir — bacak bacak planlanan rotalarin, bir
    onceki bacaktan geldigi yona gore imkansiz bir donusle (ör. ~180 derece
    geri donus) devam etmesini engeller. Hicbir aday uymazsa eski (sadece
    mesafe) davranisina dusulur (baglanabilirlik bugunden kotuye gitmez).

    Donus: (extra_edges, xyz_override, start_id, goal_id).
    start_id = n, goal_id = n+1 (sanal).
    """
    n = graph.n_nodes
    start = np.asarray(start, np.float64)
    goal = np.asarray(goal, np.float64)
    start_id, goal_id = n, n + 1

    if not validator.point_ok(start, zones):
        raise NoPathError("start noktasi guvenli degil (terrain/ceiling/zone)")
    if not validator.point_ok(goal, zones):
        raise NoPathError("goal noktasi guvenli degil (terrain/ceiling/zone)")

    extra: dict[int, list[tuple[int, float]]] = {start_id: [], goal_id: []}

    def connect(p: np.ndarray, other: np.ndarray, vid: int, outgoing: bool) -> int:
        """p'yi KDTree adaylarina dogrulanmis edge'lerle bagla; sayisini dondur.

        Ilk attach_k aday tutmazsa k kademeli buyutulur (4x, 16x, ... n'e kadar):
        engebeli arazide gecerli aday ilk kumede olmayabilir."""
        p_scaled = p * np.array([1.0, 1.0, _z_scale(cfg)])
        count = 0
        fallback: list[tuple[int, float]] = []
        seen = 0
        k = min(cfg.attach_k, n)
        while k > 0:
            distances, idx = tree.query(p_scaled, k=k)
            idx = np.atleast_1d(idx)
            distances = np.atleast_1d(distances)
            ranked = []
            desired = (other[:2] - p[:2]) if outgoing else (p[:2] - other[:2])
            for cand, distance in zip(idx[seen:], distances[seen:]):
                cand = int(cand)
                if blocked is not None and blocked[cand]:
                    continue
                q = graph.xyz[cand]
                if not validator.segment_ok(p, q, zones):
                    continue
                direction = (q[:2] - p[:2]) if outgoing else (p[:2] - q[:2])
                dn, qn = np.linalg.norm(desired), np.linalg.norm(direction)
                deviation = 0.0 if dn < 1e-9 or qn < 1e-9 else float(np.arccos(np.clip(np.dot(desired, direction) / (dn * qn), -1.0, 1.0)))
                ranked.append((float(distance) + cfg.attach_heading_penalty_m * deviation, cand))
                fallback.append((float(distance), cand))
            for _, cand in sorted(ranked):
                q = graph.xyz[cand]
                if not _continuation_feasible(graph, cand, p, outgoing, validator, cfg, zones, blocked):
                    continue
                if outgoing and incoming_heading is not None:
                    prev_virtual = p - incoming_heading
                    if not _turn_fits(prev_virtual, p, q, cfg):
                        continue  # onceki bacagin varis yonuyle uyumsuz donus
                if outgoing:
                    extra[vid].append((cand, edge_cost(p, q, cfg)))
                else:
                    extra.setdefault(cand, []).append((vid, edge_cost(q, p, cfg)))
                count += 1
                if count >= cfg.attach_min_edges:
                    return count  # yeterli baglanti — early-exit
            if count > 0 or k >= n:
                break  # en az 1 baglanti yeter; ya da tum node'lar denendi
            seen = k
            k = min(k * 4, n)
        # Tum yon/fizibilite adaylari elendiyse eski davranis: baglanabilirlik
        # bugunden kotuye gitmez.
        if count == 0:
            for _, cand in sorted(fallback):
                q = graph.xyz[cand]
                if outgoing:
                    extra[vid].append((cand, edge_cost(p, q, cfg)))
                else:
                    extra.setdefault(cand, []).append((vid, edge_cost(q, p, cfg)))
                return 1
        return count

    ns = connect(start, goal, start_id, outgoing=True)
    ng = connect(goal, start, goal_id, outgoing=False)
    if ns == 0:
        raise NoPathError("start hicbir node'a guvenli sekilde baglanamadi")
    if ng == 0:
        raise NoPathError("goal hicbir node'a guvenli sekilde baglanamadi")

    # dogrudan start->goal edge'i de dene (kisa gorevlerde en iyi cozum).
    # Yeniden yonlendirmede gelen bir bas vektoru varsa bu kestirme de ayni
    # r_min kuralina uymali; aksi halde yon-uyumlu attach'i bypass edip ani
    # bir U-donusu secebilirdi.
    direct_ok = validator.segment_ok(start, goal, zones)
    if direct_ok and incoming_heading is not None:
        direct_ok = _turn_fits(start - incoming_heading, start, goal, cfg)
    if direct_ok:
        extra[start_id].append((goal_id, edge_cost(start, goal, cfg)))

    xyz_override = {start_id: start, goal_id: goal}
    return extra, xyz_override, start_id, goal_id
