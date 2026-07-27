"""Post-process: raw-path gate, cok-gecisli shortcut, kose-bazli fillet (belge §10).

YASAKLARA dikkat:
- Raw-path gate smoothing'den ONCE; smoothing guvensiz raw path'i maskeleyemez.
- Shortcut fixed-point'e kadar cok gecis (tek greedy gecis YASAK).
- Fillet dogrulamasi yayin KENDISINI ornekler (kirisi degil).
- Bir kosenin fillet'i basarisiz olursa SADECE o kose keskin kalir; rota-geneli
  pruned fallback YASAK.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from .config import PlannerConfig
from .errors import NoSafeRawPathError
from .validate import Validator
from .zones import InflatedZone

_ARC_SAMPLE_M = 20.0     # yay orneklemesi
_LEVEL_Z_TOL = 1e-6      # yay sabit-z: kose ancak iki teget noktasi ayni katmandaysa
_FILLET_ATTEMPTS = 6


# ---------- 1. raw-path gate (invariant 3) ----------

def raw_path_gate(
    pts: np.ndarray, validator: Validator, zones: list[InflatedZone] | None = None
) -> None:
    """A*'in ham cikti yolunu smoothing'den ONCE dogrular; basarisizsa `NoSafeRawPathError` firlatir.

    Bu gate'in smoothing'den once calismasi kasitlidir: shortcut/fillet
    asamalari asla guvensiz bir ham yolu "duzeltip" maskeleyemez (invariant 3).
    """
    ok, why = validator.path_ok(pts, zones)
    if not ok:
        raise NoSafeRawPathError(f"raw path guvenli degil: {why}")


# ---------- 2. cok-gecisli visibility shortcut ----------

def shortcut_multipass(
    pts: np.ndarray,
    validator: Validator,
    zones: list[InflatedZone] | None = None,
    max_passes: int = 32,
) -> np.ndarray:
    """Ara waypoint'leri LoS+gamma guvenliyse sil; fixed-point'e kadar tekrarla.

    Silme, kayan bir Python list'te `del` (kalan uzunlukla orantili, O(n))
    yerine bir "sonraki-indeks" baglantili listesiyle O(1) yapilir — ayni
    noktalar ayni sirayla silinir (davranis/cikti degismez), sadece cok
    noktali/agir zikzakli ham yollarda (bkz. PROGRESS.md 2026-07-21
    arastirmasi) pass basina O(n^2) kayma maliyetini O(n)'e indirir.
    """
    points = np.asarray(pts, np.float64)
    n = len(points)
    if n < 3:
        return points.copy()
    nxt = list(range(1, n)) + [-1]
    for _ in range(max_passes):
        changed = False
        cur = 0
        while nxt[cur] != -1 and nxt[nxt[cur]] != -1:
            mid = nxt[cur]
            nxt2 = nxt[mid]
            if validator.segment_ok(points[cur], points[nxt2], zones):
                nxt[cur] = nxt2
                changed = True
                # ayni cur'da kal: yeni mid (nxt2) de dusebilir
            else:
                cur = mid
        if not changed:
            break
    out = []
    cur = 0
    while cur != -1:
        out.append(points[cur])
        cur = nxt[cur]
    return np.asarray(out)


# ---------- 3. kose-bazli fillet-arc smoothing ----------

@dataclass
class LineSeg:
    """Nihai rotadaki duz bir segment (fillet'lenememis veya fillet-arasi kalan kisim)."""

    p0: np.ndarray
    p1: np.ndarray

    @property
    def length(self) -> float:
        return float(np.linalg.norm(self.p1 - self.p0))


@dataclass
class ArcSeg:
    """Bir kosede fillet ile yerlestirilmis sabit-irtifa, sabit-yaricapli yatay yay."""

    center_xy: np.ndarray   # (2,)
    radius: float
    a0: float               # baslangic acisi [rad]
    a1: float               # bitis acisi [rad] (isaretli sweep: a1-a0)
    z: float

    def sample(self, step_m: float = _ARC_SAMPLE_M) -> np.ndarray:
        sweep = self.a1 - self.a0
        arclen = abs(sweep) * self.radius
        n = max(3, int(math.ceil(arclen / step_m)) + 1)
        a = np.linspace(self.a0, self.a1, n)
        return np.column_stack([
            self.center_xy[0] + self.radius * np.cos(a),
            self.center_xy[1] + self.radius * np.sin(a),
            np.full(n, self.z),
        ])

    @property
    def start(self) -> np.ndarray:
        return self.sample()[0]

    @property
    def end(self) -> np.ndarray:
        return self.sample()[-1]

    @property
    def length(self) -> float:
        return abs(self.a1 - self.a0) * self.radius


def _build_fillet(p_prev, p, p_next, r) -> ArcSeg | None:
    """Kose icin sabit-z yatay fillet yayi kur. Kurulamiyorsa None.

    Sart: teget noktalari ayni irtifada (sabit-z yay, cikti semasiyla uyumlu)
    ve teget offset'i komsu segmentlerin yarisini asmasin.
    """
    u3 = p - p_prev
    w3 = p_next - p
    lu, lw = np.linalg.norm(u3), np.linalg.norm(w3)
    if lu < 1e-9 or lw < 1e-9:
        return None
    u = u3[:2] / max(np.linalg.norm(u3[:2]), 1e-12)
    w = w3[:2] / max(np.linalg.norm(w3[:2]), 1e-12)
    cross = u[0] * w[1] - u[1] * w[0]
    dot = float(np.clip(u @ w, -1.0, 1.0))
    theta = math.acos(dot)          # donus acisi
    if theta < math.radians(1.0) or theta > math.radians(175.0):
        return None                 # duz ya da neredeyse geri donus: yay anlamsiz
    d = r * math.tan(theta / 2.0)   # teget offseti
    if d > 0.5 * lu or d > 0.5 * lw:
        return None                 # komsu segmentlere sigmiyor
    # teget noktalari (3B — z dogrusal ilerler)
    t1 = p - u3 * (d / lu)
    t2 = p + w3 * (d / lw)
    if abs(t1[2] - t2[2]) > _LEVEL_Z_TOL:
        return None                 # sabit-z yay kurulamaz (tirmanisli kose)
    z = float(t1[2])
    side = 1.0 if cross > 0 else -1.0
    n1 = np.array([-u[1], u[0]]) * side     # donus tarafina normal
    center = t1[:2] + n1 * r
    a0 = math.atan2(t1[1] - center[1], t1[0] - center[0])
    a1 = math.atan2(t2[1] - center[1], t2[0] - center[0])
    # isaretli sweep'i donus yonuyle tutarli hale getir
    sweep = a1 - a0
    if side > 0 and sweep < 0:
        sweep += 2 * math.pi
    if side < 0 and sweep > 0:
        sweep -= 2 * math.pi
    return ArcSeg(center_xy=center, radius=r, a0=a0, a1=a0 + sweep, z=z)


def fillet_path(
    pts: np.ndarray,
    validator: Validator,
    cfg: PlannerConfig,
    zones: list[InflatedZone] | None = None,
) -> list[LineSeg | ArcSeg]:
    """Her koseyi bagimsiz fillet'le (belge §10 pseudocode'unun birebir uygulamasi).

    Bir kosenin basarisizligi digerlerinin kabul edilmis yaylarini SILMEZ.
    """
    pts = np.asarray(pts, np.float64)
    n = len(pts)
    if n < 3:
        return [LineSeg(pts[0], pts[1])] if n == 2 else []

    # kose -> kabul edilen yay (veya None = keskin)
    arcs: dict[int, ArcSeg] = {}
    # her segmentin iki ucundan ne kadar "yendigini" izle (teget offsetler)
    cut_end = np.zeros(n - 1)    # segment i'nin p[i+1] tarafindan kesilen kismi
    cut_start = np.zeros(n - 1)  # segment i'nin p[i] tarafindan kesilen kismi

    for c in range(1, n - 1):
        # Fiziksel yaricap asla r_min(v_min)'in altina indirilmez. Enerji/sure
        # modeli cruise hizini fiyatlamaya devam eder; yavaslama meta sinyalidir.
        radii = (cfg.r_min_m, cfg.r_min_at_vmin_m)
        seg_in = c - 1
        seg_out = c
        l_in = float(np.linalg.norm(pts[c] - pts[c - 1]))
        l_out = float(np.linalg.norm(pts[c + 1] - pts[c]))
        for r in radii:
            arc = _build_fillet(pts[c - 1], pts[c], pts[c + 1], r)
            if arc is not None:
                # teget offset komsu koselerin kestigiyle cakismasin
                theta_d = r * math.tan(
                    math.acos(float(np.clip(
                        ((pts[c] - pts[c - 1])[:2] / max(np.linalg.norm((pts[c] - pts[c - 1])[:2]), 1e-12))
                        @ ((pts[c + 1] - pts[c])[:2] / max(np.linalg.norm((pts[c + 1] - pts[c])[:2]), 1e-12)),
                        -1.0, 1.0)) / 2.0)
                )
                fits = (
                    theta_d + cut_start[seg_in] <= l_in - 1e-6
                    and theta_d + cut_end[seg_out] <= l_out - 1e-6
                )
                # yayin KENDISINI ornekleyerek dogrula (kiris DEGIL)
                if fits and validator.sampled_points_ok(arc.sample(), zones):
                    arcs[c] = arc
                    cut_end[seg_in] = max(cut_end[seg_in], theta_d)
                    cut_start[seg_out] = max(cut_start[seg_out], theta_d)
                    break
        # Sabit-z olmayan dikey kose bu fillet semasinda yaylanamaz; raw yol
        # guvenli kalir. Geometrik olarak yay sigmayan yatay kose ise artik
        # uculamaz "sharp" degil, planlama hatasidir.
        if c not in arcs:
            planar = _build_fillet(pts[c - 1], pts[c], pts[c + 1], cfg.r_min_at_vmin_m)
            u, w = (pts[c] - pts[c - 1])[:2], (pts[c + 1] - pts[c])[:2]
            theta = math.degrees(math.acos(float(np.clip(np.dot(u, w) / max(np.linalg.norm(u) * np.linalg.norm(w), 1e-12), -1.0, 1.0))))
            if planar is None and theta >= 1.0 and abs(pts[c - 1][2] - pts[c][2]) < _LEVEL_Z_TOL and abs(pts[c][2] - pts[c + 1][2]) < _LEVEL_Z_TOL:
                raise NoSafeRawPathError("sharp_corner: r_min(v_min) koseye sigmiyor; yeniden planlama gerekli")

    # Segmentleri kompoze et + KISALTILMIS cizgileri de dogrula. Yay teget
    # noktasi cizgi ucunu ~onlarca metre kaydirir; 100 m'lik LoS ornekleme
    # FAZI degisir ve zemin+clearance sinirinda gecen bir rotada final
    # validation'in gordugu ornek noktasi ihlale denk gelebilir (Ankara->Sivas
    # vakasi: ham yol ve shortcut gate'ten gecti, fillet'in kestigi cizgi
    # final'de dustu). Ilke: smoothing'in urettigi HER geometri uretim yerinde
    # AYNI validator cagrisiyla dogrulanir; dogrulanamayan donusum UYGULANMAZ —
    # sucla iliskili yay(lar) iptal edilir, kose ham polyline'a doner (ham
    # segmentler gate'ten gecmis, ayni-fazli geometridir). Dongu her turda en
    # az bir yay dusurdugu icin sinirli sayida adimda sabitlenir.
    while True:
        route: list[LineSeg | ArcSeg] = []
        # route indeksindeki LineSeg'in uclarini belirleyen komsu yay koseleri
        line_owners: list[tuple[int | None, int | None]] = []
        cursor = pts[0]
        prev_arc_corner: int | None = None
        for c in range(1, n - 1):
            arc = arcs.get(c)
            if arc is None:
                route.append(LineSeg(cursor, pts[c]))
                line_owners.append((prev_arc_corner, None))
                cursor = pts[c]
                prev_arc_corner = None
            else:
                t1, t2 = arc.start, arc.end
                route.append(LineSeg(cursor, t1))
                line_owners.append((prev_arc_corner, c))
                route.append(arc)
                line_owners.append((None, None))  # yay — zaten dogrulandi
                cursor = t2
                prev_arc_corner = c
        route.append(LineSeg(cursor, pts[-1]))
        line_owners.append((prev_arc_corner, None))

        implicated: set[int] = set()
        for seg, (before, after) in zip(route, line_owners):
            if not isinstance(seg, LineSeg) or seg.length <= 1e-6:
                continue
            if validator.segment_ok(seg.p0, seg.p1, zones):
                continue
            owners = {o for o in (before, after) if o is not None}
            if not owners:
                # iki ucu da ham nokta olan cizgi gate'ten gecmis olmali —
                # buraya dusmek gercek bir tutarsizliktir, ustte yakalansin
                raise NoSafeRawPathError("fillet: ham segment dogrulanamadi (gate/final tutarsizligi)")
            implicated |= owners
        if not implicated:
            break
        for c in implicated:
            arcs.pop(c, None)

    # sifir-uzunluk artiklarini temizle
    return [s for s in route if s.length > 1e-6]


# ---------- 4. final validation (invariant 4) ----------

def final_validate(
    route: list[LineSeg | ArcSeg],
    validator: Validator,
    zones: list[InflatedZone] | None = None,
) -> None:
    """Tum rota (yaylar orneklenerek) yeniden dogrulanir. Gecmezse
    NoSafeRawPathError — bu asamada hata, ustteki katmana aynen yukselir."""
    for i, seg in enumerate(route):
        if isinstance(seg, LineSeg):
            if not validator.segment_ok(seg.p0, seg.p1, zones):
                raise NoSafeRawPathError(f"final validation: line segment {i} guvensiz")
        else:
            if not validator.sampled_points_ok(seg.sample(), zones):
                raise NoSafeRawPathError(f"final validation: arc segment {i} guvensiz")


def route_points(route: list[LineSeg | ArcSeg]) -> np.ndarray:
    """Rotanin ornek nokta dizisi (benchmark/gorsellestirme icin)."""
    out = []
    for seg in route:
        if isinstance(seg, LineSeg):
            out.append(np.stack([seg.p0, seg.p1]))
        else:
            out.append(seg.sample())
    return np.concatenate(out)


def route_length(route: list[LineSeg | ArcSeg]) -> float:
    """Rotanin toplam uzunlugu (metre); yaylarin yay-uzunlugu, cizgilerin duz uzunlugu toplanir."""
    return float(sum(s.length for s in route))
