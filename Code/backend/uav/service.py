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

import os
import time
import uuid
from dataclasses import replace

import numpy as np
from shapely.geometry import LineString

from console_logging import log_event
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
        # S3-Lite hizli yol (UAV_SEARCH_MODE=tile_native): zone'suz gorevlerde
        # merge'siz arama; zone'lu gorev ve HER istisna merged yola duser
        # (v4 3.1.3/6 fallback sarti). _tn_ctx: hafif koridor baglami cache'i.
        self.search_mode = os.environ.get("UAV_SEARCH_MODE", "merged").strip().lower()
        self._tn_ctx: dict | None = None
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
    # Config-centralization pass: env-driven (self-contained read, same
    # pattern as UAV_SEARCH_MODE below); mirrored read-only in
    # Code/backend/config.py's UavEngineConfig.service_union_tile_budget.
    union_tile_budget: int = int(os.environ.get("UAV_SERVICE_UNION_TILE_BUDGET", "40"))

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

    def close(self) -> None:
        close_provider = getattr(self.provider, "close", None)
        if close_provider is not None:
            close_provider()
        self.graph = None
        self.terrain = None
        self.validator = None
        self.zones = None
        self.tree = None
        self._corridor_tiles = None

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

    def _nfz_detour_guide(self, start, goal, active_zones) -> list[np.ndarray]:
        """Buyuk NFZ'lerde ince A* icin dar bir *karo koridoru* sec.

        Bu, rota sonucu degildir ve emniyet karari vermez. Baslangic/hedef ile
        active zone'larin disindaki bbox kose adaylarindan minik bir
        gorunurluk grafigi kurar; en kisa engel-disi polylini sadece hangi
        karolarin yuklenecegine kilavuzluk eder. Asil A*, hard edge-mask ve
        final validation aynen calismaya devam eder.
        """
        direct = LineString([(float(start[0]), float(start[1])),
                             (float(goal[0]), float(goal[1]))])
        if not active_zones or not any(direct.intersects(z.poly) for z in active_zones):
            return [np.asarray(start[:2], np.float64), np.asarray(goal[:2], np.float64)]

        # Koseyi zone sinirindan anlamli bicimde disari al. Bu, formasyon/NFZ
        # tamponundan ayridir; zaten inflated polygon kullanilir. Amaci yalniz
        # koseye temas eden dejenere guide segmentlerini engellemektir.
        guide_margin = max(5_000.0, float(self.cfg.grid_spacing_m) * 4.0)
        points: list[np.ndarray] = [
            np.asarray(start[:2], np.float64), np.asarray(goal[:2], np.float64),
        ]
        for z in active_zones:
            minx, miny, maxx, maxy = z.bounds
            points.extend((
                np.asarray((minx - guide_margin, miny - guide_margin), np.float64),
                np.asarray((minx - guide_margin, maxy + guide_margin), np.float64),
                np.asarray((maxx + guide_margin, miny - guide_margin), np.float64),
                np.asarray((maxx + guide_margin, maxy + guide_margin), np.float64),
            ))

        n = len(points)
        dist = np.full(n, np.inf)
        parent = np.full(n, -1, np.int32)
        used = np.zeros(n, dtype=bool)
        dist[0] = 0.0
        for _ in range(n):
            masked = np.where(used, np.inf, dist)
            u = int(np.argmin(masked))
            if not np.isfinite(masked[u]) or u == 1:
                break
            used[u] = True
            for v in range(n):
                if used[v] or u == v:
                    continue
                segment = LineString((points[u], points[v]))
                # `intersects` burada bilerek katidir: bir zone sinirina
                # dokunan guide bile aday olmaz. Gercek A* daha sonra edge
                # seviyesinde kesin kontrol yapar.
                if any(segment.intersects(z.poly) for z in active_zones):
                    continue
                candidate = dist[u] + float(np.linalg.norm(points[v] - points[u]))
                if candidate < dist[v] - 1e-9:
                    dist[v] = candidate
                    parent[v] = u

        if not np.isfinite(dist[1]):
            # Nadir kompleks/ust uste zone'larda guide bulunamazsa, mevcut
            # genis koridor davranisina dus; guvenlikten veya kapsama alanindan
            # odun verme.
            return [np.asarray(start[:2], np.float64), np.asarray(goal[:2], np.float64)]
        ids = [1]
        while ids[-1] != 0:
            ids.append(int(parent[ids[-1]]))
        ids.reverse()
        return [points[i] for i in ids]

    # ---------- S3-Lite hizli yol ----------

    def _tile_native_points(
        self,
        start,
        goal,
        half_width_m,
        timings,
        incoming_heading=None,
        guide_points=None,
        cfg: PlannerConfig | None = None,
    ):
        """Merge'siz arama: hafif dugum-grafi + attach + derlenmis tile-native
        kernel. Donus (pts, cost, expanded) ya da None (uygulanamaz). Zone'lu
        gorevler caller'da elendi; istisnalar caller'da merged'e duser."""
        from .resident import tile_native_search_compiled
        cfg = cfg or self.cfg
        get_coords = getattr(self.provider, "corridor_tile_coords", None)
        node_graph_fn = getattr(self.provider, "node_graph_for_coords", None)
        if get_coords is None or node_graph_fn is None:
            return None
        if getattr(self.provider, "c_shaped_cost_per_m", None) is None:
            return None
        points = guide_points or [start[:2], goal[:2]]
        tile_set = frozenset(get_coords(points, half_width_m))
        corridor_bbox = (
            min(float(p[0]) for p in points) - half_width_m,
            min(float(p[1]) for p in points) - half_width_m,
            max(float(p[0]) for p in points) + half_width_m,
            max(float(p[1]) for p in points) + half_width_m,
        )
        m = self.cfg.load_margin_m
        bbox = (corridor_bbox[0] - m, corridor_bbox[1] - m, corridor_bbox[2] + m, corridor_bbox[3] + m)

        t0 = time.time()
        ctx = self._tn_ctx
        reused = (
            ctx is not None and tile_set <= ctx["tiles"]
            and corridor_bbox[0] >= ctx["bbox"][0] and corridor_bbox[1] >= ctx["bbox"][1]
            and corridor_bbox[2] <= ctx["bbox"][2] and corridor_bbox[3] <= ctx["bbox"][3]
        )
        if not reused:
            # Eski context ancak yeni koridorun tam ust-kumesiyse `reused`
            # olur. Kismen/alakasiz koridorlar bilerek birlestirilmez; resident
            # tile cache sicak kalsa da A* yalniz bu gorevin uzayini gorur.
            sel = sorted(tile_set)
            node_graph = node_graph_fn(sel, bbox)
            terrain = self.terrain_fn(bbox)
            tree = build_kdtree(node_graph, self.cfg) if node_graph.n_nodes else None
            ctx = {"tiles": tile_set, "bbox": bbox, "graph": node_graph,
                   "terrain": terrain, "tree": tree,
                   "coords": sel}
            self._tn_ctx = ctx
        # postprocess/gate ayni validator/terrain'i kullansin
        self.graph, self.terrain = ctx["graph"], ctx["terrain"]
        self.validator = Validator(ctx["terrain"], cfg)
        self.tree = ctx["tree"]
        self.region = ctx["bbox"]
        self._corridor_tiles = ctx["tiles"]
        # node-only graf (invariant 5): ZoneMaskManager burada yalniz attach/KDTree
        # icin dugum maskesi uretir; statik kenar maskesi ayri (zone_masks_for_tile_native,
        # derlenmis cekirdegin dogrudan okudugu tile-yerel CSR uzerinde).
        self.zones = ZoneMaskManager(ctx["graph"], cfg)
        for zone in self._pending_zones.values():
            self.zones.add(zone)
        active = self.zones.active_zones
        # Uzak bir NFZ yuklu koridor zarfina degmiyorsa bu aramanin hicbir
        # statik kenarini etkileyemez. Hard mask ve soft overlay'e sokma;
        # attach/final validation yine tum aktif zone'lari kullanir.
        bx0, by0, bx1, by1 = ctx["bbox"]
        search_zones = [z for z in active if not (
            z.bounds[2] < bx0 or z.bounds[0] > bx1
            or z.bounds[3] < by0 or z.bounds[1] > by1
        )]
        blocked = np.array(self.zones.blocked_nodes, copy=True)
        if cfg.ceiling_m < self.cfg.ceiling_m - 1e-9:
            blocked |= ctx["graph"].xyz[:, 2] > cfg.ceiling_m + 1e-9
        if not np.any(blocked):
            blocked = None
        timings["cold_load_s"] = 0.0 if reused else (time.time() - t0)
        self.last_load_breakdown = {"tile_native": True, "reused_superset": reused,
                                    "tiles": len(ctx["tiles"]),
                                    "guide_points": len(points),
                                    "active_zones": len(active),
                                    "search_zones": len(search_zones)}

        t0 = time.time()
        extra, override, sid, gid = attach_endpoints(
            ctx["graph"], ctx["tree"], self.validator, cfg,
            start, goal, zones=active, blocked=blocked,
            incoming_heading=incoming_heading,
        )
        timings["attach_s"] = time.time() - t0

        n_real = ctx["graph"].n_nodes
        goal_xyz = np.asarray(override[gid], np.float64)
        # sanal uclarin H'si: 0 (goal) ve taban formul (start) — her ikisi de
        # admissible (0 <= kalan maliyet; taban formul zaten alt sinir).
        virtual_h = {int(gid): 0.0, int(sid): 0.0}  # ikisi de admissible;
        # start H'si yalniz ilk pop sirasinda kullanilir, 0 guvenli/etkisiz.

        alt_ctx = None
        alt = getattr(self.provider, "disk_alt", None)
        if alt is not None:
            gid_map = self.provider.corridor_country_gids(ctx["coords"])
            cand_g, cand_w = [], []
            for u, lst in extra.items():
                if u >= n_real:
                    continue
                for v, w in lst:
                    if v == gid:
                        cand_g.append(int(gid_map[u]))
                        cand_w.append(float(w))
            if cand_g:
                A = alt.goal_bounds(np.asarray(cand_g, np.int64), np.asarray(cand_w, np.float64))
                start_gids = np.asarray(
                    [int(gid_map[v]) for v, _ in extra.get(sid, []) if v < n_real], np.int64)
                if len(start_gids):
                    rows = alt.distances(start_gids)
                    score = np.max(A[None, :] - rows, axis=0)
                    sel_l = np.argsort(score)[::-1][:3].astype(np.int64)
                else:
                    sel_l = np.arange(min(3, len(A)), dtype=np.int64)
                alt_ctx = (alt.table, gid_map, A[sel_l], np.ascontiguousarray(sel_l),
                           float(alt.scale or 0.0))

        t0 = time.time()
        # NFZ detour guide varsa A*'yı once onun 12.5 km bandında tut. Bu
        # coarse tile değil node-seviyesi bir maske; güvenli yol bulunamazsa
        # aynı görevde geniş aramaya geri dönülür.
        guide_band_m = min(float(half_width_m), 12_500.0) if len(points) > 2 else None
        search_kwargs = dict(
            extra_edges=extra, virtual_h=virtual_h, n_virtual=2,
            alt_ctx=alt_ctx, goal_xyz=goal_xyz, zones=search_zones,
        )
        try:
            path_g, cost, expanded, _ = tile_native_search_compiled(
                self.provider, cfg, ctx["coords"], int(sid), int(gid),
                guide_points_xy=points, guide_half_width_m=guide_band_m,
                **search_kwargs,
            )
        except RuntimeError:
            if guide_band_m is None:
                raise
            timings["guide_band_fallback_s"] = time.time() - t0
            path_g, cost, expanded, _ = tile_native_search_compiled(
                self.provider, cfg, ctx["coords"], int(sid), int(gid),
                **search_kwargs,
            )
        timings["astar_s"] = time.time() - t0
        profile = getattr(self.provider, "_last_tile_native_profile", None)
        if profile:
            self.last_load_breakdown["tile_native_profile"] = dict(profile)
        pts = np.array([
            override[i] if i in override else ctx["graph"].xyz[i] for i in path_g
        ])
        return pts, cost, expanded

    # ---------- plan ----------

    def plan(
        self, start, goal, mission_id: str | None = None,
        incoming_heading: np.ndarray | None = None,
        mission_ceiling_m: float | None = None,
    ) -> dict:
        plan_id = mission_id or str(uuid.uuid4())
        start_point = np.asarray(start, np.float64)
        goal_point = np.asarray(goal, np.float64)
        cfg = self.cfg
        if mission_ceiling_m is not None:
            cap = float(mission_ceiling_m)
            if not np.isfinite(cap) or cap <= 0.0:
                raise NoPathError("mission_ceiling_m pozitif ve sonlu olmali")
            if cap > self.cfg.ceiling_m + 1e-9:
                raise NoPathError(
                    f"mission ceiling {cap:.1f} m aircraft service ceiling "
                    f"{self.cfg.ceiling_m:.1f} m ustunde"
                )
            if start_point[2] > cap or goal_point[2] > cap:
                raise NoPathError("baslangic veya hedef mission irtifa tavaninin ustunde")
            cfg = replace(self.cfg, ceiling_m=cap)
        for widening_count in range(self.cfg.corridor_max_expansions + 1):
            try:
                return self._plan_once(
                    start_point, goal_point, plan_id, widening_count, incoming_heading, cfg,
                )
            except NoPathError:
                continue
        raise RuntimeError("corridor widening loop ended without a plan result")

    def _plan_once(
        self, start, goal, mission_id: str, widening_count: int,
        incoming_heading: np.ndarray | None,
        cfg: PlannerConfig,
    ) -> dict:
        """Tam hat: cold-load(gerekirse) -> attach -> A* -> gate -> shortcut ->
        fillet -> final validation -> JSON-uyumlu sonuc.

        incoming_heading: cok-bacakli/waypoint gorevlerde onceki bacagin gercek
        varis yonu (xy, birim vektor olmasi sart degil) — verilirse start'in
        devam kenarlari o yonle r_min-uyumlu donuslerle sinirlanir (bkz.
        attach.attach_endpoints). Bagimsiz planlanan bacaklarin, aktif bir
        no-fly zone yuzunden bir onceki bacaktan geldigi yona ~180 derece ters
        donerek devam etmesini engeller.
        """
        start = np.asarray(start, np.float64)
        goal = np.asarray(goal, np.float64)
        timings: dict[str, float] = {}
        try:
            corridor_width = self.cfg.corridor_half_width_m * (2 ** widening_count)

            # ── S3-Lite hizli yol: merge'siz arama (zone'lu gorevler de dahil —
            # tile-yerel kenar maskesi zone_masks_for_tile_native ile uygulanir).
            # Herhangi bir istisnada SESSIZ degil, loglu sekilde merged'e dusulur.
            tn_result = None
            if self.search_mode == "tile_native":
                try:
                    t0 = time.time()
                    guide_zones = [z.inflated(cfg) for z in self._pending_zones.values()]
                    guide_points = self._nfz_detour_guide(start, goal, guide_zones)
                    timings["nfz_guide_s"] = time.time() - t0
                    tn_result = self._tile_native_points(
                        start, goal, corridor_width, timings, incoming_heading=incoming_heading,
                        guide_points=guide_points, cfg=cfg,
                    )
                except Exception as exc:  # v4 fallback sarti: SESSIZ degil, loglu
                    log_event(
                        "WARNING",
                        "routing",
                        "tile_native.fallback",
                        "Tile-native routing failed; the planner is falling back to the merged graph path.",
                        start=start,
                        goal=goal,
                        corridor_width_m=corridor_width,
                        error=exc,
                    )
                    tn_result = None
            if tn_result is not None:
                pts, cost, expanded = tn_result
                load_breakdown = dict(self.last_load_breakdown)
                zm = self.zones
                active = zm.active_zones
                t0 = time.time()
                raw_path_gate(pts, self.validator, active)
                timings["gate_s"] = time.time() - t0
                t0 = time.time()
                pts = shortcut_multipass(pts, self.validator, active)
                timings["shortcut_s"] = time.time() - t0
                t0 = time.time()
                route = fillet_path(pts, self.validator, cfg, active)
                timings["fillet_s"] = time.time() - t0
                t0 = time.time()
                final_validate(route, self.validator, active)
                timings["final_validation_s"] = time.time() - t0
                direct = float(np.linalg.norm(goal - start))
                length = route_length(route)
                energy = _route_energy(route, cfg)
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
                        "corridor_widening_count": widening_count,
                        "search_mode": "tile_native",
                        "mission_ceiling_m": cfg.ceiling_m,
                    },
                }

            t0 = time.time()
            cold = self.ensure_corridor(start, goal, corridor_width)
            timings["cold_load_s"] = (time.time() - t0) if cold else 0.0
            load_breakdown = dict(self.last_load_breakdown)
            if self.graph is None or self.graph.n_nodes == 0:
                raise NoPathError("yuklu bolgede node yok")

            zm = self.zones
            active = zm.active_zones
            blocked = np.array(zm.blocked_nodes, copy=True)
            if cfg.ceiling_m < self.cfg.ceiling_m - 1e-9:
                blocked |= self.graph.xyz[:, 2] > cfg.ceiling_m + 1e-9
            eblocked = zm.blocked_edges
            validator = Validator(self.terrain, cfg)
            self.validator = validator

            t0 = time.time()
            extra, override, sid, gid = attach_endpoints(
                self.graph, self.tree, validator, cfg,
                start, goal, zones=active, blocked=blocked,
                incoming_heading=incoming_heading,
            )
            timings["attach_s"] = time.time() - t0

            # disk-ALT landmark siniri (v4 Bolum 5): provider tablo tasiyorsa
            # sanal goal'un attach adaylarindan A_L turetilir (kanitli sinir,
            # bkz. uav/alt_disk.py). Yoksa None — davranis degismez.
            disk_alt_ctx = None
            alt = getattr(self.provider, "disk_alt", None)
            if alt is not None:
                gid_map = getattr(self.graph, "_country_gids", None)
                if gid_map is None:
                    gid_map = self.provider.corridor_country_gids(self.graph.meta["tile_coords"])
                    self.graph._country_gids = gid_map
                n_real = self.graph.n_nodes
                cand_g, cand_w = [], []
                for u, lst in extra.items():
                    if u >= n_real:
                        continue
                    for v, w in lst:
                        if v == gid:
                            cand_g.append(int(gid_map[u]))
                            cand_w.append(float(w))
                if cand_g:
                    A = alt.goal_bounds(np.asarray(cand_g, np.int64), np.asarray(cand_w, np.float64))
                    # Landmark SECIMI (klasik ALT ayari): start adaylarinda en
                    # guclu alt siniri veren 3 landmark kullanilir — 8'ini
                    # birden okumak uzun rotalarda dugum-basi yuku artiriyordu.
                    # Secim yalniz HANGI sinirlarin kullanilacagini belirler;
                    # her landmark tek basina admissible oldugundan alt kume de
                    # admissible'dir (max daralir, asla buyumez).
                    start_gids = np.asarray(
                        [int(gid_map[v]) for v, _ in extra.get(sid, []) if v < n_real],
                        np.int64,
                    )
                    if len(start_gids):
                        rows = alt.distances(start_gids)  # (m, K)
                        score = np.max(A[None, :] - rows, axis=0)  # start yakininda sinir gucu
                        sel = np.argsort(score)[::-1][:3].astype(np.int64)
                    else:
                        sel = np.arange(min(3, len(A)), dtype=np.int64)
                    disk_alt_ctx = (alt.table, gid_map, A[sel], np.ascontiguousarray(sel),
                                    float(alt.scale or 0.0))

            t0 = time.time()
            ids, cost, expanded = astar(
                self.graph, cfg, sid, gid,
                extra_edges=extra, blocked=blocked, edge_blocked=eblocked,
                xyz_override=override, disk_alt=disk_alt_ctx,
            )
            timings["astar_s"] = time.time() - t0

            pts = np.array([
                override[i] if i in override else self.graph.xyz[i] for i in ids
            ])

            # RAW-PATH GATE (invariant 3) — smoothing bunu maskeleyemez
            t0 = time.time()
            raw_path_gate(pts, validator, active)
            timings["gate_s"] = time.time() - t0

            t0 = time.time()
            pts = shortcut_multipass(pts, validator, active)
            timings["shortcut_s"] = time.time() - t0

            t0 = time.time()
            route = fillet_path(pts, validator, cfg, active)
            timings["fillet_s"] = time.time() - t0

            t0 = time.time()
            final_validate(route, validator, active)
            timings["final_validation_s"] = time.time() - t0

            direct = float(np.linalg.norm(goal - start))
            length = route_length(route)
            energy = _route_energy(route, cfg)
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
                    "corridor_widening_count": widening_count,
                    "mission_ceiling_m": cfg.ceiling_m,
                    "tile_cache": self.graph.meta.get("tile_cache", {}),
                },
            }
        except UAVError as err:
            if isinstance(err, NoPathError) and widening_count < self.cfg.corridor_max_expansions:
                raise
            # corridor_widening_count/corridor_width_m ALSO reported here (not
            # just on the READY path above) — a NoPathError that exhausts every
            # widening retry (self.cfg.corridor_max_expansions) is exactly the
            # case observability needs most; leaving it out made a total
            # planning failure indistinguishable from "widening was never even
            # tried" in /debug/missions (bkz. uav_adapter.py#plan_uav_mission'in
            # bunu topladigi yer).
            return {
                "mission_id": mission_id,
                "state": "FAILED",
                "route": [],
                "total_length_m": 0.0,
                "total_energy": 0.0,
                "route_direct_ratio": 0.0,
                "error_details": f"{type(err).__name__}: {err}",
                "stats": {
                    "timings": {k: round(v, 4) for k, v in timings.items()},
                    "corridor_width_m": corridor_width,
                    "corridor_widening_count": widening_count,
                    "mission_ceiling_m": cfg.ceiling_m,
                },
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
