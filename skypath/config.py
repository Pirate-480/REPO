"""Merkezi, immutable planlayici konfigurasyonu (belge §4, §5).

Tum arac kisitlari ve enerji modeli katsayilari buradan gelir; kod icinde
sabit gomulmez.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

G = 9.80665  # m/s^2

# Turkiye prototipi icin dusuk-distorsiyonlu Lambert Conformal Conic.
# Metrik uzay: tum mesafe/grid hesaplari bu CRS'te yapilir.
TURKEY_LCC = (
    "+proj=lcc +lat_1=36.5 +lat_2=40.5 +lat_0=38.5 +lon_0=35 "
    "+x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs"
)


@dataclass(frozen=True)
class PlannerConfig:
    # --- kinematik kisitlar ---
    max_gamma_deg: float = 20.0        # max tirmanis/inis acisi
    max_bank_deg: float = 30.0         # max yatis acisi
    # Hobi tipi sabit kanatli demo profili: 10,000 ft servis tavani, 70 KTAS seyir.
    ceiling_m: float = 3048.0          # 10,000 ft MSL servis tavani
    v_cruise_mps: float = 36.011       # 70 KTAS -> m/s
    # Resmi kaynakta stall/approach hizi yayinlanmadigi icin muhendislik varsayimi.
    v_min_mps: float = 20.0            # dogrulanmis ucus zarfi gelene kadar dondurulmaz

    # --- emniyet tamponlari ---
    vehicle_radius_m: float = 3.0
    horizontal_safety_distance_m: float = 30.0
    position_uncertainty_m: float = 15.0
    zone_extra_safety_margin_m: float = 20.0
    formation_radius_m: float = 0.0
    vertical_clearance_m: float = 100.0  # terrain ustune eklenen dikey pay
    # Runtime-only NFZ arama rehberi: yasak bolgenin disindaki bu halka,
    # tile-native A* icin pahali gorunur. Zone'un ici yine kesin maske ile
    # kapatilidir; bu degerler disk CSR agirliklarina yazilmaz.
    nfz_soft_guard_m: float = 10_000.0
    nfz_soft_cost_multiplier: float = 6.0

    # --- enerji modeli (sabit kanatli; ihaverse degerleri buraya plug'lanir) ---
    mass_kg: float = 800.0             # SkyPath azami kalkis agirligi; gorev kutlesiyle kalibre edilmeli
    wing_area_m2: float = 1.2          # S
    aspect_ratio: float = 10.0         # AR
    oswald_e: float = 0.8              # e
    c_d0: float = 0.03                 # sifir-lift surukleme
    descent_credit_eta: float = 0.2    # inis kredisi [0, ~0.3]

    # --- grid / build parametreleri ---
    grid_spacing_m: float = 500.0      # tek yogunluk parametresi
    # SkyPath operasyonel irtifasi 8,000 ft (~2438 m), servis tavani 10,000 ft.
    alt_layers_m: tuple[float, ...] = (1500.0, 2000.0, 2500.0, 3000.0)
    los_sample_step_m: float = 100.0   # LoS orneklemesi (<= ~250 m)
    tile_size_m: float = 50_000.0      # CSR store tile boyutu

    # --- runtime ---
    load_margin_m: float = 20_000.0    # bbox etrafina eklenen pay
    attach_k: int = 12                 # endpoint attachment aday sayisi
    attach_min_edges: int = 3          # yeterli baglanti (early-exit)
    attach_heading_penalty_m: float = 1_000.0
    # P0 taban olcumu (2026-07-16): 60 km yari-genislik, 340 km'lik duz rotada
    # 39 karo / ~2.7M node yukluyordu — merge VE A* maliyetinin ana carpani.
    # Adversaryal + eski benchmark'ta widening orani ve rota gecerliligi
    # korunarak 25 km'ye cekildi; dar koridorda yol yoksa W 2x/4x/8x buyur
    # (bir kademe daha — 25km tabani 60km'den dar basladigi icin).
    corridor_half_width_m: float = 25_000.0
    corridor_max_expansions: int = 3   # W, 2W, 4W, 8W
    # 2 GB -> 8 GB (2026-07-21): kullanici raporu — aktif ucan bir gorevin
    # yakinina yeni hedef gonderildiginde bu koridorun tile'lari, aradaki
    # ILGISIZ (uzak bolgeli) planlama trafigi tarafindan 2 GB'lik LRU'dan
    # tasinip atilabiliyordu; sonraki "yakin" istek boylece sicak degil,
    # soguk basliyordu. Makine 32 GB RAM'e sahip; 8 GB cok daha fazla
    # kosut/art arda koridorun ayni anda sicak kalmasina izin verir,
    # herhangi bir mimari degisiklik gerektirmez (bkz. tileprovider.py#
    # SQLiteTileProvider._cache, salt-LRU, "pin" mantigi yok).
    tile_cache_budget_bytes: int = 8 * 1024**3

    # --- projeksiyon ---
    metric_crs: str = TURKEY_LCC

    @staticmethod
    def for_bbox_wgs84(west: float, south: float, east: float, north: float, **overrides) -> "PlannerConfig":
        """Verilen WGS84 operasyon bolgesi (bbox) icin dusuk-distorsiyonlu bir
        Lambert Conformal Conic projeksiyonu turetir — TURKEY_LCC'nin
        Turkiye disindaki herhangi bir bolge icin genel karsiligi.

        Standart paralleller Snyder kuralinca lat araliginin 1/6 ve 5/6
        noktalarina konur (iki-paralelli LCC icin bolge genelinde olcek
        distorsiyonunu minimize eden standart secim); merkez bbox ortasidir.
        """
        if not (west < east and south < north):
            raise ValueError("gecersiz bbox: west<east ve south<north olmali")
        lat_span = north - south
        lat_1 = south + lat_span / 6.0
        lat_2 = south + lat_span * 5.0 / 6.0
        lat_0 = (south + north) / 2.0
        lon_0 = (west + east) / 2.0
        crs = (
            f"+proj=lcc +lat_1={lat_1:.6f} +lat_2={lat_2:.6f} +lat_0={lat_0:.6f} "
            f"+lon_0={lon_0:.6f} +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs"
        )
        return PlannerConfig(metric_crs=crs, **overrides)

    @property
    def weight_n(self) -> float:
        """Arac agirligi [N] (kutle x G) — enerji modelinde dogrudan kullanilir."""
        return self.mass_kg * G

    @property
    def max_gamma_rad(self) -> float:
        """Azami tirmanis/inis acisi, radyan cinsinden (`max_gamma_deg`'in donusumu)."""
        return math.radians(self.max_gamma_deg)

    @property
    def r_min_m(self) -> float:
        """Minimum donus yaricapi: R = v^2 / (g tan(bank))."""
        return self.v_cruise_mps**2 / (G * math.tan(math.radians(self.max_bank_deg)))

    @property
    def r_min_at_vmin_m(self) -> float:
        return self.v_min_mps**2 / (G * math.tan(math.radians(self.max_bank_deg)))

    @property
    def horizontal_buffer_m(self) -> float:
        """Yatay emniyet tamponu (belge §4)."""
        return (
            self.vehicle_radius_m
            + self.horizontal_safety_distance_m
            + self.position_uncertainty_m
            + self.zone_extra_safety_margin_m
            + self.formation_radius_m
        )
