"""GlobalRegionCoordinator: N bolgelik bir zincir uzerinden sinir-gecisli
tek rota (KURESEL_OLCEK_PLAN.md, "ilk uygulanabilir dilim" — bkz. proje
plani graceful-noodling-flask.md).

Kapsam kasitli olarak dar (v1):
  - Tek bacak (start -> goal, ara checkpoint YOK). Surus/formasyon
    DESTEKLENIR (bkz. asagi) ama NFZ ve "cember at" (orbit) bu yolda
    desteklenmez — bunlar ayni bolgedeki `skypath_adapter.plan_skypath_mission`
    yolunda calismaya devam eder.
  - Bolge komsuluk grafinde start/goal bolgeleri arasindaki EN KISA zincir
    kullanilir (`RegionCatalog.shortest_region_path`, BFS). Zincir yoksa
    (ya da `max_hops`'u asiyorsa) acik hata.
  - Portal secimi GREEDY'dir: her sinir gecisi icin aday noktalar sirayla
    denenir, ilk basarili aday hemen kabul edilir; bir SONRAKI sinirin
    basarisiz olmasi durumunda bir ONCEKI sinirin adayina GERI DONULMEZ.
    Pratikte (bol ortusme, birkac aday) neredeyse hep ilk aday calisiyor;
    tam geri-izlemeli arama KURESEL_OLCEK_PLAN.md Faz 4'un (kuresel kaba
    graph) kapsamidir, burada degil.

Sürü/formasyon: `plan_skypath_mission`'daki gibi, dikilmis merkez rota
DEGISTIRILMEZ (her UAV'in gercek yorungesini kinematik katman -
`main.py#SwarmEngine` - hesaplar); bu modulun sorumlulugu SADECE merkez
rotanin TUM formasyon slotlari icin (yatay acilim ne olursa olsun) arazi
acikligi/tavan bakimindan guvenli oldugunu dogrulamak, gerekirse rotayi
tekduze yukseltmektir. Enine acilimi olan formasyonlarda (V/WALL/echelon)
slotlar zincirdeki HERHANGI bir bolgeye dusebilecegi icin (dikilmis rota
birden fazla gercek CRS'ten geliyor) arazi ornegi HER nokta icin o noktanin
GERCEKTEN ait oldugu bolgenin kendi terrain'inden alinir (bkz.
`_stitched_terrain_heights_chain`) — bir bolgenin terrain'i baska birinin
alanina asla uygulanmaz.

Yontem: zincirdeki her bolge FARKLI CRS/resident graph'a sahip oldugundan
(paylasilan hicbir CSR kenari yok), sinir gecisi her bolge icin BAGIMSIZ bir
`PlannerService.plan()` cagrisi + ortusme bolgesinde bir "portal" noktasinda
dikis olarak yapilir. Dikis, mevcut cok-bacakli (checkpoint) gorevlerin
zaten kullandigi `_build_checkpoint_fillet` don-arama/capture mantigini
kullanir (bkz. `_soften_chain_junctions`) — her sinir, bir sonraki bolgenin
cfg'siyle cagrilan bir "checkpoint" gibi ele alinir. Boylece sifirdan bir
"birlesik postprocess" icat edilmez; her bacak zaten KENDI final_validate'inden
gecmis olur, yalniz kavsak civarindaki YEREL pencere (`_ChainStitchedValidator`
ile, zincirdeki dogru bolgenin terrain'ine bakarak) yeniden dogrulanir — TUM
birlesik yol degil (bkz. `_ChainStitchedValidator` docstring'i, neden).
"""
from __future__ import annotations

import math
import os
import sys
from pathlib import Path

import numpy as np

_KINEMATIK_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _KINEMATIK_DIR.parents[0]
_SkyPath_ROOT = Path(os.environ.get("SkyPath_ROOT", _PROJECT_ROOT.parent))
for _p in (str(_SkyPath_ROOT), str(_KINEMATIK_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from skypath.errors import NoPathError, SkyPathError
from skypath.region_catalog import RegionCatalog
from skypath.region_manifest import RegionManifest
from skypath.region_pool import RegionRuntime, RegionServicePool

from skypath_adapter import (
    TAKEOFF_LINE_SWITCH_M,
    TERMINAL_LINE_SWITCH_M,
    _build_checkpoint_fillet,
    _formation_phase_offsets,
    _formation_slot_paths,
    _route_to_polyline,
    _walk_route_distance,
)

DEFAULT_MAX_PORTAL_CANDIDATES = 5
# Sinir portali icin capture yaricapi, tek-bolge checkpoint varsayilanindan
# (250 m) kasitli daha genis: portal noktasi kullanicinin sectigi bir
# checkpoint degil, ortusme bolgesinde otomatik secilmis bir dikis noktasi —
# donus geometrisinin biraz kaymasina izin vermek, gereksiz "SKIPPED" red
# oranini dusurur.
DEFAULT_PORTAL_CAPTURE_RADIUS_M = 3000.0
# Zincirdeki azami sinir (kenar) sayisi — 6 bolgelik bu ilk katalogda tum
# bolgeleri gezmeye yeter, ama sinirsiz BFS'in patolojik/cok uzun zincirler
# aramasini da onler.
DEFAULT_MAX_HOPS = 5


class RegionRoutingError(SkyPathError):
    """Sinir-gecisli plan reddedildi (komsuluk grafinde yol yok, ayni bolge,
    ya da zincirdeki bir sinirin tum portal adaylari basarisiz)."""


def _candidate_portal_points(
    start_lonlat: tuple[float, float],
    goal_lonlat: tuple[float, float],
    overlap_bbox: tuple[float, float, float, float],
    max_candidates: int = DEFAULT_MAX_PORTAL_CANDIDATES,
) -> list[tuple[float, float]]:
    """Ortusme dikdortgeni icinde aday portal noktalari — start->goal dogru
    cizgisine en yakin olandan baslayarak siralanmis kaba bir izgara.

    Tam kesisim geometrisi hesaplamak yerine kasitli basit bir 3x3 izgara
    kullanilir: 6 bolgelik bu ilk dilimde ortusme bantlari genis (~1 derece+,
    bkz. KURESEL_OLCEK_PLAN.md §6.1 halo tasarimi), yani "dogru cizgiye en
    yakin izgara hucresi" pratikte iyi bir ilk aday uretir; kalan hucreler
    yedek olarak denenir.
    """
    west, south, east, north = overlap_bbox
    sx, sy = start_lonlat
    gx, gy = goal_lonlat

    def _dist_to_segment(px: float, py: float) -> float:
        dx, dy = gx - sx, gy - sy
        if abs(dx) < 1e-12 and abs(dy) < 1e-12:
            return math.hypot(px - sx, py - sy)
        t = ((px - sx) * dx + (py - sy) * dy) / (dx * dx + dy * dy)
        t = max(0.0, min(1.0, t))
        cx, cy = sx + t * dx, sy + t * dy
        return math.hypot(px - cx, py - cy)

    grid_n = 3
    candidates = []
    for i in range(grid_n):
        for j in range(grid_n):
            px = west + (east - west) * (i + 0.5) / grid_n
            py = south + (north - south) * (j + 0.5) / grid_n
            candidates.append((px, py))
    candidates.sort(key=lambda p: _dist_to_segment(*p))
    return candidates[:max_candidates]


_ALT_TERRAIN_SAMPLE_PAD_M = 2000.0


def _safe_altitude(
    rt: RegionRuntime, x: float, y: float, requested: float,
    mission_ceiling_msl: float | None,
) -> float:
    """Istenen irtifayi bu bolgenin arazisine gore guvenli aralia kirpar
    (bkz. `skypath_adapter.py#_clamp_alt` — ayni mantik, ama modul-global
    `CFG` yerine BU bolgenin `rt.cfg`'si kullanilir, ve `rt.service.terrain`
    henuz cold-load edilmemis olabilecegi icin `rt.service.terrain_fn` ile
    dogrudan kucuk bir nokta-ornegi alinir).
    """
    pad = _ALT_TERRAIN_SAMPLE_PAD_M
    grid = rt.service.terrain_fn((x - pad, y - pad, x + pad, y + pad))
    ground = float(grid.sample_one(x, y))
    if not math.isfinite(ground):
        raise ValueError(f"({x:.0f},{y:.0f}): zemin yuksekligi okunamadi (DEM kapsami disi?)")
    ceiling = rt.cfg.ceiling_m
    if mission_ceiling_msl is not None:
        ceiling = min(ceiling, float(mission_ceiling_msl))
    min_alt = ground + rt.cfg.vertical_clearance_m + 5.0
    alt = max(float(requested), min_alt)
    alt = min(alt, ceiling - 1.0)
    if alt < min_alt:
        raise ValueError(
            f"({x:.0f},{y:.0f}): guvenli irtifa araligi bos (zemin={ground:.0f}m, tavan={ceiling:.0f}m)"
        )
    return alt


def _stitched_terrain_heights_chain(
    runtimes: list[RegionRuntime], regions: list[RegionManifest], ref: RegionRuntime,
    xs_ref: np.ndarray, ys_ref: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """`xs_ref,ys_ref` (dikilmis rotanin CRS'i olan `ref.cfg.metric_crs`)
    icin arazi yuksekligi orneği — HER nokta, zincirdeki bolgelerden
    GERCEKTEN ait oldugu bolgenin KENDI terrain'inden okunur. Bir bolgenin
    terrain'i baska birinin alanina asla uygulanmaz. Ortusme seritlerinde
    zincirdeki ILK eslesen bolge tercih edilir (halo tasarimi geregi iki
    taraf da guvenli kabul edilir, bkz. KURESEL_OLCEK_PLAN.md §6.1).

    Donus: (yukseklikler, atandi_mi). `atandi_mi` False olan noktalar
    zincirdeki HICBIR bolgenin bbox'ina dusmedi — cagiran taraf bunlari HER
    ZAMAN guvensiz saymalidir (NaN karsilastirmalari sessizce False
    donebildigi icin bu ayri maskeyle acikca isaretlenir).
    """
    xs_ref = np.asarray(xs_ref, np.float64)
    ys_ref = np.asarray(ys_ref, np.float64)
    lons, lats = ref.to_wgs84.transform(xs_ref, ys_ref)
    lons = np.asarray(lons, np.float64)
    lats = np.asarray(lats, np.float64)
    out = np.full(len(xs_ref), np.nan, np.float64)
    assigned = np.zeros(len(xs_ref), dtype=bool)
    for rt, region in zip(runtimes, regions):
        w, s, e, n_ = region.bbox_wgs84
        mask = (~assigned) & (lons >= w) & (lons <= e) & (lats >= s) & (lats <= n_)
        if np.any(mask):
            x, y = rt.to_metric.transform(lons[mask], lats[mask])
            out[mask] = rt.service.terrain.sample(np.asarray(x, np.float64), np.asarray(y, np.float64))
            assigned |= mask
    return out, assigned


class _ChainStitchedValidator:
    """`skypath.validate.Validator` ile AYNI `path_ok(pts, zones)` sozlesmesini
    saglayan, ama TEK bolgenin terrain'ine degil `_stitched_terrain_heights_chain`
    ile zincirdeki HER noktanin gercekten ait oldugu bolgeye bakan bir dogrulayici.

    Yalnizca `_soften_chain_junctions`'in kavsak civarindaki YEREL pencereyi
    (bkz. asagi) dogrulamasi icin kullanilir — zincirdeki HER bacak zaten
    KENDI (normal cozunurluklu) final_validate'inden gecmis oldugu icin
    birlesik yolun TAMAMINI burada yeniden dogrulamaya gerek yoktur/GUVENLI
    DEGILDIR: `_route_to_polyline` ile yeniden orneklenen yogun (~20 m)
    polyline, orijinal LOS dogrulamasinin (100 m araliklarla) dagliktaki
    metre-mertebesinde sinir-durumu farkliliklarini yakalayip "yeni ihlal"
    gibi rapor edebilir — gercek bir guvenlik sorunu degil, salt cozunurluk
    farki (canli olcum: 2026-07-23, ayni bacak icinde ~1.6 m'lik boyle bir
    fark bulundu). Bu yuzden yalnizca kavsakta YENI eklenen yay + hemen
    komsu (zaten guvenli oldugu bilinen) noktalar kontrol edilir.

    NFZ bu yolda desteklenmedigi icin (bkz. modul docstring'i) `zones`
    parametresi yoksayilir.
    """

    def __init__(self, runtimes: list[RegionRuntime], regions: list[RegionManifest], ref: RegionRuntime):
        self._runtimes = runtimes
        self._regions = regions
        self._ref = ref
        self._ceiling = min(rt.cfg.ceiling_m for rt in runtimes)
        self._clearance = max(rt.cfg.vertical_clearance_m for rt in runtimes)
        self._max_gamma_rad = min(rt.cfg.max_gamma_rad for rt in runtimes)

    def path_ok(self, pts: np.ndarray, zones=None) -> tuple[bool, str | None]:
        pts = np.asarray(pts, dtype=np.float64)
        if len(pts) < 2:
            return False, "path has <2 points"
        if np.any(pts[:, 2] > self._ceiling + 1e-9):
            return False, "tavan asildi"
        terrain, assigned = _stitched_terrain_heights_chain(
            self._runtimes, self._regions, self._ref, pts[:, 0], pts[:, 1],
        )
        if not np.all(assigned):
            return False, "kapsam disi nokta (zincirdeki hicbir bolgeye ait degil)"
        if np.any(pts[:, 2] < terrain + self._clearance - 1e-9):
            return False, "arazi acikligi yetersiz"
        if len(pts) >= 2:
            d = np.diff(pts, axis=0)
            l3d = np.linalg.norm(d, axis=1)
            nz = l3d > 1e-9
            gamma = np.zeros_like(l3d)
            gamma[nz] = np.abs(np.arcsin(np.clip(d[nz, 2] / l3d[nz], -1.0, 1.0)))
            if np.any(gamma[nz] > self._max_gamma_rad + 1e-12):
                return False, "gamma siniri asildi"
        return True, None


def _soften_chain_junctions(
    points: np.ndarray,
    junction_indices: list[int],
    validator: _ChainStitchedValidator,
    capture_radius_m: float,
    cfg,
) -> tuple[np.ndarray, list[dict]]:
    """`skypath_adapter.py#_soften_waypoint_junctions` ile AYNI donus-arama/
    capture mantigi (bkz. o fonksiyonun docstring'i) — TEK fark, aday yayin
    guvenligini TUM birlesik yol yerine SADECE yerel pencerede (bir onceki/
    sonraki GUVENILIR nokta + yeni yay) dogrulamak (bkz. `_ChainStitchedValidator`
    docstring'i, neden gerekli oldugu icin).
    """
    out = np.asarray(points, np.float64)
    details: list[dict] = []
    shift = 0
    originals = list(junction_indices)
    for junction_no, original in enumerate(originals, start=1):
        i = original + shift
        lower = (originals[junction_no - 2] + shift + 1) if junction_no > 1 else 0
        upper = (originals[junction_no] + shift - 1) if junction_no < len(originals) else len(out) - 1
        detail = {"checkpoint": junction_no, "route_index": int(i), "status": "SKIPPED"}
        if i <= lower or i >= upper:
            detail["reason"] = "komsu checkpointler arasinda yaklasma mesafesi yok"
            details.append(detail)
            continue

        corner = out[i]
        u = corner[:2] - out[i - 1, :2]
        w = out[i + 1, :2] - corner[:2]
        nu, nw = np.linalg.norm(u), np.linalg.norm(w)
        if nu < 1e-6 or nw < 1e-6:
            detail["reason"] = "sifir uzunluklu rota parcasi"
            details.append(detail)
            continue
        straight_angle = math.degrees(math.acos(float(np.clip(np.dot(u, w) / (nu * nw), -1.0, 1.0))))
        detail.update(straight_angle_deg=round(straight_angle, 3), turn_angle_deg=round(180.0 - straight_angle, 3))
        if straight_angle < 1.0:
            detail.update(status="STRAIGHT", achieved_capture_m=0.0)
            details.append(detail)
            continue

        applied = None
        min_capture = math.inf
        failure_reason = "minimum donus yaricapi icin yeterli yaklasma mesafesi yok"
        for radius in (cfg.r_min_m, cfg.r_min_at_vmin_m):
            tangent_m = radius * math.tan(math.radians(straight_angle) / 2.0)
            prev_idx = _walk_route_distance(out, i, -1, 2.0 * tangent_m, lower)
            next_idx = _walk_route_distance(out, i, +1, 2.0 * tangent_m, upper)
            if prev_idx is None or next_idx is None:
                continue
            sampled = _build_checkpoint_fillet(out[prev_idx], corner, out[next_idx], radius)
            if sampled is None:
                failure_reason = "checkpoint cevresindeki yatay geometri fillet'e izin vermiyor"
                continue
            achieved_capture = float(np.min(np.linalg.norm(sampled[:, :2] - corner[:2], axis=1)))
            min_capture = min(min_capture, achieved_capture)
            if achieved_capture > capture_radius_m + 1e-6:
                failure_reason = f"gereken capture yaricapi en az {achieved_capture:.1f} m"
                continue
            # SADECE yerel pencere: prev_idx/next_idx zaten kendi bacaklarinin
            # final_validate'inden gecmis GUVENILIR noktalar - yalniz YENI yay
            # + bu iki komsu nokta yeniden dogrulanir (bkz. yukaridaki docstring).
            local_path = np.vstack((out[prev_idx:prev_idx + 1], sampled, out[next_idx:next_idx + 1]))
            ok, why = validator.path_ok(local_path)
            if not ok:
                failure_reason = f"fillet arazi/zone dogrulamasindan gecmedi: {why}"
                continue
            applied = (prev_idx, next_idx, sampled, achieved_capture, radius)
            break

        if applied is None:
            detail["reason"] = failure_reason
            if math.isfinite(min_capture):
                detail["required_capture_m"] = round(min_capture, 3)
            details.append(detail)
            continue

        prev_idx, next_idx, sampled, achieved_capture, radius = applied
        removed = next_idx - prev_idx - 1
        out = np.vstack((out[:prev_idx + 1], sampled, out[next_idx:]))
        shift += len(sampled) - removed
        detail.update(
            status="APPLIED",
            radius_m=round(float(radius), 3),
            achieved_capture_m=round(float(achieved_capture), 3),
        )
        details.append(detail)
    return out, details


def _cross_region_formation_altitude_raise_chain(
    points: np.ndarray, offsets: np.ndarray,
    runtimes: list[RegionRuntime], regions: list[RegionManifest], ref: RegionRuntime,
) -> float:
    """`skypath_adapter.py#_formation_altitude_raise` ile AYNI mantik, ama
    tek bir `svc.terrain` yerine `_stitched_terrain_heights_chain` kullanir
    (dikilmis rota N farkli bolgeyi kapsayabilir)."""
    _, slots = _formation_slot_paths(points, offsets)
    if len(slots) == 0:
        return 0.0
    required_raise = 0.0
    clearance = max(rt.cfg.vertical_clearance_m for rt in runtimes)
    for start in range(0, len(slots), 50_000):
        chunk = slots[start:start + 50_000]
        terrain, assigned = _stitched_terrain_heights_chain(runtimes, regions, ref, chunk[:, 0], chunk[:, 1])
        if not np.all(assigned):
            raise NoPathError(
                "formasyon zarfi zincirdeki hicbir bolgenin kapsamina girmeyen bir nokta iceriyor"
            )
        required_raise = max(required_raise, float(np.max(terrain + clearance - chunk[:, 2])))
    return max(0.0, required_raise)


def _cross_region_validate_formation_sweep_chain(
    points: np.ndarray, offsets: np.ndarray,
    runtimes: list[RegionRuntime], regions: list[RegionManifest], ref: RegionRuntime,
) -> None:
    """`skypath_adapter.py#_validate_formation_sweep` ile AYNI mantik, ama
    `_stitched_terrain_heights_chain` ile bolgeye-duyarli arazi ornegi alir.

    NFZ bu yolda desteklenmedigi icin (bkz. modul docstring'i) zone taramasi
    yapmaz — yalniz arazi/tavan kontrolu.
    """
    path, slots = _formation_slot_paths(points, offsets)
    if len(slots) == 0:
        return
    slot_count = int(np.asarray(offsets).shape[-2])
    ceiling = min(rt.cfg.ceiling_m for rt in runtimes)
    clearance = max(rt.cfg.vertical_clearance_m for rt in runtimes)
    for start in range(0, len(slots), 50_000):
        chunk = slots[start:start + 50_000]
        terrain, assigned = _stitched_terrain_heights_chain(runtimes, regions, ref, chunk[:, 0], chunk[:, 1])
        if not np.all(assigned):
            flat_idx = int(np.nonzero(~assigned)[0][0])
            route_idx, slot_idx = divmod(start + flat_idx, slot_count)
            raise NoPathError(
                f"formasyon zarfı hicbir bolgenin kapsaminda degil: rota noktasi {route_idx}, "
                f"UAV slotu {slot_idx + 1}"
            )
        unsafe = np.nonzero(chunk[:, 2] < terrain + clearance - 1e-9)[0]
        if len(unsafe):
            flat_idx = start + int(unsafe[0])
            route_idx, slot_idx = divmod(flat_idx, slot_count)
            raise NoPathError(
                f"formasyon zarfı araziye guvenli degil: rota noktasi {route_idx}, "
                f"UAV slotu {slot_idx + 1}"
            )
        if np.any(chunk[:, 2] > ceiling):
            raise NoPathError("formasyon zarfı servis tavanini asiyor")


class GlobalRegionCoordinator:
    def __init__(self, catalog: RegionCatalog, pool: RegionServicePool):
        self.catalog = catalog
        self.pool = pool

    def plan(
        self,
        mission_id: str,
        start_point: dict,
        goal_point: dict,
        csv_path: str,
        mission_ceiling_msl: float | None = None,
        max_candidates: int = DEFAULT_MAX_PORTAL_CANDIDATES,
        checkpoint_capture_radius_m: float = DEFAULT_PORTAL_CAPTURE_RADIUS_M,
        formation_offsets: np.ndarray | None = None,
        line_offsets: np.ndarray | None = None,
        max_hops: int = DEFAULT_MAX_HOPS,
    ) -> dict:
        start_lon, start_lat = float(start_point["lon"]), float(start_point["lat"])
        goal_lon, goal_lat = float(goal_point["lon"]), float(goal_point["lat"])
        start_alt = float(start_point.get("alt", 0.0) or 0.0)
        goal_alt = float(goal_point.get("alt", 0.0) or 0.0)

        region_start = self.catalog.best_region_for_point(start_lon, start_lat)
        region_goal = self.catalog.best_region_for_point(goal_lon, goal_lat)

        if region_start.region_id == region_goal.region_id:
            raise RegionRoutingError(
                f"start ve goal ayni bolgede ({region_start.region_id!r}) — "
                "GlobalRegionCoordinator yalniz FARKLI bolgeler arasi rota icindir"
            )

        chain_ids = self.catalog.shortest_region_path(
            region_start.region_id, region_goal.region_id, max_hops=max_hops,
        )
        if chain_ids is None:
            raise RegionRoutingError(
                f"NO_PATH: {region_start.region_id!r} -> {region_goal.region_id!r} arasinda "
                f"komsuluk grafinde en fazla {max_hops} sicramali bir bolge zinciri yok"
            )

        runtimes = [self.pool.acquire(rid) for rid in chain_ids]
        regions = [self.catalog.get(rid) for rid in chain_ids]
        try:
            outcome = self._plan_chain_greedy(
                mission_id, runtimes, regions,
                start_lon, start_lat, start_alt, goal_lon, goal_lat, goal_alt,
                mission_ceiling_msl, checkpoint_capture_radius_m, max_candidates,
                formation_offsets, line_offsets,
            )
            if outcome is None:
                raise NoPathError(
                    f"sinir gecisli rota bulunamadi ({' -> '.join(chain_ids)}); "
                    f"bacak basina en fazla {max_candidates} portal adayi denendi"
                )
            combined_arr, latlon_rows, junction_details, altitude_raise_m, portal_points = outcome
            self._write_metric_csv(csv_path, combined_arr)
            return self._build_result(
                mission_id, runtimes, chain_ids, combined_arr, latlon_rows,
                junction_details, mission_ceiling_msl, checkpoint_capture_radius_m,
                altitude_raise_m, portal_points,
            )
        finally:
            for rid in chain_ids:
                self.pool.release(rid)

    def _plan_chain_greedy(
        self, mission_id, runtimes: list[RegionRuntime], regions: list[RegionManifest],
        start_lon, start_lat, start_alt, goal_lon, goal_lat, goal_alt,
        mission_ceiling_msl, checkpoint_capture_radius_m, max_candidates,
        formation_offsets: np.ndarray | None, line_offsets: np.ndarray | None,
    ):
        """Zincirdeki her sinir icin GREEDY portal secimi: ilk basarili aday
        hemen kabul edilir, sonraki sinirin basarisizligi durumunda bu
        secime GERI DONULMEZ (bkz. modul docstring'i). Basarisizlikta None
        doner (aday tukendi ya da zincirin sonunda formasyon zarfi guvensiz)."""
        n = len(runtimes)
        legs: list[tuple[RegionRuntime, np.ndarray]] = []
        portal_points: list[tuple[float, float, float]] = []
        incoming_heading = None
        cur_lon, cur_lat, cur_alt = start_lon, start_lat, start_alt

        for i in range(n):
            rt = runtimes[i]
            is_last = i == n - 1
            if is_last:
                candidates = [(goal_lon, goal_lat)]
            else:
                overlap = self.catalog.overlap_bbox(regions[i], regions[i + 1])
                if overlap is None:
                    return None  # are_neighbors zaten garanti etmeliydi - sanity
                candidates = _candidate_portal_points(
                    (cur_lon, cur_lat), (goal_lon, goal_lat), overlap, max_candidates,
                )

            chosen = None
            for cand_lon, cand_lat in candidates:
                entry_x, entry_y = rt.to_metric.transform(cur_lon, cur_lat)
                exit_x, exit_y = rt.to_metric.transform(cand_lon, cand_lat)
                try:
                    entry_alt = _safe_altitude(rt, entry_x, entry_y, cur_alt, mission_ceiling_msl)
                    if is_last:
                        exit_alt = _safe_altitude(rt, exit_x, exit_y, goal_alt, mission_ceiling_msl)
                    else:
                        # Portal FIZIKSEL olarak TEK bir irtifada olmali (bu
                        # bacagin bitisi = bir sonrakinin baslangici); iki
                        # bolgenin de terrain'ine gore gereken en yuksek
                        # guvenli deger alinir.
                        next_rt = runtimes[i + 1]
                        next_x, next_y = next_rt.to_metric.transform(cand_lon, cand_lat)
                        base_alt = 0.5 * (entry_alt + goal_alt)
                        exit_alt = max(
                            _safe_altitude(rt, exit_x, exit_y, base_alt, mission_ceiling_msl),
                            _safe_altitude(next_rt, next_x, next_y, base_alt, mission_ceiling_msl),
                        )
                except ValueError:
                    continue
                try:
                    r = rt.service.plan(
                        np.array([entry_x, entry_y, entry_alt], np.float64),
                        np.array([exit_x, exit_y, exit_alt], np.float64),
                        mission_id=f"{mission_id}-leg-{i}",
                        incoming_heading=incoming_heading,
                        mission_ceiling_m=mission_ceiling_msl,
                    )
                except (SkyPathError, ValueError):
                    continue
                if r["state"] != "READY":
                    continue
                leg_arr = _route_to_polyline(r["route"])
                if len(leg_arr) < 2:
                    continue
                chosen = (leg_arr, cand_lon, cand_lat, exit_alt)
                break

            if chosen is None:
                return None
            leg_arr, cand_lon, cand_lat, exit_alt = chosen
            legs.append((rt, leg_arr))
            if not is_last:
                portal_points.append((cand_lon, cand_lat, exit_alt))
                # incoming_heading bir sonraki bolge icin: bu bacagin son iki
                # noktasi arasindaki yon, WGS84 uzerinden bir sonraki
                # bolgenin metrigine tasinir — iki farkli LCC'nin izdustum
                # donusu farkini dogru hesaba katmak icin ham vektor
                # DOGRUDAN tasinamaz.
                next_rt = runtimes[i + 1]
                prev_wgs = rt.to_wgs84.transform(leg_arr[-2][0], leg_arr[-2][1])
                last_wgs = rt.to_wgs84.transform(leg_arr[-1][0], leg_arr[-1][1])
                prev_next = next_rt.to_metric.transform(*prev_wgs)
                last_next = next_rt.to_metric.transform(*last_wgs)
                incoming_heading = np.array(
                    [last_next[0] - prev_next[0], last_next[1] - prev_next[1], 0.0], np.float64,
                )
            cur_lon, cur_lat, cur_alt = cand_lon, cand_lat, exit_alt

        # Dikis: tum bacaklari runtimes[0]'in ("ref") CRS'ine tasi.
        ref = runtimes[0]
        combined = legs[0][1]
        junction_indices: list[int] = []
        for i in range(1, n):
            rt_i, leg_i = legs[i]
            lons, lats = rt_i.to_wgs84.transform(leg_i[:, 0], leg_i[:, 1])
            x_ref, y_ref = ref.to_metric.transform(lons, lats)
            leg_i_ref = np.column_stack([x_ref, y_ref, leg_i[:, 2]])
            junction_indices.append(len(combined) - 1)
            combined = np.vstack([combined, leg_i_ref[1:]])

        chain_validator = _ChainStitchedValidator(runtimes, regions, ref)
        smoothed, junction_details = _soften_chain_junctions(
            combined, junction_indices, chain_validator, checkpoint_capture_radius_m, ref.cfg,
        )
        for jd in junction_details:
            if jd["status"] == "SKIPPED":
                return None

        altitude_raise_m = 0.0
        if formation_offsets is not None and line_offsets is not None:
            phase_offsets = _formation_phase_offsets(smoothed, formation_offsets, line_offsets)
            has_lateral_extent = bool(np.any(np.abs(phase_offsets[:, :, 0]) > 1e-9))
            if has_lateral_extent:
                raise_m = _cross_region_formation_altitude_raise_chain(
                    smoothed, phase_offsets, runtimes, regions, ref,
                )
                if raise_m > 1e-6:
                    smoothed = smoothed.copy()
                    smoothed[:, 2] += raise_m
                    ceiling = min(rt.cfg.ceiling_m for rt in runtimes)
                    if float(np.max(smoothed[:, 2])) > ceiling:
                        return None  # zincirin bu secimiyle formasyon sigmiyor
                    altitude_raise_m = raise_m
                # phase_offsets xy'ye bagli (z'den bagimsiz), z yukselse de gecerli kalir.
                _cross_region_validate_formation_sweep_chain(
                    smoothed, phase_offsets, runtimes, regions, ref,
                )

        lons, lats = ref.to_wgs84.transform(smoothed[:, 0], smoothed[:, 1])
        latlon_rows = [
            {"latitude": float(la), "longitude": float(lo), "altitude_msl": float(z)}
            for lo, la, z in zip(lons, lats, smoothed[:, 2])
        ]
        return smoothed, latlon_rows, junction_details, altitude_raise_m, portal_points

    @staticmethod
    def _write_metric_csv(csv_path: str, arr: np.ndarray) -> None:
        out = Path(csv_path).resolve()
        out.parent.mkdir(parents=True, exist_ok=True)
        with open(out, "w", encoding="utf-8", newline="") as f:
            f.write("x,y,z\n")
            for x, y, z in arr:
                f.write(f"{x:.3f},{y:.3f},{z:.3f}\n")

    @staticmethod
    def _build_result(
        mission_id, runtimes: list[RegionRuntime], chain_ids: list[str],
        arr, latlon_rows, junction_details: list[dict],
        mission_ceiling_msl, checkpoint_capture_radius_m: float,
        formation_altitude_raise_m: float,
        portal_points: list[tuple[float, float, float]],
    ) -> dict:
        ref = runtimes[0]
        return {
            "mission_id": mission_id,
            "state": "READY",
            "error_details": None,
            "dst_crs": ref.cfg.metric_crs,
            "waypoints": int(len(arr)),
            "raw_waypoints": int(len(arr)),
            "via_points": 0,
            "checkpoint_mode": "PASS_THROUGH",
            "checkpoint_capture_radius_m": round(checkpoint_capture_radius_m, 3),
            "checkpoint_junctions": junction_details,
            "waypoint_junction_angles_deg": [j.get("straight_angle_deg") for j in junction_details],
            "orbit_loop_start_idx": None,
            "hold_altitude_msl": None,
            "mission_ceiling_msl": mission_ceiling_msl,
            "hold_altitude_applied": False,
            "hold_altitude_reason": None,
            "formation_altitude_raise_m": round(float(formation_altitude_raise_m), 3),
            "takeoff_line_switch_m": TAKEOFF_LINE_SWITCH_M,
            "terminal_line_switch_m": TERMINAL_LINE_SWITCH_M,
            "restricted_geometry": None,
            "latlon_rows": latlon_rows,
            "store": None,
            "planner_profile": "global",
            "cache_hit": False,
            "global": {
                "planner_mode": "GLOBAL_MULTI_REGION",
                "regions": list(chain_ids),
                "hops": len(chain_ids) - 1,
                "portals_wgs84": [[lon, lat] for lon, lat, _alt in portal_points],
            },
        }
