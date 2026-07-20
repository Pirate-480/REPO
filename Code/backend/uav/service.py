"""Online servis: cold-load + hot service (belge §7) ve tam plan hatti (§2).

PlannerService:
- ensure_region(bbox): TileProvider'dan tek birlesik grid'i RAM'e alir (COLD).
  Yuklu bolge sonraki sorgular icin sicak tutulur; bbox yuklu bolgeyi asarsa
  bolge genisletilerek yeniden yuklenir (prototipte tek aktif bolge).
- plan(start, goal): attach -> A* -> raw gate -> shortcut -> fillet -> final
  validation -> sonuc. Asama sureleri ayri ayri raporlanir (belge §14).

Mission-state sizintisi yok (invariant 6): ceiling/terrain-context gibi degerler
immutable PlannerConfig'ten ve sorgu parametrelerinden gelir; sorgular arasi
paylasilan tek sey statik graph + terrain + zone maskeleridir; sorguya ozgu
hicbir deger cache'e yazilmaz.
"""
from __future__ import annotations

import time
import uuid

import numpy as np

from .attach import attach_endpoints, build_kdtree
from .config import PlannerConfig
from .energy import edge_costs
from .errors import UAVError, NoPathError, NoSafeRawPathError
from .postprocess import (
    ArcSeg,
    LineSeg,
    fillet_path,
    final_validate,
    raw_path_gate,
    route_length,
    shortcut_multipass,
)
from .search import astar
from . import terrain as terrain_mod
from .terrain import TerrainGrid, metric_to_wgs84
from .tileprovider import TileProvider
from .validate import Validator
from .zonemask import ZoneMaskManager
from .zones import NoFlyZone


class PlannerService:
    def __init__(
        self,
        provider: TileProvider,
        terrain_fn,          # bbox -> TerrainGrid (runtime dogrulama arazisi)
        cfg: PlannerConfig,
    ):
        self.provider = provider
        self.terrain_fn = terrain_fn
        self.cfg = cfg
        self.region: tuple[float, float, float, float] | None = None
        self.graph = None
        self.terrain: TerrainGrid | None = None
        self.validator: Validator | None = None
        self.tree = None
        self.zones = None          # ZoneMaskManager (yuklu bolgeye bagli)
        self._pending_zones: dict[str, NoFlyZone] = {}
        self.last_cold_load_s: float | None = None
        self._corridor_tiles: frozenset[tuple[int, int]] | None = None
        # P0: son cold-load'un faz kirilimi (merge/terrain/kdtree/zones + sayaclar)
        self.last_load_breakdown: dict = {}

    # ---------- cold-load / hot service ----------

    def _bbox_for(self, start, goal) -> tuple[float, float, float, float]:
        m = self.cfg.load_margin_m
        return (
            min(start[0], goal[0]) - m, min(start[1], goal[1]) - m,
            max(start[0], goal[0]) + m, max(start[1], goal[1]) + m,
        )

    def ensure_region(self, bbox: tuple[float, float, float, float]) -> bool:
        """Gerekirse cold-load; yuklu bolge yeterliyse no-op. True = cold-load oldu."""
        r = self.region
        if r and bbox[0] >= r[0] and bbox[1] >= r[1] and bbox[2] <= r[2] and bbox[3] <= r[3]:
            return False
        t0 = time.time()
        # bolgeyi genislet: mevcut bolge + yeni bbox zarfi
        if r:
            bbox = (min(r[0], bbox[0]), min(r[1], bbox[1]),
                    max(r[2], bbox[2]), max(r[3], bbox[3]))
        breakdown: dict[str, float | int | bool] = {"reused_superset": False}
        graph = self.provider.get_tiles(bbox)
        breakdown["merge_s"] = round(time.time() - t0, 4)
        t1 = time.time()
        terrain = self.terrain_fn(bbox)
        breakdown["terrain_s"] = round(time.time() - t1, 4)
        self.graph = graph
        self.terrain = terrain
        self.validator = Validator(terrain, self.cfg)
        t1 = time.time()
        self.tree = build_kdtree(graph, self.cfg) if graph.n_nodes else None
        breakdown["kdtree_s"] = round(time.time() - t1, 4)
        self.last_load_breakdown = breakdown
        self.region = bbox
        # zone maskelerini yeni graph'a yeniden uygula
        self.zones = ZoneMaskManager(graph, self.cfg)
        for z in self._pending_zones.values():
            self.zones.add(z)
        self.last_cold_load_s = time.time() - t0
        return True

    # Birlik (union) yuklemesinin karo tavani — asilirsa eski karolar dusurulur,
    # yalniz yeni koridor yuklenir. ~60 MB/karo (cozulmus graf) varsayimiyla
    # 40 karo ~2.4 GB: HIZLANDIRMA_PLANI.md'nin ~3 GB toplam butcesinin icinde.
    union_tile_budget: int = 40

    def _union_tile_budget(self) -> int:
        return int(self.union_tile_budget)

    def _graph_for_tiles(self, tiles: frozenset, bbox, points, half_width_m: float):
        """Verilen karo setinden birlesik graf kur. Donus: (graf, GERCEKTEN
        yuklenen karo seti) — provider koordinat-listesi yuzeyini desteklemiyorsa
        koridor yuzeyine dusulur ve muhasebe union'i DEGIL koridor setini kaydeder
        (aksi halde ust-kume yeniden kullanimi yuklu olmayan karolar icin yanlis
        pozitif verirdi)."""
        by_coords = getattr(self.provider, "get_tiles_for_coords", None)
        if by_coords is not None:
            graph = by_coords(sorted(tiles), bbox)
            # Precomputed artifact bir koridorun ust-kumesini tasiyabilir.
            # Graph ile tile/bbox muhasebesi ayni olmali; aksi halde terrain
            # mosaic'i rota uzayinin disini kirpar veya reuse yanlis olur.
            loaded = graph.meta.get("precomputed_tile_coords")
            if loaded is not None:
                return graph, frozenset((int(tx), int(ty)) for tx, ty in loaded)
            return graph, tiles
        graph = self.provider.get_tiles_for_corridor(points, half_width_m)
        return graph, frozenset(self.provider.corridor_tile_coords(points, half_width_m))

    def ensure_corridor(self, start, goal, half_width_m: float) -> bool:
        """Koridor tile setini yukle; yuklu set YETERLIYSE yeniden kurma.

        P1 (HIZLANDIRMA_PLANI.md): yeniden kullanim sarti "birebir ayni set"
        DEGIL, ust-kume — yeni koridorun tum karolari yuklu sette varsa VE
        koridor bbox'i yuklu arazi bolgesinin icindeyse (TerrainGrid.sample
        bolge disini kenara KIRPAR — kirpilmis yukseklikle dogrulama yapilamaz,
        o yuzden bbox kapsami da sart) hicbir turetilmis yapi yeniden kurulmaz.
        Ust-kume grafta A* dar koridora gore DAHA UCUZ rota bulabilir — bu
        hata degil, koridor kisitinin gevsemesidir (kabul kriteri: gecerlilik
        + maliyet artmamasi).
        """
        get_corridor = getattr(self.provider, "get_tiles_for_corridor", None)
        get_coords = getattr(self.provider, "corridor_tile_coords", None)
        if get_corridor is None or get_coords is None:
            return self.ensure_region(self._bbox_for(start, goal))
        points = [start[:2], goal[:2]]
        tile_set = frozenset(get_coords(points, half_width_m))
        # Gercek koridor ile yukleme zarfini ayir. ``region`` zaten ek
        # load_margin ile yuklenmistir; yeni sorgunun KORIDORU o bolgeye sigiyor
        # ve karo kumesi alt-kumeyse, yeni sorgunun kendi pad'inin eski zarf
        # disina tasmasi yeniden kurma gerektirmez.
        corridor_bbox = (
            min(start[0], goal[0]) - half_width_m, min(start[1], goal[1]) - half_width_m,
            max(start[0], goal[0]) + half_width_m, max(start[1], goal[1]) + half_width_m,
        )
        m = self.cfg.load_margin_m
        bbox = (
            corridor_bbox[0] - m, corridor_bbox[1] - m,
            corridor_bbox[2] + m, corridor_bbox[3] + m,
        )
        r = self.region
        if (
            self._corridor_tiles is not None and tile_set <= self._corridor_tiles
            and r is not None
            and corridor_bbox[0] >= r[0] and corridor_bbox[1] >= r[1]
            and corridor_bbox[2] <= r[2] and corridor_bbox[3] <= r[3]
        ):
            self.last_load_breakdown = {"reused_superset": True, "tiles": len(self._corridor_tiles)}
            return False
        # P3-lite (birlik yuklemesi): yeniden kurarken yeni koridor ESKI yuklu
        # karolarla birlestirilir (RAM butcesi asilmadikca) — boylece ardisik
        # yakin/kaymis sorgular ust-kume kosulunu saglar ve SIFIR maliyetle
        # yeniden kullanilir. Butce asilirsa yalniz yeni koridor yuklenir
        # (eski davranis) ve eski karolar dusurulur.
        union_tiles = tile_set
        union_bbox = bbox
        if self._corridor_tiles and r is not None:
            candidate = tile_set | self._corridor_tiles
            if len(candidate) <= self._union_tile_budget():
                union_tiles = candidate
                union_bbox = (
                    min(bbox[0], r[0]), min(bbox[1], r[1]),
                    max(bbox[2], r[2]), max(bbox[3], r[3]),
                )
        t0 = time.time()
        breakdown: dict[str, float | int | bool] = {"reused_superset": False}
        graph, loaded_tiles = self._graph_for_tiles(union_tiles, union_bbox, points, half_width_m)
        artifact_bbox = graph.meta.get("precomputed_bbox")
        if artifact_bbox and len(artifact_bbox) == 4:
            union_bbox = tuple(float(v) for v in artifact_bbox)
        bbox = union_bbox if loaded_tiles == union_tiles else (
            # koridor-fallback: yalniz koridor yuklendi — muhasebe ve arazi
            # zarfi da koridora gore kalmali (union bolgesi yuklenmedi).
            bbox
        )
        tile_set = loaded_tiles
        breakdown["merge_s"] = round(time.time() - t0, 4)

        t1 = time.time()
        opens_before = terrain_mod.LOAD_STATS["geotiff_opens"]
        terrain = self.terrain_fn(bbox)
        breakdown["terrain_s"] = round(time.time() - t1, 4)
        breakdown["geotiff_opens"] = terrain_mod.LOAD_STATS["geotiff_opens"] - opens_before

        self.graph, self.terrain = graph, terrain
        self.validator = Validator(terrain, self.cfg)

        t1 = time.time()
        self.tree = build_kdtree(graph, self.cfg) if graph.n_nodes else None
        breakdown["kdtree_s"] = round(time.time() - t1, 4)

        self.region = bbox
        self._corridor_tiles = tile_set

        t1 = time.time()
        self.zones = ZoneMaskManager(graph, self.cfg)
        for zone in self._pending_zones.values():
            self.zones.add(zone)
        breakdown["zones_s"] = round(time.time() - t1, 4)

        breakdown["tiles"] = len(tile_set)
        self.last_load_breakdown = breakdown
        self.last_cold_load_s = time.time() - t0
        return True

    # ---------- zone yonetimi (idempotent; §9) ----------

    def add_zone(self, zone: NoFlyZone) -> bool:
        if zone.zone_id in self._pending_zones:
            return False
        self._pending_zones[zone.zone_id] = zone
        if self.zones is not None:
            self.zones.add(zone)
        return True

    def remove_zone(self, zone_id: str) -> bool:
        existed = self._pending_zones.pop(zone_id, None) is not None
        if self.zones is not None:
            self.zones.remove(zone_id)
        return existed

    # ---------- plan ----------

    def plan(self, start, goal, mission_id: str | None = None, _widening_count: int = 0) -> dict:
        """Tam hat: cold-load(gerekirse) -> attach -> A* -> gate -> shortcut ->
        fillet -> final validation -> JSON-uyumlu sonuc."""
        mission_id = mission_id or str(uuid.uuid4())
        start = np.asarray(start, np.float64)
        goal = np.asarray(goal, np.float64)
        timings: dict[str, float] = {}
        try:
            t0 = time.time()
            corridor_width = self.cfg.corridor_half_width_m * (2 ** _widening_count)
            cold = self.ensure_corridor(start, goal, corridor_width)
            timings["cold_load_s"] = (time.time() - t0) if cold else 0.0
            load_breakdown = dict(self.last_load_breakdown)
            if self.graph is None or self.graph.n_nodes == 0:
                raise NoPathError("yuklu bolgede node yok")

            zm = self.zones
            active = zm.active_zones
            blocked = zm.blocked_nodes
            eblocked = zm.blocked_edges

            t0 = time.time()
            extra, override, sid, gid = attach_endpoints(
                self.graph, self.tree, self.validator, self.cfg,
                start, goal, zones=active, blocked=blocked,
            )
            timings["attach_s"] = time.time() - t0

            t0 = time.time()
            ids, cost, expanded = astar(
                self.graph, self.cfg, sid, gid,
                extra_edges=extra, blocked=blocked, edge_blocked=eblocked,
                xyz_override=override,
            )
            timings["astar_s"] = time.time() - t0

            pts = np.array([
                override[i] if i in override else self.graph.xyz[i] for i in ids
            ])

            # RAW-PATH GATE (invariant 3) — smoothing bunu maskeleyemez
            t0 = time.time()
            raw_path_gate(pts, self.validator, active)
            timings["gate_s"] = time.time() - t0

            t0 = time.time()
            pts = shortcut_multipass(pts, self.validator, active)
            timings["shortcut_s"] = time.time() - t0

            t0 = time.time()
            route = fillet_path(pts, self.validator, self.cfg, active)
            timings["fillet_s"] = time.time() - t0

            t0 = time.time()
            final_validate(route, self.validator, active)
            timings["final_validation_s"] = time.time() - t0

            direct = float(np.linalg.norm(goal - start))
            length = route_length(route)
            energy = _route_energy(route, self.cfg)
            return {
                "mission_id": mission_id,
                "state": "READY",
                "route": [_seg_json(s) for s in route],
                "total_length_m": round(length, 1),
                "total_energy": round(energy, 1),
                "route_direct_ratio": round(length / direct, 4) if direct > 0 else 1.0,
                "error_details": None,
                "stats": {
                    "expanded_nodes": expanded,
                    "raw_cost": cost,
                    "timings": {k: round(v, 4) for k, v in timings.items()},
                    "load_breakdown": load_breakdown,
                    "n_segments": len(route),
                    "corridor_width_m": corridor_width,
                    "corridor_widening_count": _widening_count,
                    "tile_cache": self.graph.meta.get("tile_cache", {}),
                },
            }
        except UAVError as err:
            if isinstance(err, NoPathError) and _widening_count < self.cfg.corridor_max_expansions:
                return self.plan(start, goal, mission_id, _widening_count + 1)
            return {
                "mission_id": mission_id,
                "state": "FAILED",
                "route": [],
                "total_length_m": 0.0,
                "total_energy": 0.0,
                "route_direct_ratio": 0.0,
                "error_details": f"{type(err).__name__}: {err}",
                "stats": {"timings": {k: round(v, 4) for k, v in timings.items()}},
            }

    def to_wgs84(self, result: dict) -> dict:
        """Metrik sonucu frontend icin WGS84'e reprojekte eder (kopya dondurur)."""
        tr = metric_to_wgs84(self.cfg)
        out = dict(result)
        segs = []
        for s in result["route"]:
            s = dict(s)
            if s["type"] == "line":
                lon0, lat0 = tr.transform(s["from"][0], s["from"][1])
                lon1, lat1 = tr.transform(s["to"][0], s["to"][1])
                s["from_wgs84"] = [lon0, lat0, s["from"][2]]
                s["to_wgs84"] = [lon1, lat1, s["to"][2]]
            else:
                lon, lat = tr.transform(s["center"][0], s["center"][1])
                s["center_wgs84"] = [lon, lat]
            segs.append(s)
        out["route"] = segs
        return out


def _seg_json(seg) -> dict:
    if isinstance(seg, LineSeg):
        return {"type": "line", "from": list(map(float, seg.p0)), "to": list(map(float, seg.p1))}
    assert isinstance(seg, ArcSeg)
    return {
        "type": "arc",
        "center": list(map(float, seg.center_xy)),
        "radius": float(seg.radius),
        "start_angle": float(seg.a0),
        "end_angle": float(seg.a1),
        "z": float(seg.z),
    }


def _route_energy(route, cfg: PlannerConfig) -> float:
    total = 0.0
    for seg in route:
        if isinstance(seg, LineSeg):
            total += float(edge_costs(seg.p0[None], seg.p1[None], cfg)[0])
        else:
            pts = seg.sample()
            total += float(np.sum(edge_costs(pts[:-1], pts[1:], cfg)))
    return total
