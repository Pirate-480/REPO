# kinematik/physics.py
# Kinematik motorlar — main.py'den taşındı. Bağımlılık-hafif yaprak modül:
# state.py'nin hiçbir ismine dokunmaz (kendi kurucu argümanları + aşağıdaki
# modül sabitleriyle çalışır).
import math
import random
import time

import numpy as np
import pandas as pd
import shapely
from pyproj import Transformer

from console_logging import log_event
from formation import FORMATIONS, rotate_offset
from alarms import AlarmManager, AltitudeLimitRule, DEFAULT_RULES, TelemetrySnapshot

# Pil/yakıt azalma hızı — CoordinatedUAVEngine.update()/_fly_towards() HER
# çağrıldığında `- BATTERY_DRAIN_PER_SECOND * dt` uygulanır. dt'ler üzerinden
# toplandığında GERÇEK ZAMANDA saniyede %1 (0.01) azalma anlamına gelir (canlı
# testte doğrulandı: 1000 simüle saniyede %100'den %90'a düştü). Frontend'in
# ARTIK hiçbir "tahmini azalma hızı" varsaymasına gerek yok — bu sabit,
# backend'in KENDİ gerçek simülasyon hızıdır, battery/fuel ETA hesapları
# (bkz. SwarmEngine.get_derived_metrics) bunu kullanır.
BATTERY_DRAIN_PER_SECOND = 0.01
# frontend'in eski (silinmiş) services/TelemetryData.js#RTB_BATTERY_THRESHOLD
# ile AYNI değer — RTB'yi TETİKLEYEN eşik (şu an bu tetikleme hâlâ frontend'de,
# bkz. useHybridEngine.js; burada SADECE "eşiğe kaç dakika kaldı" tahmini için kullanılır).
RTB_BATTERY_THRESHOLD_PCT = 15.0
# Risk skoru hesabı için (eski, silinmiş SIM motorunun computeFuelBatteryRisk'iyle
# AYNI eşikler/formül — bkz. SwarmEngine.get_derived_metrics).
LOW_FUEL_THRESHOLD_PCT = 20.0
LOW_BATTERY_RISK_THRESHOLD_PCT = 20.0

# ------------------------------------------------------------------------------
# FİZİKSEL YAKIT/GÜÇ MODELİ — yakıt tüketimi artık sabit oran DEĞİL, uçuş
# rejiminden (hız, tırmanış, yatış) hesaplanan itki gücüne bağlı:
#
#   P_itki(V, vz, φ) = [ D(V, φ) · V + W · max(vz, 0) ] / η_pervane
#   D(V, φ) = q·S·CD0 + k·(n·W)² / (q·S),   q = ½ρV²,  n = 1/cos(φ) (yük faktörü)
#
# İlk terim parazit sürükleme (hızla ARTAR), ikinci terim endüktif sürükleme
# (hızla AZALIR, yatışta n² ile artar), üçüncü terim tırmanış gücü (potansiyel
# enerji). Parametreler 25 m/s sınıfı sabit-kanat taktik İHA içindir (V_max=25
# zarfıyla tutarlı). En iyi süzülme hızı ~21 m/s → seyir (25) ön taraftadır:
# hızlanmak ve tırmanmak yakıtı gözle görülür şekilde daha hızlı eritir.
# KALİBRASYON: düz seyirde (V=25, vz=0, φ=0) yakıt tüketimi eski sabit oranla
# (%0.01/sn) BİREBİR aynı — mevcut menzil/ETA beklentileri korunur, diğer tüm
# rejimler bu referansa oranlanır.
SIM_MASS_KG = 45.0
SIM_WING_AREA_M2 = 2.2
SIM_CD0 = 0.035
SIM_INDUCED_K = 0.05
SIM_AIR_RHO = 1.112          # ~1000 m MSL standart atmosfer
SIM_PROP_EFFICIENCY = 0.72
SIM_CRUISE_SPEED_MPS = 25.0  # CoordinatedUAVEngine.V_max ile aynı referans
FUEL_CRUISE_PCT_PER_S = 0.01
# İnce-kanat teorisinin sonlu-kanat (AR~6-8 sabit-kanat İHA) için tipik
# derate edilmiş eğimi. CL = CL_ALPHA * alpha (CL0=0 varsayımı).
SIM_CL_ALPHA = 5.5            # 1/rad
SIM_ALPHA_MAX = math.radians(14.0)  # stall-öncesi güvenlik kırpma sınırı
# Motor arızası enjekte edildiğinde itkisiz süzülüş parametreleri (bkz.
# CoordinatedUAVEngine.glide_without_thrust).
SIM_GLIDE_SPEED_MPS = 18.0
SIM_GLIDE_ANGLE_DEG = 5.0
# Immediate Dive (bkz. CoordinatedUAVEngine.begin_dive/_apply_dive,
# SwarmEngine.begin_immediate_dive) — glide_without_thrust'in itkisiz/
# sabit-5° arizasindan farkli olarak KOMUTLANABILIR, itkili, dik bir
# alcalis. Alt sinir (20°) sigin acilarin bu komutu "Climb"in ~15°'lik
# gamma_max'indan anlamli sekilde ayirt edilemez kilmasini engeller;
# ust sinir (80°) neredeyse dikey bir dalisin ustunde hicbir fiziksel
# gerekce yok, sadece guvenlik/anlamlilik tavani.
MIN_DIVE_ANGLE_DEG = 20.0
MAX_DIVE_ANGLE_DEG = 80.0
# terminal_altitude_m verilmediginde kullanilan varsayilan inis miktari, ve
# verildiginde zorunlu asgari inis miktari — HER ikisi de ucagin O ANKI
# irtifasina GORECELIDIR, mutlak bir zemin/DEM tabanina degil (bkz.
# begin_immediate_dive'in bunu aciklayan yorumu: ana surec canli bir
# terrain sorgusu YAPAMAZ). route_xyz'in z-sutunu rotanin PLANLANAN UCUS
# irtifasidir, zemin yuksekligi DEGILDIR — bu ikisini karistirmak (ilk
# tasarim denemesinde oldugu gibi) duz bir rotada "zemine" HIC inemeyen
# ya da irtifayi YUKARI sicratan bir varsayilan taban uretir.
DIVE_DEFAULT_DESCENT_M = 300.0
DIVE_MIN_DESCENT_M = 30.0
# Leave Swarm (bkz. CoordinatedUAVEngine.begin_hold/_apply_hold,
# SwarmEngine.leave_swarm) — ayrilan ucagin GUVENLI, tanimli bir
# bekleme (holding pattern) donusune girdigi sabit yaricap/hiz. Mevcut
# LOITER komutunun varsayilan yaricapina (frontend'in HOLD_RADIUS_M'i,
# useBackendTelemetryEngine.js) yakin, ama BAGIMSIZ bir sabit — bu ikisi
# ayni "guvenli bekleme" fikrini ayri kod yollarinda uygular.
LEAVE_SWARM_HOLD_RADIUS_M = 200.0
LEAVE_SWARM_HOLD_SPEED_MPS = 15.0
# Takeoff-sonrasi varsayilan davranis (bkz. CoordinatedUAVEngine.__init__'in
# post_takeoff_behavior parametresi, TakeoffBehaviorModal.jsx) — Takeoff rotasi
# (start=pist esigi, goal=kalkis/liftoff noktasi) tamamlaninca HER komutun
# ortak "dur" davranisi (asagida update()'in current_idx>=total_points dali)
# YERINE operator uc secenekten birini onceden secer: (1) LOITER — begin_hold
# ile AYNI mekanizma (Leave Swarm'la PAYLASILAN yaricap), (2) CONTINUE — sabit
# bas/irtifada sonsuza dek duz ucus, (3) CLIMB_THEN_LOITER — asagidaki sabit
# gamma'li tirmanis, cruise irtifasina ulasinca (1)'e duser.
TAKEOFF_LOITER_HOLD_RADIUS_M = 150.0
# CLIMB_MAX_GAMMA_DEG'in (validation.py, 15°) ALTINDA KASITLI — bu otomatik
# tirmanis, operator ACIKCA daha dik bir Climb komutu ISTEMEDIGI surece
# validation.py'nin izin verdigi EN dik acidan daha muhafazakar olmalidir.
POST_TAKEOFF_CLIMB_GAMMA_DEG = 10.0
# Taxi (bkz. SwarmEngine.__init__'in ground_speed_cap_mps parametresi) —
# ucus hizindan (V_max=25) COK dusuk, gercekci bir yer tasima hizi. Donus
# yaricapini da sikilastirmak icin roll_max ARTIRILIR (TAXI_ROLL_MAX_DEG >
# normal 30°) — GERCEK bir yer araci direksiyon/burun tekeri geometrisi
# DEGIL, mevcut koordineli-donus formulunu (R = V²/(g·tan(phi))) dusuk
# hizda daha siki bir yaricap uretmesi icin KASITLI, belgeli bir yerine
# gecen (stand-in) basitlestirme — bkz. docs/WEEK4_GAP_ANALYSIS.md'nin
# "Reusable primitives" notu.
TAXI_MAX_SPEED_MPS = 8.0
TAXI_ROLL_MAX_DEG = 60.0
# Takeoff (bkz. validation.py#validate_mission_payload) — gercek ucak tipi/
# agirlik/ruzgar performans hesabi YERINE, "bu kalkis mesafesi fiziksel
# olarak anlamsiz kisa mi" sorusuna cevap veren basit, sabit bir taban.
MIN_TAKEOFF_DISTANCE_M = 150.0
# motor_rpm modeli — alarms/rules.py#MotorFailureRule'un "is_flying && rpm==0"
# koşulunu GERÇEK bir sinyalle besler: rpm itki gücüyle orantılı, arızada 0.
SIM_MOTOR_RPM_IDLE = 1800.0
SIM_MOTOR_RPM_MAX = 6500.0
# _fly_towards (takipçi pursuit) — BUG FIX: bir takipçi normal seyirde
# hedefini (lider konumu + formasyon offset'i) feedforward SAYESİNDE
# SIKI takip eder — pozisyon hatası (distance) küçük kalması NORMAL ve
# İSTENEN bir durumdur, "neredeyse vardı" anlamına GELMEZ (ilk denemede
# distance'a esikleyen bir "yaw dondurma" kapisi bu yuzden YANLIS: lider
# normal seyirde/donusteyken bile distance kucuk kaldigi icin takipcinin
# yaw'ini donuslerde de dondurup ilk bacaktaki yonde KALICI olarak
# kilitliyordu). Dogru sinyal liderin O ANKİ hareketi (base_vx/base_vy,
# SwarmEngine.update()'in feedforward'i) — lider hareket ederken (donuste
# DAHIL) yaw normal guncellenir; lider tamamen durunca (ÖZELLİKLE ANİDEN,
# bkz. CoordinatedUAVEngine.update()'in current_idx>=total_points dali)
# takipcinin kendi max_accel'iyle sinirli yavaslamasi bir-iki tik SONRA
# tamamlanir — bu gecikme hedefi birkaç santim/desimetre AŞMASINA (overshoot)
# yol acar, ve bu asimi geri almak icin hesaplanan duzeltme vektoru DOGAL
# olarak GERIYE (kat edilen yonun TAM TERSINE) bakar — kucuk olsa da
# `if abs(vx) > 0.01 or abs(vy) > 0.01` esigini gececek kadar buyuktur, yaw'i
# ~180° TERSINE cevirir, ve takipci tam o noktada durunca (tam-dur kapisinin
# esiginin altina duserek) bu ters yon KALICI olarak kilitlenir — "bazi
# ucaklar rota tamamlandiktan sonra ters yone donuyor" hatasinin GERCEK
# kaynagi (CoordinatedUAVEngine.update()'in KENDI yaw'i hep dogruydu —
# telemetriye giden swarm.uavs[i] ise HER ZAMAN bu pursuit fonksiyonundan
# gecer, N=1 tek-ucak gorevlerinde bile). Konum hala TAM olarak
# yakinsamali (vx/vy'ye dokunulmaz) — sadece yaw, lider durduktan SONRAKI bu
# son, gurultu-seviyesi duzeltmeden yeniden turetilmez.
FOLLOWER_YAW_FREEZE_LEADER_SPEED_MPS = 0.05


def propulsion_power_w(speed_mps: float, vz_mps: float, roll_rad: float = 0.0) -> float:
    """Yukarıdaki drag-polar modelinden anlık itki gücü (Watt)."""
    if speed_mps < 1.0:
        return 0.0  # yerde/duruşta pervane yük çekmiyor
    # Stall altı hızlarda endüktif terim 1/V² ile patlar — model geçerlilik
    # tabanı olarak süzülme hızını kullan.
    v = max(speed_mps, 12.0)
    q_s = 0.5 * SIM_AIR_RHO * v * v * SIM_WING_AREA_M2
    weight_n = SIM_MASS_KG * 9.81
    load_factor = 1.0 / max(0.5, math.cos(roll_rad))
    drag_n = q_s * SIM_CD0 + SIM_INDUCED_K * (load_factor * weight_n) ** 2 / q_s
    power_w = drag_n * v + weight_n * max(vz_mps, 0.0)
    return power_w / SIM_PROP_EFFICIENCY


def angle_of_attack_rad(speed_mps: float, roll_rad: float = 0.0) -> float:
    """Yarı-durağan (quasi-steady) hücum açısı α.

    Denge kaldırma katsayısı CL = (n·W)/(q·S) — propulsion_power_w'deki AYNI
    q_s/load_factor terimleriyle hesaplanır; ince-kanat teorisiyle (CL =
    CL_ALPHA·α, CL0=0) α'ya çözülür. Gerçek pitch açısı theta = gamma (uçuş
    yolu açısı) + bu α'dır (bkz. CoordinatedUAVEngine.update()).
    """
    if speed_mps < 1.0:
        return 0.0
    v = max(speed_mps, 12.0)
    q_s = 0.5 * SIM_AIR_RHO * v * v * SIM_WING_AREA_M2
    weight_n = SIM_MASS_KG * 9.81
    load_factor = 1.0 / max(0.5, math.cos(roll_rad))
    cl = (load_factor * weight_n) / q_s
    alpha = cl / SIM_CL_ALPHA
    return max(-SIM_ALPHA_MAX, min(SIM_ALPHA_MAX, alpha))


_P_CRUISE_W = propulsion_power_w(SIM_CRUISE_SPEED_MPS, 0.0)


def fuel_burn_pct_per_s(speed_mps: float, vz_mps: float, roll_rad: float = 0.0) -> float:
    """Anlık yakıt tüketimi (%/sn) — seyir gücüne oranlanmış kalibrasyon."""
    return FUEL_CRUISE_PCT_PER_S * propulsion_power_w(speed_mps, vz_mps, roll_rad) / _P_CRUISE_W


def compute_risk_score(battery_pct: float, fuel_pct: float) -> float:
    """0-100 risk skoru — battery/fuel ikisinden HANGİSİ eşiğe daha yakınsa
    (oranca) onu esas alır. Eski (silinmiş) frontend SIM'inin
    computeFuelBatteryRisk'iyle BİREBİR AYNI formül — artık istemci tarafında
    DEĞİL, burada, backend'in GERÇEK battery/fuel değerleriyle hesaplanıyor.
    """
    fuel_ratio = max(0.0, (LOW_FUEL_THRESHOLD_PCT - fuel_pct) / LOW_FUEL_THRESHOLD_PCT)
    battery_ratio = max(0.0, (LOW_BATTERY_RISK_THRESHOLD_PCT - battery_pct) / LOW_BATTERY_RISK_THRESHOLD_PCT)
    return round(min(100.0, max(fuel_ratio, battery_ratio) * 100.0), 1)


def _load_shared_route(utm_csv_path: str) -> tuple[np.ndarray, np.ndarray]:
    route_xyz = pd.read_csv(utm_csv_path, usecols=["x", "y", "z"]).to_numpy(dtype=float)
    remaining_xy_m = np.zeros(len(route_xyz), dtype=float)
    if len(route_xyz) > 1:
        leg_xy = np.diff(route_xyz[:, :2], axis=0)
        leg_lengths = np.hypot(leg_xy[:, 0], leg_xy[:, 1])
        remaining_xy_m[:-1] = np.cumsum(leg_lengths[::-1])[::-1]
    route_xyz.setflags(write=False)
    remaining_xy_m.setflags(write=False)
    return route_xyz, remaining_xy_m


class CoordinatedUAVEngine:
    # orbit_loop_start_idx: verilirse (bkz. main.py'nin orbit mission desteği,
    # _run_global_planner_in_process'in path'e eklediği dairesel kuyruk),
    # rota bittiğinde uçak DURMAK yerine bu indekse SARAR — yani CSV'nin son
    # kısmı (dairesel kuyruk) sonsuza dek tekrar tekrar dolanılır. Takipçiler
    # bu döngüyü AYRICA bilmek zorunda değil: onlar kendi .update()'lerini hiç
    # çağırmaz, SADECE bu (lider/center_uav) nesnenin x/y/yaw'ına göre
    # SwarmEngine._fly_towards ile göreli formasyon offsetini takip ederler —
    # lider sonsuza dek dönerse takipçiler de (mevcut rotate_offset/feedforward
    # mekanizmasıyla, bkz. SwarmEngine.update) doğal olarak onunla dönmeye devam eder.
    def __init__(
        self, utm_csv_path: str, orbit_loop_start_idx: int | None = None,
        shared_route: tuple[np.ndarray, np.ndarray] | None = None,
        post_takeoff_behavior: str | None = None,
        post_takeoff_cruise_altitude_m: float | None = None,
        takeoff_ends_grounded: bool = False,
        # See models.py#MissionPayload.climb_rate_limit_mps — read by
        # update()'s gamma clamp only, never modified elsewhere.
        climb_rate_limit_mps: float | None = None,
    ):
        self.climb_rate_limit_mps = climb_rate_limit_mps
        self.route_xyz, self.remaining_xy_m = shared_route or _load_shared_route(utm_csv_path)
        self.total_points = len(self.route_xyz)
        self.orbit_loop_start_idx = orbit_loop_start_idx
        # Rota takip döngüsü her telemetri karesinde çalışır; pandas satır
        # erişimini bu sıcak yoldan çıkarıp metrik koordinatları tek seferde
        # diziye alıyoruz (bkz. _route_lookahead_target).
        # Terminal formasyon/hız kararında her tick'te tüm rotayı yeniden
        # toplamamak için, her index'ten sona kalan yatay mesafeyi bir kez
        # suffix dizisi olarak hesapla (bkz. _route_lookahead_target,
        # update()'in terminal stop-distance zarfı).
        self.route_remaining_m = float(self.remaining_xy_m[0]) if self.total_points else 0.0
        # Rotanın bakış (lookahead) mesafesi boyunca biriken mutlak yön
        # değişimi / kat edilen mesafe (rad/m) — SADECE rota geometrisine
        # bakar, aracın o anki başına BAĞLI DEĞİLDİR. update()'in koordineli
        # dönüş hız sınırı bunu kullanır (bkz. _route_lookahead_target).
        self.path_curvature_ahead = 0.0

        self.x, self.y, self.z = self.route_xyz[0]

        self.roll, self.pitch, self.yaw = 0.0, 0.0, 0.0
        self.yaw_rate = 0.0

        self.current_idx = 0
        self.status = "READY"
        self.battery = 100.0
        # Battery'den (elektronik güç) TAMAMEN BAĞIMSIZ, ayrı bir kaynak —
        # menzil (range) tahmini buna dayanır. Eskiden (silinmiş SIM'de) sadece
        # istemci tarafında sahte olarak vardı; artık backend'in KENDİ gerçek
        # simülasyonunun bir parçası.
        self.fuel = 100.0

        self.V_max = 25.0
        self.speed = 0.0  # Smooth dynamic speed
        self.gamma_max = math.radians(15)
        self.roll_max = math.radians(30)
        self.g = 9.81
        self.look_ahead_distance = 12.0
        # Türetilmiş anlık dikey hız — /debug/missions/{id}/physics ve enerji
        # modeli (bkz. apply_energy_model) için, update()'in HER tick'inde
        # gerçek değerle güncellenir.
        self.vz_mps = 0.0
        # pitch = flight_path_angle (gamma, hıza göre iz açısı) + angle_of_attack
        # (alpha, kaldırma dengesinin gerektirdiği hücum açısı) — bkz.
        # angle_of_attack_rad() ve update()'in bunları topladığı yer. İkisi ayrı
        # ayrı da saklanır (debug/telemetri için); self.pitch = toplamlarıdır.
        self.flight_path_angle = 0.0
        self.angle_of_attack = 0.0

        # --- Sensör/arıza simülasyon durumu (bkz. SwarmEngine.inject_fault) ---
        # fault_motor: itki kaybı — rota/slot takibi bırakılır, uçak
        # glide_without_thrust ile süzülerek alçalır, motor_rpm=0 olur
        # (MotorFailureRule'u gerçek sinyalle tetikler).
        # --- Immediate Dive durumu (bkz. begin_dive/_apply_dive) ---
        # fault_motor'dan (yukarida) BILEREK ayri: dive KOMUTLANIR (operator
        # istegiyle baslar/biter), fault_motor ise bir ARIZA enjeksiyonudur —
        # ikisi ayni tick'te teorik olarak cakisabilir, SwarmEngine.update()'in
        # takipci dongusu dive_active'i fault_motor'dan ONCE kontrol eder.
        self.dive_active = False
        self.dive_angle_rad = 0.0
        self.dive_terminal_z = 0.0

        # --- Leave Swarm bekleme (hold) durumu (bkz. begin_hold/_apply_hold) ---
        # dive_active gibi KOMUTLANIR (SwarmEngine.leave_swarm baslatir);
        # active_uav_indices'in DISINDA kalan ama donmus DEGIL, sabit
        # yaricapli bir daire ucan bir ucagi temsil eder.
        self.hold_active = False
        self.hold_center_x = 0.0
        self.hold_center_y = 0.0
        self.hold_radius_m = 0.0
        self.hold_angle_rad = 0.0

        # --- Takeoff-sonrasi davranis (bkz. TAKEOFF_LOITER_HOLD_RADIUS_M'in
        # dosya basi yorumu) — SADECE Takeoff icin doldurulur (mission_tasks.py),
        # update()'in rota-tamamlanma dalinda okunur. _post_takeoff_climbing,
        # hold_active'ten AYRI bir bayraktir: CLIMB_THEN_LOITER once bunu
        # kullanir (_apply_post_takeoff_climb), cruise irtifasina ulasinca
        # begin_hold() cagirip bayragi kapatir — o andan itibaren hold_active
        # devralir (LOITER secenegiyle AYNI son durum).
        self.post_takeoff_behavior = post_takeoff_behavior
        self.post_takeoff_cruise_altitude_m = post_takeoff_cruise_altitude_m
        self._post_takeoff_climbing = False
        # takeoff_emergency_landing (models.py) — True ise bu Takeoff rotasi
        # bir SEYIR irtifasinda degil YERDE biter (goal = acil inisle
        # donulen nokta). Rota tamamlaninca (update()'in varsayilan donma
        # dali zaten dogru davranir — ucak orada durur) simulation.py#
        # _settle_flight_states'in ucagi AIRBORNE degil GROUNDED'a
        # gecirmesi icin okunur.
        self.takeoff_ends_grounded = takeoff_ends_grounded

        self.fault_motor = False
        # fault_gps: telemetriye SON SAĞLIKLI konum gönderilmeye devam eder
        # (gerçek GCS'in GPS kaybında gördüğü "donmuş fix" davranışı), uçuş
        # fiziği etkilenmez; GpsLostRule alarmı tetiklenir.
        self.fault_gps = False
        self.last_gps_fix: tuple[float, float] | None = None  # (lon, lat)
        # Türetilmiş anlık sinyaller — her tick enerji modeliyle güncellenir.
        self.motor_rpm = 0.0
        self.fuel_rate_pct_s = 0.0
        # En yakın diğer İHA'ya 3B mesafe — SwarmEngine._update_separation
        # doldurur; tek uçak/veri yoksa None kalır (alarm kuralı atlar).
        self.separation_min_m: float | None = None

        # Bu uçağın en son BAŞARIYLA güncellendiği an (time.monotonic()) —
        # alarms/rules.py#ConnectionLostRule'un CONNECTION_LOST alarmı için
        # "son telemetriden bu yana geçen süre"yi hesaplamakta kullanılır
        # (bkz. SwarmEngine.update()/_fly_towards()'daki güncelleme).
        self.last_ok_update_ts = time.monotonic()

    def apply_energy_model(self, dt: float):
        """Yakıt/batarya/motor-rpm güncellemesinin TEK noktası (lider VE
        takipçi her tick burayı çağırır). Yakıt anlık itki gücüyle, batarya
        sabit aviyonik yüküyle erir; motor_rpm güç oranından türetilir."""
        power_w = propulsion_power_w(self.speed, self.vz_mps, self.roll)
        self.fuel_rate_pct_s = FUEL_CRUISE_PCT_PER_S * power_w / _P_CRUISE_W
        self.fuel = max(0.0, self.fuel - self.fuel_rate_pct_s * dt)
        self.battery = max(0.0, self.battery - BATTERY_DRAIN_PER_SECOND * dt)
        if self.fault_motor or self.status != "FLYING":
            self.motor_rpm = 0.0
        else:
            self.motor_rpm = SIM_MOTOR_RPM_IDLE + (SIM_MOTOR_RPM_MAX - SIM_MOTOR_RPM_IDLE) * min(
                1.0, power_w / (1.8 * _P_CRUISE_W)
            )

    def glide_without_thrust(self, dt: float):
        """İtkisiz süzülüş — motor arızası enjekte edildiğinde rota/slot
        takibi bırakılır: hız en iyi süzülme hızına yaklaşır, sabit süzülme
        açısıyla alçalır, baş yönü korunur. Yakıt akışı durur (motor yok),
        aviyonik (batarya) yükü sürer; motor_rpm=0 MotorFailureRule'u besler."""
        self.last_ok_update_ts = time.monotonic()
        dv = SIM_GLIDE_SPEED_MPS - self.speed
        step = 1.5 * dt
        self.speed += math.copysign(min(abs(dv), step), dv) if abs(dv) > 1e-9 else 0.0
        gamma = -math.radians(SIM_GLIDE_ANGLE_DEG)
        v_xy = self.speed * math.cos(gamma)
        vz = self.speed * math.sin(gamma)
        self.x += v_xy * math.cos(self.yaw) * dt
        self.y += v_xy * math.sin(self.yaw) * dt
        self.z += vz * dt
        self.vz_mps = vz
        self.flight_path_angle = gamma
        self.angle_of_attack = angle_of_attack_rad(self.speed, 0.0)
        self.pitch = gamma + self.angle_of_attack
        self.roll = 0.0
        self.yaw_rate = 0.0
        self.motor_rpm = 0.0
        self.fuel_rate_pct_s = 0.0
        self.battery = max(0.0, self.battery - BATTERY_DRAIN_PER_SECOND * dt)

    def begin_dive(self, angle_deg: float, terminal_z: float) -> None:
        """Bir Immediate Dive komutunu bu ucaga uygular (bkz.
        SwarmEngine.begin_immediate_dive). Sonraki _apply_dive
        cagrisindan itibaren normal rota/formasyon takibini —
        gamma_max dahil — BILEREK bypass eden sabit acili bir alcalis
        baslar; terminal_z'ye ulasilinca dive_active kendiliginden
        False'a doner (bkz. _apply_dive)."""
        self.dive_active = True
        self.dive_angle_rad = math.radians(abs(angle_deg))
        self.dive_terminal_z = float(terminal_z)

    def _apply_dive(self, dt: float) -> None:
        """Immediate Dive kinematigi — glide_without_thrust ile AYNI sekil
        (sabit acili alcalis, motor/enerji modeli calismaya devam eder —
        bu bir ariza degil, itkili bir manevra), farklari: (1) aci
        komutlanabilir (SIM_GLIDE_ANGLE_DEG'e sabit degil), (2) hiz
        V_max'a normal ivmelenme profiliyle yaklasir (SIM_GLIDE_SPEED_MPS
        yerine), (3) sonsuza dek surmez — dive_terminal_z'ye ulasinca
        biter ve ucak normal SwarmEngine.update() akisina (formasyon
        takibi) geri doner."""
        self.last_ok_update_ts = time.monotonic()
        gamma = -self.dive_angle_rad
        max_accel = 4.0
        dv = self.V_max - self.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            self.speed += math.copysign(accel_step, dv)
        else:
            self.speed = self.V_max
        v_xy = self.speed * math.cos(gamma)
        vz = self.speed * math.sin(gamma)
        self.x += v_xy * math.cos(self.yaw) * dt
        self.y += v_xy * math.sin(self.yaw) * dt
        self.z += vz * dt
        self.vz_mps = vz
        self.flight_path_angle = gamma
        self.angle_of_attack = angle_of_attack_rad(self.speed, 0.0)
        self.pitch = gamma + self.angle_of_attack
        self.roll = 0.0
        self.yaw_rate = 0.0
        self.apply_energy_model(dt)
        if self.z <= self.dive_terminal_z:
            self.z = self.dive_terminal_z
            self.vz_mps = 0.0
            self.dive_active = False

    def begin_hold(self, radius_m: float) -> None:
        """Leave Swarm sonrasi bu ucagi KENDI o anki konumu/basi merkezli,
        ona TEGET (ani "isinlanma" olmadan) sabit yaricapli bir bekleme
        (holding pattern) dairesine sokar — bkz. SwarmEngine.leave_swarm.
        Merkez, mevcut yawin SOLUNA (90°) radius_m kadar ofsetlenir; ucak
        merkeze gore mevcut konumundaki acidan baslayarak donmeye baslar."""
        self.hold_center_x = self.x + radius_m * math.cos(self.yaw + math.pi / 2)
        self.hold_center_y = self.y + radius_m * math.sin(self.yaw + math.pi / 2)
        self.hold_radius_m = radius_m
        self.hold_angle_rad = math.atan2(self.y - self.hold_center_y, self.x - self.hold_center_x)
        self.hold_active = True

    def _apply_hold(self, dt: float) -> None:
        """Leave Swarm bekleme kinematigi — sabit irtifa/yaricapli bir
        donus. glide_without_thrust/_apply_dive ile AYNI ruhta: bu bir
        ariza DEGIL, kasitli bir manevra, enerji modeli normal ucus gibi
        calismaya devam eder. dive_active'ten farkli olarak KENDILIGINDEN
        bitmez — daha ileri bir komut (ornegin gelecekteki Join Swarm)
        gelene kadar surer."""
        self.last_ok_update_ts = time.monotonic()
        max_accel = 4.0
        dv = LEAVE_SWARM_HOLD_SPEED_MPS - self.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            self.speed += math.copysign(accel_step, dv)
        else:
            self.speed = LEAVE_SWARM_HOLD_SPEED_MPS
        omega = self.speed / max(self.hold_radius_m, 1.0)
        self.hold_angle_rad += omega * dt
        self.x = self.hold_center_x + self.hold_radius_m * math.cos(self.hold_angle_rad)
        self.y = self.hold_center_y + self.hold_radius_m * math.sin(self.hold_angle_rad)
        self.yaw = self.hold_angle_rad + math.pi / 2
        self.yaw = math.atan2(math.sin(self.yaw), math.cos(self.yaw))
        self.yaw_rate = omega
        self.vz_mps = 0.0
        self.flight_path_angle = 0.0
        self.angle_of_attack = angle_of_attack_rad(self.speed, 0.0)
        self.pitch = self.angle_of_attack
        self.roll = 0.0
        self.apply_energy_model(dt)

    def _apply_continue_straight(self, dt: float) -> None:
        """Takeoff-sonrasi "Continue" secenegi — rotanin bittigi andaki bas/
        irtifada, sabit-irtifali duz ucusla YENI bir komut gelene kadar
        ilerler. _apply_hold ile AYNI ruhta (ariza degil, kasitli bir
        rota-sonrasi durum) ama donmez — mevcut yaw korunur."""
        self.last_ok_update_ts = time.monotonic()
        max_accel = 4.0
        dv = self.V_max - self.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            self.speed += math.copysign(accel_step, dv)
        else:
            self.speed = self.V_max
        self.x += self.speed * math.cos(self.yaw) * dt
        self.y += self.speed * math.sin(self.yaw) * dt
        self.vz_mps = 0.0
        self.yaw_rate = 0.0
        self.flight_path_angle = 0.0
        self.angle_of_attack = angle_of_attack_rad(self.speed, 0.0)
        self.pitch = self.angle_of_attack
        self.roll = 0.0
        self.apply_energy_model(dt)

    def _apply_post_takeoff_climb(self, dt: float) -> None:
        """Takeoff-sonrasi "Climb then loiter" secenegi — begin_dive/
        _apply_dive ile AYNI YAPIDA (sabit acili, komutlanabilir bir
        manevra) ama TIRMANAN yonde: post_takeoff_cruise_altitude_m'e
        ulasinca KENDILIGINDEN biter ve begin_hold() ile
        TAKEOFF_LOITER_HOLD_RADIUS_M yaricapli bir beklemeye gecer (LOITER
        secenegiyle AYNI son durum — update()'in bundan sonraki her tick'i
        hold_active uzerinden _apply_hold'a yonlendirir)."""
        self.last_ok_update_ts = time.monotonic()
        gamma = math.radians(POST_TAKEOFF_CLIMB_GAMMA_DEG)
        max_accel = 4.0
        dv = self.V_max - self.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            self.speed += math.copysign(accel_step, dv)
        else:
            self.speed = self.V_max
        v_xy = self.speed * math.cos(gamma)
        vz = self.speed * math.sin(gamma)
        self.x += v_xy * math.cos(self.yaw) * dt
        self.y += v_xy * math.sin(self.yaw) * dt
        self.z += vz * dt
        self.vz_mps = vz
        self.flight_path_angle = gamma
        self.angle_of_attack = angle_of_attack_rad(self.speed, 0.0)
        self.pitch = gamma + self.angle_of_attack
        self.roll = 0.0
        self.yaw_rate = 0.0
        self.apply_energy_model(dt)
        if self.z >= self.post_takeoff_cruise_altitude_m:
            self.z = self.post_takeoff_cruise_altitude_m
            self.vz_mps = 0.0
            self._post_takeoff_climbing = False
            self.begin_hold(TAKEOFF_LOITER_HOLD_RADIUS_M)

    def predicted_dive_trajectory(self, angle_deg: float, terminal_z: float, geo_transformer,
                                   step_seconds: float = 1.0, max_steps: int = 600) -> list[dict]:
        """predicted_followed_route_rows ile AYNI save/restore deseni —
        bu ucagin GERCEK begin_dive/_apply_dive kinematigini, canli
        durumu BOZMADAN ileri sararak yetkili (backend-hesapli) bir
        onizleme uretir. DivePredictionLayer.jsx'in istemci tarafi canli
        tahmininden FARKLI olarak, GERCEKTEN uygulanacak fizigin ta
        kendisidir — bkz. docs/MISSION_COMMAND_CONTRACT.md #7."""
        saved = {
            name: getattr(self, name)
            for name in (
                "x", "y", "z", "speed", "yaw", "vz_mps", "flight_path_angle",
                "angle_of_attack", "pitch", "roll", "yaw_rate", "dive_active",
                "dive_angle_rad", "dive_terminal_z", "fuel", "fuel_rate_pct_s",
                "battery", "motor_rpm", "last_ok_update_ts",
            )
        }

        def as_row():
            lon, lat = geo_transformer.transform(float(self.x), float(self.y))
            return {"latitude": float(lat), "longitude": float(lon), "altitude_msl": float(self.z)}

        rows = []
        try:
            self.begin_dive(angle_deg, terminal_z)
            rows.append(as_row())
            for _ in range(max_steps):
                self._apply_dive(step_seconds)
                rows.append(as_row())
                if not self.dive_active:
                    break
            return rows
        finally:
            for name, value in saved.items():
                setattr(self, name, value)

    def _route_lookahead_target(self):
        """En yakin planli kesitten ileride, rota uzerinde bir hedef dondur.

        Sadece sonraki waypoint'e bakmak, uzun duz bir bacagi iki nokta olarak
        alan rota paketlerinde ucagin hedefe paralel ucmasina yol aciyordu.
        Bu rehber rota kesitine projekte edilir; donus yaricapi nedeniyle
        tasan liderin hedefi rota uzerinde kaldigi icin tekrar koridora girer.

        DUZELTME (kok neden bulundu): eskiden burada bir ONCEKI tick'in ZATEN
        hiz-kirpili self.yaw_rate'i turn-speed limitine girdi olarak
        kullaniliyordu — max_yaw_rate her tick CARI hiza gore (g*tan(phi)/hiz)
        hesaplandigindan, "o hizdan uretilen yaw_rate"i tekrar v_safe'e sokmak
        matematiksel olarak neredeyse AYNI hizi geri veriyordu (kendi kendini
        dogrulayan bir dongu) — rota ne kadar keskin donerse donsun gercek bir
        yavaslama hic uretilmiyordu. path_curvature_ahead SADECE rota
        geometrisine bakar, aracin kendi (zaten kirpilmis) donusunden degil —
        artik keskin bir viraj gercekten ONCEDEN yavaslamayi tetikliyor.
        """
        if self.total_points < 2:
            self.path_curvature_ahead = 0.0
            return tuple(self.route_xyz[0])

        # Biraz geriye bakmak keskin donuslerde waypoint atlamayi, sadece
        # ileri bakmak ise paralel/yakin bacakli rotada geri sarilmayi onler.
        first = max(0, self.current_idx - 2)
        last = min(self.total_points - 2, self.current_idx + 160)
        best = None
        for i in range(first, last + 1):
            ax, ay, _ = self.route_xyz[i]
            bx, by, _ = self.route_xyz[i + 1]
            sx, sy = bx - ax, by - ay
            seg_sq = sx * sx + sy * sy
            if seg_sq < 1e-9:
                t, px, py = 0.0, ax, ay
            else:
                t = max(0.0, min(1.0, ((self.x - ax) * sx + (self.y - ay) * sy) / seg_sq))
                px, py = ax + t * sx, ay + t * sy
            d_sq = (self.x - px) ** 2 + (self.y - py) ** 2
            if best is None or d_sq < best[0]:
                best = (d_sq, i, t)

        _, segment_idx, segment_t = best
        self.current_idx = max(self.current_idx, segment_idx)
        ax, ay, _ = self.route_xyz[segment_idx]
        bx, by, _ = self.route_xyz[segment_idx + 1]
        segment_length = math.hypot(bx - ax, by - ay)
        self.route_remaining_m = max(
            0.0,
            (1.0 - segment_t) * segment_length + float(self.remaining_xy_m[segment_idx + 1]),
        )

        # Hizla orantili bakis mesafesi, hem yumusak donus hem de yanal hata
        # kapatmasi verir. Ust sinir, uzaktaki hedefe bakip yine paralel bir
        # iz yakalamayi engeller.
        remaining = max(self.look_ahead_distance, min(70.0, 12.0 + self.speed * 1.5))
        i, t = segment_idx, segment_t
        prev_heading = None
        turn_accum_rad = 0.0
        dist_walked_m = 0.0
        while i < self.total_points - 1:
            ax, ay, az = self.route_xyz[i]
            bx, by, bz = self.route_xyz[i + 1]
            seg_len = math.hypot(bx - ax, by - ay)
            if seg_len < 1e-9:
                i, t = i + 1, 0.0
                continue
            heading = math.atan2(by - ay, bx - ax)
            if prev_heading is not None:
                turn_accum_rad += abs(math.atan2(math.sin(heading - prev_heading), math.cos(heading - prev_heading)))
            prev_heading = heading
            available = (1.0 - t) * seg_len
            if remaining <= available:
                q = t + remaining / seg_len
                dist_walked_m += remaining
                self.path_curvature_ahead = (turn_accum_rad / dist_walked_m) if dist_walked_m > 1e-6 else 0.0
                return ax + (bx - ax) * q, ay + (by - ay) * q, az + (bz - az) * q
            dist_walked_m += available
            remaining -= available
            i, t = i + 1, 0.0

        self.path_curvature_ahead = (turn_accum_rad / dist_walked_m) if dist_walked_m > 1e-6 else 0.0
        ex, ey, ez = self.route_xyz[-1]
        if math.sqrt((self.x - ex) ** 2 + (self.y - ey) ** 2 + (self.z - ez) ** 2) < self.look_ahead_distance:
            self.current_idx = self.total_points
        return ex, ey, ez

    def update(self, dt: float):
        self.last_ok_update_ts = time.monotonic()
        if self.status != "FLYING":
            self.speed = 0.0
            self.vz_mps = 0.0
            self.motor_rpm = 0.0
            return
        if self.fault_motor:
            self.glide_without_thrust(dt)
            return
        # Takeoff-sonrasi calisan durum makineleri (bkz. TAKEOFF_LOITER_HOLD_
        # RADIUS_M'in dosya basi yorumu) — rota bir kez tamamlanip bunlardan
        # biri devreye girdikten SONRAKI HER tick burada yakalanir (asagidaki
        # current_idx>=total_points dali SADECE GECIS anini, yani bunlarin
        # BASLATILMASINI, yonetir). hold_active BURADA da True olabilir
        # cunku CoordinatedUAVEngine.update() SADECE center_uav (lider) icin
        # cagrilir (bkz. sinif basi yorumu) — Leave Swarm'in kendi hold_active
        # kullanimi (SwarmEngine.update()'in takipci donguleri, self.uavs[i])
        # BU metodu HIC cagirmaz, bu yuzden cakisma YOK.
        if self.hold_active:
            self._apply_hold(dt)
            return
        if self._post_takeoff_climbing:
            self._apply_post_takeoff_climb(dt)
            return
        if self.current_idx >= self.total_points:
            if self.orbit_loop_start_idx is not None:
                # Çember (orbit) modu — rota bitince BAŞA (dairesel kuyruğun
                # başlangıcına) SAR, durma. Yeni bir komut (backend'de bu
                # mission'ın WS bağlantısı kapatılıp yerine yenisi açılana
                # kadar) gelmez, frontend zaten "yeni hedef" verildiğinde bu
                # mission'ı terk edip yeni bir POST /plan başlatıyor (bkz.
                # useHybridEngine.js#dispatchToBackend'in redirect mantığı).
                self.current_idx = self.orbit_loop_start_idx
            elif self.post_takeoff_behavior == "LOITER":
                self.begin_hold(TAKEOFF_LOITER_HOLD_RADIUS_M)
                self._apply_hold(dt)
                return
            elif self.post_takeoff_behavior == "CONTINUE":
                self._apply_continue_straight(dt)
                return
            elif self.post_takeoff_behavior == "CLIMB_THEN_LOITER":
                self._post_takeoff_climbing = True
                self._apply_post_takeoff_climb(dt)
                return
            else:
                self.speed = 0.0
                return

        target_x, target_y, target_z = self._route_lookahead_target()

        dx = target_x - self.x
        dy = target_y - self.y
        dz = target_z - self.z
        distance = math.sqrt(dx**2 + dy**2 + dz**2)

        # 1. Coordinated Turn Speed Limit — ROTANIN ONUMUZDEKI geometrik
        # egriligine (path_curvature_ahead, bkz. _route_lookahead_target'in
        # DUZELTME yorumu) gore hesaplanir. R = V^2/(g*tan(phi))
        # => V = sqrt(g*tan(phi)*R) = sqrt(g*tan(phi) / kappa).
        kappa = self.path_curvature_ahead
        if kappa > 1e-6:
            v_safe = math.sqrt((self.g * math.tan(self.roll_max)) / kappa)
            V_target = min(self.V_max, max(5.0, v_safe))
        else:
            V_target = self.V_max

        # 2. Smooth Acceleration/Deceleration (max_accel = 4.0 m/s^2)
        max_accel = 4.0
        if self.orbit_loop_start_idx is None:
            # Stop-distance envelope for ordinary missions — olmadan lider
            # rota sonuna seyir hizinda ulasir; bank-limitli yolu 12m yakalama
            # kuresini iskalarsa hedef etrafinda sonsuza dek doner.
            terminal_speed = math.sqrt(max(0.0, 2.0 * max_accel * self.route_remaining_m))
            V_target = min(V_target, terminal_speed)
        dv = V_target - self.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            self.speed += math.copysign(accel_step, dv)
        else:
            self.speed = V_target

        horizontal_distance = math.hypot(dx, dy)

        # Ucak, waypoint'e aninda "bakip" o yone ziplayamaz — istek basiyla
        # mevcut bas arasindaki fark, yatis limitinden turetilen azami yaw
        # hizi ile kapatilir. Bu ozellikle havada yeniden hedeflemede ilk
        # telemetri karesindeki gercekci olmayan yon kirilmasini engeller.
        # SADECE horizontal_distance anlamli bir yon tasidiginda gecerli —
        # _fly_towards'in (takipciler icin) ZATEN sahip oldugu "vx/vy ~0 ise
        # yaw'a DOKUNMA" deseninin lider esdegeri (bkz. o metodun `if abs(vx)
        # > 0.01 or abs(vy) > 0.01` kapisi). BUG FIX: rota sonuna dogru
        # DECELERE ederken (terminal_speed, asagida) hem dx/dy HEM de bu
        # mesafe es zamanli sifira yakinsar — _route_lookahead_target rota
        # bitince hedefi route_xyz[-1]'e SABITLER, aracin kendisi de TAM O
        # noktaya varinca iki neredeyse-sifir kayan-nokta bileseninin
        # atan2'si TANIMSIZ/gurultulu bir yon uretir; update() rota bitince
        # (current_idx >= total_points) yaw'i BIR DAHA HIC guncellemedigi
        # icin o gurultu KALICI olarak kilitlenirdi — "bazi ucaklar rotayi
        # tamamladiktan sonra yanlis/rastgele yone donuyor, digerleri dogru"
        # tutarsizligi (iki ucak arasindaki farkli kayan-nokta gurultusu).
        # Esik (1cm), gercek hedef mesafelerinden (en kucuk look_ahead_
        # distance=12m) COK asagida, sadece bu tam-durma anini yakalar —
        # o anda yaw'a DOKUNMAMAK zaten "son hareket vektorunu koru" demek.
        if horizontal_distance > 0.01:
            desired_yaw = math.atan2(dy, dx)
            yaw_error = math.atan2(math.sin(desired_yaw - self.yaw), math.cos(desired_yaw - self.yaw))
            turn_speed = max(self.speed, 5.0)
            max_yaw_rate = (self.g * math.tan(self.roll_max)) / turn_speed
            self.yaw_rate = max(-max_yaw_rate, min(max_yaw_rate, yaw_error / dt))
            self.yaw += self.yaw_rate * dt
            self.yaw = math.atan2(math.sin(self.yaw), math.cos(self.yaw))
        else:
            self.yaw_rate = 0.0

        actual_gamma = math.atan2(dz, horizontal_distance) if self.speed > 0 else 0.0
        if abs(actual_gamma) > self.gamma_max:
            actual_gamma = math.copysign(self.gamma_max, actual_gamma)
        # climb_rate_limit_mps (independent of gamma_max/climb_speed_mps —
        # see models.py#MissionPayload.climb_rate_limit_mps): only TIGHTENS
        # the angle further when the resulting vertical rate would otherwise
        # exceed it, never loosens the gamma_max clamp above. min(1.0, ...)
        # keeps asin's domain valid — a limit at or above what the current
        # speed could ever produce at 90 degrees imposes no extra restriction.
        if self.climb_rate_limit_mps is not None and self.speed > 0:
            rate_gamma_max = math.asin(min(1.0, self.climb_rate_limit_mps / self.speed))
            if abs(actual_gamma) > rate_gamma_max:
                actual_gamma = math.copysign(rate_gamma_max, actual_gamma)
        v_xy_mag = self.speed * math.cos(actual_gamma)
        vx = v_xy_mag * math.cos(self.yaw)
        vy = v_xy_mag * math.sin(self.yaw)
        vz = self.speed * math.sin(actual_gamma)

        self.x += vx * dt
        self.y += vy * dt
        self.z += vz * dt
        self.vz_mps = vz

        if math.fabs(vx) > 0.01 or math.fabs(vy) > 0.01:
            calculated_roll = math.atan2(self.yaw_rate * self.speed, self.g)
            self.roll = max(-self.roll_max, min(self.roll_max, calculated_roll))
        # pitch (dikilme açısı) uçuş yolu açısıyla (gamma, yukarıda) AYNI ŞEY
        # DEĞİLDİR: gerçek gövde açısı, hıza göre iz açısına ek olarak o anki
        # yatış/hızın gerektirdiği kaldırma dengesi için hücum açısını (alpha)
        # da içerir — bkz. angle_of_attack_rad(). theta = gamma + alpha.
        self.flight_path_angle = actual_gamma
        self.angle_of_attack = angle_of_attack_rad(self.speed, self.roll)
        self.pitch = actual_gamma + self.angle_of_attack
        # Enerji, GÜNCEL hız/tırmanış/yatıştan sonra hesaplanır — dönüşte
        # (n² endüktif terim) ve tırmanışta yakıt gerçekten daha hızlı erir.
        self.apply_energy_model(dt)

    def predicted_followed_route_rows(self, geo_transformer, step_seconds: float = 0.5,
                                       sample_spacing_m: float = 10.0):
        """Bu tam takipci kanunuyla rotayi ONCEDEN taniyarak tahmini "takip
        izini" uretir — canli bir UAV'i BOZMADAN (bkz. asagidaki save/restore).
        A*'nin duz-cizgi/yay smoothed ciktisindan FARKLI olarak, gercek
        ivme/donus-yaricapi kisitlarina gore ucagin GERCEKTE nasil ucacagini
        gosterir (bkz. routes.py#api_followed_path_bytes)."""
        if self.total_points == 0:
            return []

        saved = {
            name: getattr(self, name)
            for name in (
                "x", "y", "z", "roll", "pitch", "yaw", "yaw_rate", "current_idx",
                "status", "battery", "fuel", "speed", "orbit_loop_start_idx", "last_ok_update_ts",
            )
        }

        def as_row():
            lon, lat = geo_transformer.transform(float(self.x), float(self.y))
            return {"latitude": float(lat), "longitude": float(lon), "altitude_msl": float(self.z)}

        rows = []
        try:
            # Onizleme rotanin FIZIKSEL SONUNA kadar ilerlesin diye orbit
            # kuyrugu gecici olarak kapatilir — aksi halde sonsuz doner.
            self.orbit_loop_start_idx = None
            self.status = "FLYING"
            rows.append(as_row())
            last_sample_x, last_sample_y, last_sample_z = self.x, self.y, self.z
            route_xy = self.route_xyz[:, :2]
            horizontal_length = (
                float(np.sum(np.hypot(np.diff(route_xy[:, 0]), np.diff(route_xy[:, 1]))))
                if self.total_points > 1 else 0.0
            )
            max_steps = max(3_000, int(horizontal_length / max(self.V_max * step_seconds, 0.1) * 3.0) + 3_000)
            for _ in range(max_steps):
                self.update(step_seconds)
                if math.dist((self.x, self.y, self.z), (last_sample_x, last_sample_y, last_sample_z)) >= sample_spacing_m:
                    rows.append(as_row())
                    last_sample_x, last_sample_y, last_sample_z = self.x, self.y, self.z
                if self.current_idx >= self.total_points:
                    break
            else:
                return []

            final_row = as_row()
            if not rows or math.dist(
                (float(rows[-1]["longitude"]), float(rows[-1]["latitude"]), float(rows[-1]["altitude_msl"])),
                (float(final_row["longitude"]), float(final_row["latitude"]), float(final_row["altitude_msl"])),
            ) > 1e-7:
                rows.append(final_row)
            return rows
        finally:
            for name, value in saved.items():
                setattr(self, name, value)


class SwarmEngine:
    def __init__(
        self, utm_csv_path: str, N: int, formation_name: str, d: float, crs,
        orbit_loop_start_idx: int | None = None, restricted_geometry=None,
        initial_heading_deg: float | None = None, initial_speed_mps: float | None = None,
        center_formation_on_route: bool = False,
        takeoff_line_switch_m: float | None = None,
        terminal_line_switch_m: float | None = None,
        max_altitude_m: float | None = None,
        ground_speed_cap_mps: float | None = None,
        post_takeoff_behavior: str | None = None,
        post_takeoff_cruise_altitude_m: float | None = None,
        takeoff_ends_grounded: bool = False,
        formation_transition_altitude_m: float | None = None,
        taxi_locked_to_line_formation: bool = False,
        climb_speed_mps: float | None = None,
        # See models.py#MissionPayload.climb_rate_limit_mps — passed ONLY to
        # center_uav below, not to the follower uavs: only the leader ever
        # calls .update() (see this class's own header comment), so setting
        # it on a follower would be dead/unused.
        climb_rate_limit_mps: float | None = None,
        # Logging context only (see _evaluate_alarms's alarm-transition
        # logging below) — never read by any planning/physics decision.
        # mission_tasks.py already has mission_id in scope at construction
        # time; threading it through here means an alarm log line can say
        # WHICH mission raised/cleared it instead of just an aircraft slot
        # index with no way to correlate it back to an operator-visible mission.
        mission_id: str | None = None,
    ):
        self.mission_id = mission_id
        self.N = N
        self.d = d
        # V/echelon gibi "lideri referans alan" standart formasyonlar, aksi
        # halde tum grubun geometrik merkezini rota ekseninin bir tarafina
        # tasir — canli split/redirect'te cizilen rota grubun ORTASINDAN
        # gecmeli (bkz. set_formation).
        self.center_formation_on_route = center_formation_on_route
        self.cruise_formation_name = formation_name
        self.terminal_formation_name = "LINE"
        self.terminal_formation_engaged = False
        self.takeoff_line_active = N > 1 and formation_name != "LINE"
        # Kullanıcının bu mission için çizdiği yasak bölge(ler) — terrain'in
        # dst_crs'ine (yani self.uavs[i].x/y ile AYNI UTM izdüşümüne) zaten
        # reprojekte edilmiş bir shapely geometrisi (bkz.
        # _run_global_planner_in_process'in meta["restricted_geometry"]'si).
        # None ise (bölge çizilmemiş) GEOFENCE_BREACH hiçbir zaman tetiklenmez.
        self.restricted_geometry = restricted_geometry
        # Her uçak için AYRI bir AlarmManager — alarm durumu (aktif/pasif,
        # id, timestamp) uçaklar arasında KARIŞMAZ (bkz. alarms/manager.py).
        # max_altitude_m verilirse (payload.mission_ceiling_msl, bkz. api_plan)
        # DEFAULT_RULES'daki AltitudeLimitRule bu mission'a özel eşikle
        # DEĞİŞTİRİLİR — diğer tüm kurallar (battery/gps/separation/...)
        # varsayılan haliyle korunur, sadece bu bir kural override edilir.
        if max_altitude_m is not None:
            mission_rules = [
                AltitudeLimitRule(max_altitude_m=max_altitude_m) if isinstance(rule, AltitudeLimitRule) else rule
                for rule in DEFAULT_RULES
            ]
            self.alarm_managers = [AlarmManager(rules=mission_rules) for _ in range(N)]
        else:
            mission_rules = DEFAULT_RULES
            self.alarm_managers = [AlarmManager() for _ in range(N)]
        # Join Swarm'ın absorb_aircraft'ı sonradan eklenen ucaklar icin AYNI
        # kural setini (ozel mission_ceiling_msl DAHIL) yeniden kurabilsin
        # diye saklanir — bkz. absorb_aircraft.
        self._alarm_rules = mission_rules
        # SADECE lider (center_uav) döngüyü bilir — takipçiler kendi
        # .update()'lerini hiç çağırmaz (bkz. CoordinatedUAVEngine'in dosya
        # başı yorumu), o yüzden onlara orbit_loop_start_idx VERİLMEZ.
        shared_route = _load_shared_route(utm_csv_path)
        # post_takeoff_behavior/post_takeoff_cruise_altitude_m: SADECE lidere
        # (center_uav) gecirilir — takipciler (asagida) kendi .update()'lerini
        # hic cagirmaz (yukaridaki AYNI yorum), bu yuzden bu davranisi
        # HICBIR ZAMAN okumazlar.
        self.center_uav = CoordinatedUAVEngine(
            utm_csv_path,
            orbit_loop_start_idx=orbit_loop_start_idx,
            shared_route=shared_route,
            post_takeoff_behavior=post_takeoff_behavior,
            post_takeoff_cruise_altitude_m=post_takeoff_cruise_altitude_m,
            takeoff_ends_grounded=takeoff_ends_grounded,
            climb_rate_limit_mps=climb_rate_limit_mps,
        )
        self.uavs = [
            CoordinatedUAVEngine(utm_csv_path, shared_route=shared_route)
            for _ in range(N)
        ]
        # ÖNEMLİ (DÜZELTME 3 — asıl kök neden): takipçiler eskiden liderle
        # AYNI V_max'a (25.0) sahipti. Lider tepe hızda seyrederken bir
        # takipçinin (formasyon slotuna göre) yanal/boyuna KONUM HATASINI
        # düzeltebilmesi için liderin hızının ÜSTÜNDE bir hız payına ihtiyacı
        # var — aksi halde "istenen hız" (lider hızı + düzeltme terimi) her
        # zaman V_max'a KIRPILIYOR, düzeltme bileşeni SEYRELİYOR ve takipçi
        # asla tam offsete YERLEŞEMİYOR. Bu, özden BÜYÜK (echelon/hilal gibi
        # geniş yarıçaplı) formasyonlarda kalıcı, yarıçapla orantılı bir
        # sapma olarak görünüyordu ("V/eşkiyat/hilal her yönde doğru şekli
        # almalı" şikayeti) — yön DEĞİL, formasyonun o yöndeki rotada ne kadar
        # düzeltme gerektirdiği belirleyiciydi. %35 hız payı, tipik formasyon
        # yarıçaplarında (100m'ye kadar) saniyeler içinde tam yakınsama için yeterli.
        for uav in self.uavs:
            uav.V_max = self.center_uav.V_max * 1.35
        # Taxi (bkz. TAXI_MAX_SPEED_MPS/TAXI_ROLL_MAX_DEG'in dosya basi
        # yorumu) — SADECE ground_speed_cap_mps verildiginde (command_type
        # "TAXI" oldugunda, bkz. mission_tasks.py) TUM filonun (lider +
        # takipçiler, %35 hiz payi DAHIL) V_max'i asagi cekilir ve donus
        # siki hale getirilir. Diger her komut icin bu blok atlanir,
        # normal ucus V_max/roll_max'i korunur.
        if ground_speed_cap_mps is not None:
            capped = min(self.center_uav.V_max, ground_speed_cap_mps)
            roll_max = math.radians(TAXI_ROLL_MAX_DEG)
            self.center_uav.V_max = capped
            self.center_uav.roll_max = roll_max
            for uav in self.uavs:
                uav.V_max = min(uav.V_max, ground_speed_cap_mps)
                uav.roll_max = roll_max
        # Climb (bkz. models.py#MissionPayload.climb_speed_mps'in yorumu) —
        # ground_speed_cap_mps ile AYNI desen: SADECE climb_speed_mps
        # verildiginde (command_type=="CLIMB" oldugunda, bkz.
        # mission_tasks.py) filonun V_max'i bu mission'a ozel degere
        # cekilir — asla normal seyir V_max'inin (25 m/s) UZERINE CIKMAZ
        # (min() ile), yalnizca kisa/dik bir tirmanis icin ASAGI ayarlamaya
        # izin verir. Diger her komut icin bu blok atlanir.
        if climb_speed_mps is not None:
            self.center_uav.V_max = min(self.center_uav.V_max, climb_speed_mps)
            for uav in self.uavs:
                uav.V_max = min(uav.V_max, climb_speed_mps)
        self.geo_transformer = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)

        # Rüzgar — SADECE telemetri (bkz. mavlink_codec.py#encode_swarm_
        # mavlink_batch'in WIND_COV frame'i). Mission başına BİR KEZ rastgele
        # üretilir, mission boyunca SABİT kalır. Fizik/hareket denklemlerine
        # (update()/_fly_towards()) KASITLI olarak hiç dokunmaz — uçakların
        # konumunu/hızını ETKİLEMEZ, sadece kullanıcıya gösterilecek bir
        # ortam değeridir.
        self.wind_direction_deg = random.uniform(0.0, 360.0)  # rüzgarın ESTİĞİ yön (meteorolojik "from" konvansiyonu)
        self.wind_speed_ms = random.uniform(0.0, 12.0)  # hafif-orta rüzgar aralığı

        # Canli yeniden yonlendirme (zaten ucan bir aracin rotasi degistirildi):
        # planlanan rota zaten AYNI bas acisiyla uav_adapter.py'ye verildi
        # (initial_heading_deg, r_min-uyumlu ilk donus icin); burada da
        # kinematik durumu ayni vektorle tohumlayarak ilk telemetri karesindeki
        # yapay "dur-kalk" ve ani yon atlamasini onluyoruz — set_formation'dan
        # ONCE yapilir ki takipciler de dogru baslangic yonune gore konumlansin.
        if initial_heading_deg is not None:
            yaw = math.radians(90.0 - initial_heading_deg)
            self.center_uav.yaw = yaw
            for uav in self.uavs:
                uav.yaw = yaw
        if initial_speed_mps is not None:
            self.center_uav.speed = min(self.center_uav.V_max, initial_speed_mps)
            for uav in self.uavs:
                uav.speed = min(uav.V_max, initial_speed_mps)

        self.center_uav.yaw_rate = 0.0
        default_span_switch = 4.0 * max(0, N - 1) * d
        self.takeoff_line_switch_m = self._validated_switch_distance(
            takeoff_line_switch_m, max(1_000.0, default_span_switch), "takeoff"
        )
        self.terminal_formation_switch_m = self._validated_switch_distance(
            terminal_line_switch_m, max(3_000.0, default_span_switch), "terminal"
        )
        # Ground-phase formation (bkz. models.py#formation_transition_altitude_m,
        # TakeoffBehaviorModal.jsx) — SADECE command_type=="TAKEOFF" icin
        # doldurulur (mission_tasks.py). Verilirse, asagidaki
        # _update_formation_phase'in LINE'dan cikis kosuluna EK bir kapi
        # olarak eklenir: grup sadece yeterince mesafe katetmekle KALMAZ,
        # operatorun sectigi irtifaya da GERCEKTEN ulasmis olmalidir —
        # cunku Takeoff'un mesafesi cogunlukla hala ALCAKTA (ground-hugging/
        # tirmanma) kat edilir, salt-mesafe kosulu (diger komut turlerinde
        # zaten YETERLI) burada "hala alcaktayken erken formasyon degisimi"
        # riski tasir.
        self.formation_transition_altitude_m = formation_transition_altitude_m
        # Taksi HICBIR ZAMAN tirmanmaz — yerde guvenli/ongorulebilir bir
        # yanal araligin (LINE) TUM gorev boyunca korunmasi gerekir, "yeterli
        # mesafe katedildi" tek basina asla yeterli bir gerekce degildir
        # (bkz. _update_formation_phase'in bu bayragi nasil kullandigi).
        self.taxi_locked_to_line_formation = taxi_locked_to_line_formation
        initial_formation = "LINE" if self.takeoff_line_active else formation_name
        self.set_formation(initial_formation)

    @staticmethod
    def _validated_switch_distance(value: float | None, default: float, label: str) -> float:
        distance = default if value is None else float(value)
        if not math.isfinite(distance) or distance < 0.0:
            raise ValueError(f"{label} formation switch distance sonlu ve negatif olmayan olmali")
        return distance

    def set_formation(self, formation_name: str, aircraft_indices: list[int] | None = None,
                      reposition: bool = True):
        """Verilen fiziksel UAV alt-kumesi icin formasyon hedeflerini kur.

        ``aircraft_indices`` None ise (normal, split-oncesi durum) TUM
        filo (0..N-1) kullanilir. ``reposition=False`` ayrilma sonrasi
        kullanilir (bkz. reform_remaining): kalan araclar aniden yeni
        slotlara isinlanmaz, normal takip denetleyicisiyle (update()'in
        active_uav_indices dongusu) yeni formasyona yumusakca toplanir.
        """
        indices = list(range(self.N)) if aircraft_indices is None else list(aircraft_indices)
        if not indices:
            raise ValueError("Formasyon en az bir UAV icermeli.")
        if len(set(indices)) != len(indices) or any(i < 0 or i >= self.N for i in indices):
            raise ValueError("Formasyon UAV indeksleri gecersiz.")
        self.formation_name = formation_name
        self.active_uav_indices = indices
        offsets = FORMATIONS[formation_name](len(indices), self.d)
        if self.center_formation_on_route:
            mean_x = sum(o[0] for o in offsets) / len(offsets)
            mean_y = sum(o[1] for o in offsets) / len(offsets)
            mean_z = sum(o[2] for o in offsets) / len(offsets)
            offsets = [(x - mean_x, y - mean_y, z - mean_z) for x, y, z in offsets]
        self.offsets = offsets
        self.max_offset = max(math.hypot(offset[0], offset[1]) for offset in offsets)

        if reposition:
            for slot, uav_index in enumerate(indices):
                x_rot, y_rot, z_rot = rotate_offset(self.offsets[slot], self.center_uav.yaw)
                self.uavs[uav_index].x = self.center_uav.x + x_rot
                self.uavs[uav_index].y = self.center_uav.y + y_rot
                self.uavs[uav_index].z = self.center_uav.z + z_rot

    def reform_remaining(self, aircraft_ids: list[int], formation_name: str):
        """Bir split sonrasi kaynak mission'in KALANLARINI mevcut rota
        uzerinde yeni, daha kucuk formasyona toplar. aircraft_ids mission-ici
        1-tabanli sysid'lerdir (telemetry_rows ile AYNI numaralandirma).
        Listede OLMAYAN uçaklar update()'in active_uav_indices dongusunden
        cikar — donmus (son bilinen konum/hiz) kalirlar; bu uçaklarin baska
        bir mission'a (split sonrasi yeni grup) tasinmasi cagiranin
        sorumlulugundadir, bu metod SADECE bu SwarmEngine'in kendi
        formasyon hedeflerini gunceller."""
        if formation_name not in FORMATIONS:
            allowed = ", ".join(sorted(FORMATIONS))
            raise ValueError(f"Gecersiz formasyon: {formation_name}. Izin verilenler: {allowed}")
        indices = [int(aircraft_id) - 1 for aircraft_id in aircraft_ids]
        self.cruise_formation_name = formation_name
        self.takeoff_line_active = False
        self.set_formation(formation_name, indices, reposition=False)

    def leave_swarm(self, aircraft_ids: list[int]) -> dict:
        """Leave Swarm — verilen ucak(lar)i active_uav_indices'ten cikarir
        (reform_remaining ile AYNI temel set_formation cagrisi) AMA
        reform_remaining'in "donmus kal, tasima cagiranin sorumlulugunda"
        davranisindan BILEREK farkli: ayrilan HER ucak begin_hold ile
        GERCEK, guvenli bir bekleme (holding pattern) donusune sokulur —
        bkz. docs/WEEK4_GAP_ANALYSIS.md'nin bu farki isteyen notu.

        reform_remaining'ten farkli olarak KALAN formasyonun adi/tam
        listesi operator tarafindan yeniden belirtilmez — mevcut
        cruise_formation_name korunur, kalanlar (active_uav_indices MINUS
        aircraft_ids) otomatik hesaplanir; "N ucak ayrilsin" komutu icin
        kalan roster'i yeniden yazmaya gerek yok."""
        indices = [int(aircraft_id) - 1 for aircraft_id in aircraft_ids]
        for aircraft_id, idx in zip(aircraft_ids, indices):
            if idx < 0 or idx >= self.N:
                raise ValueError(f"aircraft id {aircraft_id} is not part of this mission.")
        not_flying = [
            aircraft_id for aircraft_id, idx in zip(aircraft_ids, indices)
            if self.uavs[idx].status != "FLYING"
        ]
        if not_flying:
            raise ValueError(f"aircraft {not_flying} must be flying to leave the swarm.")
        departing = set(indices)
        remaining = [i for i in self.active_uav_indices if i not in departing]
        if not remaining:
            raise ValueError("At least one aircraft must remain in the swarm.")

        self.takeoff_line_active = False
        self.set_formation(self.cruise_formation_name, remaining, reposition=False)

        hold_centers = {}
        for aircraft_id, idx in zip(aircraft_ids, indices):
            uav = self.uavs[idx]
            uav.begin_hold(LEAVE_SWARM_HOLD_RADIUS_M)
            lon, lat = self.geo_transformer.transform(uav.hold_center_x, uav.hold_center_y)
            hold_centers[aircraft_id] = {
                "latitude": float(lat), "longitude": float(lon), "radius_m": LEAVE_SWARM_HOLD_RADIUS_M,
            }
        return {"remaining_aircraft_ids": [i + 1 for i in remaining], "hold_centers": hold_centers}

    def absorb_aircraft(self, incoming: list[dict], formation_name: str | None = None) -> list[int]:
        """Join Swarm — baska bir SwarmEngine'den (source mission) GERCEKTEN
        ayrilan ucak(lar)i bu SwarmEngine'e (target mission) KATAR: self.uavs/
        self.N BUYUR — bu backend'deki SABIT-N mimarisinin (bkz. state.py'nin
        "kalici swarm kimligi YOK" notu) TEK istisnasi, ozellikle bu komut
        icin eklendi (bkz. docs/MISSION_COMMAND_CONTRACT.md#Join-Swarm).

        `incoming` HER girdisi bu mission'in KENDI UTM izdusumune ONCEDEN
        cevrilmis {x,y,z,yaw,speed,battery,fuel} sozlugu tasir — CRS
        donusumu KASITLI olarak burada degil, routes.py#api_join_swarm'da
        yapilir (iki mission FARKLI bolgelerde/CRS'lerde planlanmis
        olabilir; bu metod tek bir CRS ile calisan diger her SwarmEngine
        metodu gibi "leaf" kalir). GERCEK sureklilik icin (isinlanma YOK):
        yeni ucak KENDI mevcut konum/hiz/basiyla baslar, sonraki tick'lerde
        normal _fly_towards ile YENI formasyon slotuna yumusakca toplanir —
        reform_remaining'in reposition=False ile AYNI yakinsama davranisi.

        Donus: yeni katilan ucaklarin bu mission'daki 1-tabanli sysid'leri.
        """
        if not incoming:
            raise ValueError("En az bir ucak katilmali.")
        target_formation = formation_name or self.cruise_formation_name
        if target_formation not in FORMATIONS:
            allowed = ", ".join(sorted(FORMATIONS))
            raise ValueError(f"Gecersiz formasyon: {target_formation}. Izin verilenler: {allowed}")

        new_indices = []
        shared_route = (self.center_uav.route_xyz, self.center_uav.remaining_xy_m)
        for entry in incoming:
            uav = CoordinatedUAVEngine("", shared_route=shared_route)
            uav.x, uav.y, uav.z = entry["x"], entry["y"], entry["z"]
            uav.yaw = entry["yaw"]
            uav.speed = entry["speed"]
            uav.battery = entry.get("battery", 100.0)
            uav.fuel = entry.get("fuel", 100.0)
            uav.status = "FLYING"
            uav.V_max = self.center_uav.V_max * 1.35
            new_indices.append(len(self.uavs))
            self.uavs.append(uav)
            self.alarm_managers.append(AlarmManager(rules=self._alarm_rules))
            self.N += 1

        self.cruise_formation_name = target_formation
        self.takeoff_line_active = False
        self.set_formation(target_formation, [*self.active_uav_indices, *new_indices], reposition=False)
        return [i + 1 for i in new_indices]

    def begin_immediate_dive(self, aircraft_ids: list[int], angle_deg: float,
                              terminal_altitude_m: float | None) -> dict:
        """Immediate Dive — reform_remaining ile AYNI mission-ici 1-tabanli
        aircraft_ids konvansiyonu, ama formasyonu/active_uav_indices'i
        DEGISTIRMEZ: dalan ucak(lar) sadece bu tick'ten itibaren
        SwarmEngine.update()'in takipci dongusunde _fly_towards yerine
        kendi _apply_dive kinematigini kullanir, suru cozulmez — dalis
        terminal_altitude_m'e ulasinca dive_active kendiliginden False'a
        doner ve ucak otomatik olarak formasyon takibine geri katilir.

        terminal_altitude_m HER ucak icin O ANKI irtifasina GORECELI
        yorumlanir (mutlak bir zemin tabanina degil — ana surec canli bir
        terrain servisi TUTMAZ, uav_adapter._service SADECE worker
        sureclerinde kurulur, bkz. o modulun dosya basi yorumu, bu yuzden
        /plan/dive senkron bir DEM sorgusu YAPAMAZ). Verilmezse HER ucak
        KENDI o anki irtifasindan DIVE_DEFAULT_DESCENT_M kadar asagisini
        hedefler; verilirse HER ucagin kendi irtifasindan en az
        DIVE_MIN_DESCENT_M asagida olmasi ZORUNLUDUR (aksi halde "dalis"
        fiilen bir tirmanis/sicrama olurdu — reddedilir). Degerin
        GERCEKTEN terrain-guvenli olmasi operator/frontend'in
        sorumlulugundadir (bkz. models.py#GeoPoint'in ayni ruhtaki AGL/MSL
        yorumu, ve docs/WEEK4_GAP_ANALYSIS.md'nin bu sinirlamayi izleyen notu).
        """
        if not (MIN_DIVE_ANGLE_DEG <= angle_deg <= MAX_DIVE_ANGLE_DEG):
            raise ValueError(
                f"dive_angle_deg must be between {MIN_DIVE_ANGLE_DEG} and {MAX_DIVE_ANGLE_DEG} degrees."
            )
        indices = [int(aircraft_id) - 1 for aircraft_id in aircraft_ids]
        for aircraft_id, idx in zip(aircraft_ids, indices):
            if idx < 0 or idx >= self.N:
                raise ValueError(f"aircraft id {aircraft_id} is not part of this mission.")
        not_flying = [
            aircraft_id for aircraft_id, idx in zip(aircraft_ids, indices)
            if self.uavs[idx].status != "FLYING"
        ]
        if not_flying:
            raise ValueError(
                f"aircraft {not_flying} must be flying to receive an Immediate Dive command."
            )

        terminal_by_aircraft: dict[int, float] = {}
        for aircraft_id, idx in zip(aircraft_ids, indices):
            uav = self.uavs[idx]
            if terminal_altitude_m is None:
                terminal_z = max(0.0, uav.z - DIVE_DEFAULT_DESCENT_M)
            else:
                terminal_z = float(terminal_altitude_m)
                if terminal_z > uav.z - DIVE_MIN_DESCENT_M:
                    raise ValueError(
                        f"terminal_altitude_m must be at least {DIVE_MIN_DESCENT_M:.0f}m below "
                        f"aircraft {aircraft_id}'s current altitude ({uav.z:.0f}m)."
                    )
            terminal_by_aircraft[aircraft_id] = terminal_z

        trajectories = {}
        for aircraft_id, idx in zip(aircraft_ids, indices):
            uav = self.uavs[idx]
            terminal_z = terminal_by_aircraft[aircraft_id]
            trajectories[aircraft_id] = uav.predicted_dive_trajectory(angle_deg, terminal_z, self.geo_transformer)
            uav.begin_dive(angle_deg, terminal_z)
        return {"terminal_altitude_m": terminal_by_aircraft, "trajectories": trajectories}

    def start_flight(self):
        self.center_uav.status = "FLYING"
        for uav in self.uavs:
            uav.status = "FLYING"

    @property
    def is_finished(self) -> bool:
        """Mission GERÇEKTEN bitti mi (lider planlanan rotanın SONUNA
        ulaştı mı) — O(1), her tick çağrılabilecek kadar ucuz (bkz.
        get_derived_metrics'in AYNI `progress`/`is_orbiting` mantığının
        BURADA ucuz kısmı, satır ~397/425 — ETA/risk-skoru hesabı olmadan).
        ROADMAP.md B-Faz 1: mission yaşam döngüsü ownership'inin BACKEND'DE
        TEK otorite olması için — simulation.py#simulation_loop bunu HER
        tick kontrol edip mission'ı "ARRIVED" durumuna geçirir, routes.py
        WS'i bu sinyalle TEMİZ kapatır. Orbit mission'larda (`orbit_loop_
        start_idx` verilmiş) rota sonsuza dek döner — ASLA True dönmez,
        get_derived_metrics'teki "orbit mission asla DONE olmaz" kuralıyla
        AYNI, kasıtlı tutarlılık.

        BUG FIX: post_takeoff_behavior ("LOITER"/"CONTINUE"/"CLIMB_THEN_LOITER")
        ayarlıysa BURADAKİ current_idx>=total_points kontrolü, update()'in
        rotayı bu davranışlardan birine (sonsuza dek bekleme/düz uçuş/
        tırmanıp-bekleme) GEÇİRDİĞİ TAM O ANDIR — routes.py'nin websocket_
        telemetry'si bunu HER tick is_finished ile kontrol edip True görünce
        WS'i ANINDA kapatıyordu, davranış başlamadan ÖNCE (aynı tick).
        Sonuç: hold/continue/climb'in TEK BİR frame'i bile hiç gönderilmeden
        bağlantı kesiliyordu — operatör acısından "after takeoff" seçenekleri
        eski varsayılan donma davranışından AYIRT EDİLEMEZ görünüyordu
        ("after take off plans doesn't work"). post_takeoff_behavior SADECE
        command_type=="TAKEOFF" için doldurulur (bkz. mission_tasks.py) —
        bu yüzden bu erken-çıkış diğer HİÇBİR komut türünü etkilemez. Bir kez
        set edildiğinde HER ZAMAN sonsuza dek süren bir davranışa geçer
        (asla yeniden "boşta" donmaz) — bu mission'ın is_finished'i bir daha
        hiç True dönmeyecek, ama bu sorun değil: bu ucak yeni bir komutla
        yönlendirildiğinde zaten YENİ bir mission_id/SwarmEngine yaratılır,
        bu eskisinin WS'i is_finished'e değil (bkz. frontend'in redirect
        akışı) başka bir yola (öksüz/orphan temizliği) bağlıdır.
        """
        if self.center_uav.post_takeoff_behavior is not None:
            return False
        return (
            self.center_uav.orbit_loop_start_idx is None
            and self.center_uav.current_idx >= self.center_uav.total_points
        )

    def _update_formation_phase(self) -> None:
        remaining_m = self.center_uav.route_remaining_m
        total_m = float(self.center_uav.remaining_xy_m[0])
        distance_flown_m = max(0.0, total_m - remaining_m)
        altitude_cleared = (
            self.formation_transition_altitude_m is None
            or self.center_uav.z >= self.formation_transition_altitude_m
        )
        if (
            self.takeoff_line_active
            and not self.taxi_locked_to_line_formation
            and not self.terminal_formation_engaged
            and remaining_m > self.terminal_formation_switch_m
            and distance_flown_m >= self.takeoff_line_switch_m
            and altitude_cleared
        ):
            self.set_formation(self.cruise_formation_name, reposition=False)
            self.takeoff_line_active = False
        if (
            not self.terminal_formation_engaged
            and self.center_uav.orbit_loop_start_idx is None
            and remaining_m <= self.terminal_formation_switch_m
        ):
            self.set_formation(self.terminal_formation_name, reposition=False)
            self.terminal_formation_engaged = True

    def update(self, dt: float):
        if self.center_uav.status != "FLYING":
            return

        self._update_formation_phase()

        original_v_max = self.center_uav.V_max
        if abs(self.center_uav.yaw_rate) > 1e-3:
            R_turn = self.center_uav.V_max / abs(self.center_uav.yaw_rate)
            effective_v_max = original_v_max * (R_turn / (R_turn + self.max_offset))
            self.center_uav.V_max = max(5.0, effective_v_max)

        # ÖNEMLİ (uçak-uçak izolasyon): lider güncellemesi başarısız olursa
        # (beklenmedik bir sayısal hata — sıfıra bölme, NaN vb.) bunu
        # YAKALAYIP SADECE bu sürünün liderini durduruyoruz — aksi halde
        # istisna simulation_loop'un TÜM sürüleri güncelleyen ortak döngüsüne
        # kadar yükselip HERKESİN telemetrisini kalıcı olarak dondururdu.
        try:
            self.center_uav.update(dt)
        except Exception as error:
            log_event(
                "ERROR",
                "simulation",
                "aircraft_update.failed",
                "Leader aircraft update failed; only the leader was stopped.",
                aircraft_role="leader",
                simulation_dt_seconds=dt,
                error=error,
            )
            self.center_uav.status = "ERROR"
        self.center_uav.V_max = original_v_max

        # Takipçilerin izlediği formasyon "slotu" lider ilerledikçe SÜREKLİ
        # ileri kayar — _fly_towards'a liderin o anki hızını feedforward
        # olarak veriyoruz (bkz. o fonksiyonun dosya başı yorumu).
        leader_vx = self.center_uav.speed * math.cos(self.center_uav.yaw)
        leader_vy = self.center_uav.speed * math.sin(self.center_uav.yaw)
        # ÖNEMLİ (DÜZELTME 2): rota tam düz bir çizgi DEĞİL — roadmap tabanlı
        # gerçek rotalar her zaman az da olsa kavis içerir (lider yaw_rate'i
        # tam sıfır değildir). Lider dönerken formasyon offseti de ONUNLA
        # BİRLİKTE döner (rotate_offset her tick yeniden hesaplanıyor) — bu,
        # merkezden UZAK uçaklar için (büyük yarıçap × açısal hız) ekstra bir
        # TEĞETSEL hız gerektirir. Sadece düz-hareket feedforward'ı (yukarısı)
        # bunu karşılamadığından, SADECE-ORANTISAL denetleyici sabit açısal
        # hızlı bir dönüşte KALICI bir gecikme hatası biriktiriyordu (yarıçapla
        # orantılı — tam "uzak uçaklar V/eşkiyat/hilalden dışarı taşıyor"
        # şikayetiyle örtüşüyordu, yönle DEĞİL rotanın o yöndeki kavis
        # miktarıyla ilişkiliydi). Rijit-cisim kinematiği: offset (ox,oy)
        # noktasının ω açısal hızlı dönüşten kaynaklanan ek hızı ω×(ox,oy) =
        # (-ω·oy, ω·ox)'tir — bu, aşağıda her uçağın feedforward'ına ayrı
        # ayrı eklenir (offset büyüklüğüne göre otomatik ölçeklenir).
        omega = self.center_uav.yaw_rate

        for slot, i in enumerate(self.active_uav_indices):
            target_offset = rotate_offset(self.offsets[slot], self.center_uav.yaw)
            target_x = self.center_uav.x + target_offset[0]
            target_y = self.center_uav.y + target_offset[1]
            target_z = self.center_uav.z + target_offset[2]
            ff_vx = leader_vx - omega * target_offset[1]
            ff_vy = leader_vy + omega * target_offset[0]
            # ÖNEMLİ (uçak-uçak izolasyon, devamı): HER takipçi KENDİ try/except'i
            # içinde — döngü tek bir ortak blokta olduğundan, bunu sarmazsak
            # #i'deki bir hata #i+1..N-1'deki takipçilerin hiç güncellenmemesine
            # (bu tick'te "donmasına") yol açardı. Artık sadece o TEK uçak
            # etkileniyor, aynı sürüdeki diğerleri (lider dahil) sorunsuz devam ediyor.
            try:
                # Immediate Dive komutu alan ucak slot takibini BILEREK
                # birakir (bkz. begin_immediate_dive/_apply_dive) — dive_active
                # fault_motor'dan ONCE kontrol edilir, cunku dive KOMUTLANMIS
                # bir manevradir, ariza degil (ikisi teorik olarak cakisirsa
                # dive onceligi kazanir). Motor arızası enjekte edilmiş
                # takipçi slot takibini bırakır, itkisiz süzülüşe geçer (bkz.
                # glide_without_thrust) — sürünün geri kalanı formasyonda devam eder.
                if self.uavs[i].dive_active:
                    self.uavs[i]._apply_dive(dt)
                elif self.uavs[i].fault_motor:
                    self.uavs[i].glide_without_thrust(dt)
                else:
                    self._fly_towards(self.uavs[i], target_x, target_y, target_z, dt, ff_vx, ff_vy)
            except Exception as error:
                log_event(
                    "ERROR",
                    "simulation",
                    "aircraft_update.failed",
                    "Follower aircraft update failed; only this aircraft was stopped.",
                    aircraft_role="follower",
                    follower_index=i,
                    simulation_dt_seconds=dt,
                    error=error,
                )
                # status="ERROR" — alarms/rules.py#MotorFailureRule'un GERÇEK
                # bir arızayı (uydurma değil) MOTOR_FAILURE alarmı olarak
                # görebilmesi için (bkz. _evaluate_alarms/telemetry adapter).
                self.uavs[i].status = "ERROR"

        # Leave Swarm ile ayrilmis (active_uav_indices'in DISINDA kalan)
        # ucaklar formasyon dongusunun DISINDA, AYRI bir gecisle
        # guncellenir — donmus kalmamalari icin (bkz. begin_hold/_apply_hold).
        # active_uav_indices'e BAKMAKSIZIN hold_active olan HER ucagi tarar,
        # cunku bu ucaklar tanim geregi o listede DEGILDIR.
        for uav in self.uavs:
            if not uav.hold_active:
                continue
            try:
                uav._apply_hold(dt)
            except Exception as error:
                log_event(
                    "ERROR",
                    "simulation",
                    "aircraft_update.failed",
                    "Holding aircraft update failed; only this aircraft was stopped.",
                    aircraft_role="holding",
                    simulation_dt_seconds=dt,
                    error=error,
                )
                uav.status = "ERROR"

        # Bu tick'te güncellenmiş TÜM uçakların telemetrisi üzerinden önce
        # uçaklar arası ayrışma mesafelerini, sonra alarm kurallarını
        # değerlendir — bkz. dosya başı "alarms" paket yorumu.
        self._update_separation()
        self._evaluate_alarms()

    def _update_separation(self):
        """Her ucan (status=="FLYING") ucak icin en yakin DIGER ucana 3B
        mesafeyi hesapla — SeparationBreachRule'un girdisi. Tek
        uçak/uçmayan uçak için None bırakılır (kural atlar); N≤50 için
        O(N²) kaba kuvvet 50 Hz'de ucuz.

        active_uav_indices YERINE TÜM filo (range(self.N)) taranir —
        Leave Swarm ile ayrilan bir ucak formasyon takibinden cikar ama
        FIZIKSEL olarak HALA havada bir yerde ucmaya (bkz. begin_hold)
        devam eder; sadece active formasyon uyeleri arasinda bakmak onu
        (ve reform_remaining'in dondurdugu, hala status=="FLYING" sayilan
        ayrilmis ucaklari) ayrisma kontrolunun tamamen disinda birakirdi."""
        for uav in self.uavs:
            uav.separation_min_m = None
        flying = [i for i in range(self.N) if self.uavs[i].status == "FLYING"]
        if len(flying) < 2:
            return
        pts = np.array([[self.uavs[i].x, self.uavs[i].y, self.uavs[i].z] for i in flying])
        diff = pts[:, None, :] - pts[None, :, :]
        dist = np.sqrt((diff * diff).sum(axis=2))
        np.fill_diagonal(dist, np.inf)
        mins = dist.min(axis=1)
        for row, i in enumerate(flying):
            self.uavs[i].separation_min_m = float(mins[row])

    def inject_fault(self, aircraft_id: int, failure: str, value: float | None = None):
        """Demo/test arıza enjeksiyonu — /debug/inject/{mission_id} endpoint'i
        çağırır. aircraft_id 1-tabanlıdır (telemetry_rows/alarms ile aynı kural).
        MOTOR_FAILURE: itki kaybı — süzülerek alçalma + MOTOR_FAILURE alarmı.
        GPS_LOSS: telemetri son sağlıklı konumda donar + GPS_LOST alarmı.
        BATTERY_DROP: bataryayı verilen yüzdeye düşürür (vars. %12 — LOW_BATTERY).
        CLEAR: motor/GPS arızalarını kaldırır (batarya geri DOLDURULMAZ)."""
        idx = int(aircraft_id) - 1
        if idx < 0 or idx >= self.N:
            raise ValueError(f"aircraft_id 1..{self.N} araliginda olmali.")
        uav = self.uavs[idx]
        if failure == "MOTOR_FAILURE":
            uav.fault_motor = True
        elif failure == "GPS_LOSS":
            uav.fault_gps = True
        elif failure == "BATTERY_DROP":
            level = 12.0 if value is None else float(value)
            if not math.isfinite(level) or not (0.0 <= level <= 100.0):
                raise ValueError("BATTERY_DROP degeri 0-100 araliginda olmali.")
            uav.battery = min(uav.battery, level)
        elif failure == "CLEAR":
            uav.fault_motor = False
            uav.fault_gps = False
        else:
            raise ValueError(
                "Gecersiz ariza tipi. Izin verilenler: MOTOR_FAILURE, GPS_LOSS, BATTERY_DROP, CLEAR."
            )

    def reported_latlon(self, uav) -> tuple[float, float]:
        """Telemetriye YAZILAN (lon, lat) — GPS arızasında gerçek konum yerine
        son sağlıklı fix döner (gerçek bir GCS'in GPS kaybında gördüğü donmuş
        konum davranışı). Uçuş fiziği ve geofence denetimi GERÇEK konumla
        çalışmaya devam eder; sadece raporlama katmanı etkilenir."""
        lon, lat = self.geo_transformer.transform(float(uav.x), float(uav.y))
        if uav.fault_gps and uav.last_gps_fix is not None:
            return uav.last_gps_fix
        uav.last_gps_fix = (lon, lat)
        return lon, lat

    def _build_telemetry_snapshot(self, uav, inside_geofence: bool) -> TelemetrySnapshot:
        """Bir CoordinatedUAVEngine'in o anki durumunu, alarms paketinin
        anlayacağı jenerik TelemetrySnapshot şekline çevirir — bu METOD
        (alarms paketinin KENDİSİ DEĞİL) bu projenin simülasyonuna özel
        "adapter"dır; ileride gerçek İHA telemetrisi entegre edilirse SADECE
        burada (veya onun için yazılacak eşdeğer bir adapter'da) değişiklik
        gerekir, alarms/rules.py ve alarms/manager.py'ye DOKUNULMAZ.

        gps_fix, motor_rpm ve separation_min_m artık GERÇEK simülasyon
        sinyalleridir: gps_fix arıza enjeksiyonuyla düşer (inject_fault),
        motor_rpm her tick itki gücünden türetilir (apply_energy_model,
        arızada 0), separation_min_m sürü içi en yakın komşu mesafesidir
        (_update_separation). Böylece GPS_LOST / MOTOR_FAILURE /
        SEPARATION_BREACH kuralları canlı olarak tetiklenebilir.

        inside_geofence: ARTIK burada HESAPLANMIYOR — çağıran taraf
        (_evaluate_alarms) TÜM filo için TEK bir vektörize sorguyla
        (bkz. _geofence_mask) önceden hesaplayıp geçiriyor (ROADMAP.md A3).
        """
        return TelemetrySnapshot(
            battery_pct=uav.battery,
            gps_fix=not uav.fault_gps,
            speed_mps=uav.speed,
            altitude_m=uav.z,
            motor_rpm=uav.motor_rpm,
            motor_status="FAILED" if uav.status == "ERROR" else "OK",
            is_flying=uav.status == "FLYING",
            seconds_since_last_update=time.monotonic() - uav.last_ok_update_ts,
            inside_geofence=inside_geofence,
            separation_min_m=uav.separation_min_m,
        )

    def _geofence_mask(self):
        """Tüm filonun geofence durumunu (inside_geofence — yasak bölgenin
        DIŞINDA mı) TEK bir vektörize `shapely.contains` çağrısıyla hesaplar
        (bkz. PERFORMANCE_EVIDENCE.md §4 / ROADMAP.md A3). ESKİDEN uçak
        başına ayrı bir `Point(uav.x, uav.y)` nesnesi kurulup `.contains()`
        çağrılıyordu — cProfile'da asıl maliyetin GEOMETRİK hesap değil,
        Python-seviyeli Point kurulumu + shapely'nin decorator/isinstance
        sarmalayıcı katmanı olduğu ölçüldü; toplu (vektörize) çağrı bunu
        TAMAMEN atlıyor (ölçülen: 12.9x hızlanma, "prepared geometry"
        DEĞİL — o ölçümle çürütülmüştü).

        Dönüş: None (yasak bölge çizilmemiş — TÜM uçaklar dışarıda sayılır,
        eski `inside_geofence = True` varsayılanıyla AYNI) ya da uçak
        sırasıyla AYNI, `bool` numpy dizisi.
        """
        if self.restricted_geometry is None:
            return None
        xs = np.fromiter((uav.x for uav in self.uavs), dtype=np.float64, count=len(self.uavs))
        ys = np.fromiter((uav.y for uav in self.uavs), dtype=np.float64, count=len(self.uavs))
        contains_mask = shapely.contains(self.restricted_geometry, shapely.points(xs, ys))
        return ~contains_mask  # inside_geofence = yasak bölgenin İÇİNDE DEĞİL (eski satır-içi mantıkla AYNI)

    def _evaluate_alarms(self):
        inside_mask = self._geofence_mask()
        for i, uav in enumerate(self.uavs):
            inside_geofence = True if inside_mask is None else bool(inside_mask[i])
            manager = self.alarm_managers[i]
            # AlarmManager.evaluate() itself deliberately doesn't know which
            # aircraft/mission it belongs to (see its own docstring) — this
            # loop is the layer that DOES, so alarm transitions are logged
            # here via a before/after diff of active codes, not inside
            # AlarmManager. Runs at the simulation tick rate (30Hz+) per
            # aircraft, but only ACTUALLY logs on a genuine transition (an
            # alarm newly appearing/clearing), which is rare relative to the
            # call rate — never logs on every steady-state tick.
            before_codes = {alarm.code for alarm in manager.get_active_alarms()}
            active_alarms = manager.evaluate(self._build_telemetry_snapshot(uav, inside_geofence))
            after_codes = {alarm.code for alarm in active_alarms}
            for alarm in active_alarms:
                if alarm.code not in before_codes:
                    log_event(
                        "WARNING", "alarms", "alarm.raised", alarm.message,
                        mission_id=self.mission_id, aircraft_id=i + 1,
                        code=alarm.code.value, severity=alarm.severity.value,
                    )
            for code in before_codes - after_codes:
                log_event(
                    "INFO", "alarms", "alarm.cleared", "An alarm condition cleared.",
                    mission_id=self.mission_id, aircraft_id=i + 1, code=code.value,
                )

    def get_active_alarms(self) -> list[dict]:
        """Frontend'e /alarms/{mission_id} ile döndürülecek düz liste —
        her alarma, hangi uçağa ait olduğunu belirten aircraftId eklenir
        (bkz. telemetry_rows()'un AYNI 1-tabanlı uçak numaralandırması)."""
        alarms = []
        for i, manager in enumerate(self.alarm_managers):
            for alarm in manager.get_active_alarms():
                alarms.append({**alarm.to_dict(), "aircraftId": i + 1})
        return alarms

    def get_derived_metrics(self) -> dict:
        """Frontend'e /plan/telemetry-extra/{mission_id} ile döndürülecek,
        TAMAMEN backend'de hesaplanmış türetilmiş metrikler — risk skoru,
        battery/fuel ETA'sı (dakika/km) ve mission ilerleme yüzdesi/ETA'sı.
        Frontend bu değerleri OLDUĞU GİBİ gösterir — hiçbir eşik/oran/hız
        VARSAYIMI yapmaz (eskiden — silinmiş SIM'in kalıntısı olarak —
        istemci tarafında TAHMİN edilen bu değerler artık backend'in
        KENDİ gerçek battery/fuel/hız/rota verisinden hesaplanıyor).
        """
        aircraft = []
        for i, uav in enumerate(self.uavs):
            # Yakıt ETA'sı ANLIK tüketim oranıyla hesaplanır (fiziksel model,
            # bkz. apply_energy_model) — uçak henüz uçmuyorsa/oran sıfırsa
            # seyir kalibrasyonu referans alınır ki menzil tahmini boş dönmesin.
            fuel_rate = uav.fuel_rate_pct_s if uav.fuel_rate_pct_s > 1e-9 else FUEL_CRUISE_PCT_PER_S
            fuel_seconds_remaining = uav.fuel / fuel_rate if uav.fuel > 0 else 0.0
            fuel_range_km = (fuel_seconds_remaining * uav.speed) / 1000.0
            battery_minutes_remaining = max(0.0, (uav.battery - RTB_BATTERY_THRESHOLD_PCT) / BATTERY_DRAIN_PER_SECOND / 60.0)
            aircraft.append({
                "aircraftId": i + 1,
                "riskScore": compute_risk_score(uav.battery, uav.fuel),
                "batteryMinutesRemaining": round(battery_minutes_remaining, 1),
                "fuelRangeKm": round(fuel_range_km, 1),
            })

        # Mission ilerlemesi/ETA'sı LİDERİN (center_uav) planlanan rota
        # üzerindeki GERÇEK konumundan hesaplanır — takipçiler kendi
        # rotalarını hesaplamaz (bkz. _fly_towards'ın dosya başı yorumu),
        # o yüzden "sürünün ilerlemesi" anlamlı tek referans liderdir.
        total_points = self.center_uav.total_points
        current_idx = min(self.center_uav.current_idx, total_points)
        progress = min(1.0, max(0.0, current_idx / total_points)) if total_points > 0 else 1.0

        remaining_m = 0.0
        if current_idx < total_points:
            xs = self.center_uav.route_xyz[:, 0]
            ys = self.center_uav.route_xyz[:, 1]
            zs = self.center_uav.route_xyz[:, 2]
            # Lider şu an bir sonraki waypoint'e (current_idx) doğru YOLDA —
            # önce KENDİ o anki konumundan bu hedefe olan KISMİ mesafe
            # eklenir, sonra current_idx'ten sona kadar TAM bacaklar toplanır.
            # Bu kısmi mesafe olmadan (eski hâli) uçak henüz varmadan hemen
            # ÖNCE (son bacakta current_idx==total_points-1 iken) ETA yanlışlıkla
            # 0'a düşüyordu.
            remaining_m += math.sqrt(
                (xs[current_idx] - self.center_uav.x) ** 2
                + (ys[current_idx] - self.center_uav.y) ** 2
                + (zs[current_idx] - self.center_uav.z) ** 2
            )
            for j in range(current_idx, total_points - 1):
                remaining_m += math.sqrt(
                    (xs[j + 1] - xs[j]) ** 2 + (ys[j + 1] - ys[j]) ** 2 + (zs[j + 1] - zs[j]) ** 2
                )
        eta_seconds = (remaining_m / self.center_uav.speed) if self.center_uav.speed > 1e-3 else None

        # orbit_loop_start_idx VARSA rota sonsuza dek döner (bkz.
        # CoordinatedUAVEngine.update()'in orbit dalı) — bu mission ASLA
        # "DONE" olmaz, sürekli "ACTIVE" kalır (gerçek davranışla tutarlı).
        is_orbiting = self.center_uav.orbit_loop_start_idx is not None
        mission_status = "DONE" if (progress >= 1.0 and not is_orbiting) else "ACTIVE"

        return {
            "aircraft": aircraft,
            "mission": {
                "progress": round(progress, 4),
                "etaSeconds": round(eta_seconds, 1) if eta_seconds is not None else None,
                "status": mission_status,
            },
        }

    def _fly_towards(self, uav, tx, ty, tz, dt, base_vx=0.0, base_vy=0.0):
        """
        ÖNEMLİ (DÜZELTME): Hedef (tx,ty,tz) formasyon uçuşunda SABİT bir nokta
        DEĞİL — lider ilerledikçe sürekli aynı yönde kayan bir slottur. Eski
        kod hızı SADECE ham mesafeye göre (`distance / dt`) hesaplıyordu; bu,
        hedefin SABİT olduğu varsayımıyla doğrudur ama HAREKETLİ bir hedef
        için yanlıştır: takipçi yaklaştıkça `distance` küçülür, hesaplanan hız
        da küçülür — takipçi TAM YETİŞECEĞİ ANDA yavaşlıyordu, ama slot aynı
        hızda kaçmaya devam ettiğinden hemen geride kalıyor, mesafe yeniden
        açılıyor, tekrar hızlanıyordu. Bu sonsuz salınım, DÜZ UÇUŞTA BİLE
        formasyonun hiçbir zaman sabit bir V şeklinde oturmayıp dağınık
        görünmesine yol açıyordu ("V formasyonu bozuk" şikâyeti).
        Düzeltme: istenen hıza, liderin o anki hızı (base_vx/base_vy,
        FEEDFORWARD) eklenir — pozisyon hatası sıfır olsa bile takipçi zaten
        doğru hızda hareket eder; ham mesafe terimi (k_pos ile) SADECE
        yetişme (geri-besleme) düzeltmesi olarak üstüne eklenir.
        """
        uav.last_ok_update_ts = time.monotonic()
        dx, dy, dz = tx - uav.x, ty - uav.y, tz - uav.z
        distance = math.sqrt(dx**2 + dy**2 + dz**2)

        k_pos = 1.5  # pozisyon hatası kazancı (1/s) — yetişme agresifliği
        desired_vx = base_vx + k_pos * dx
        desired_vy = base_vy + k_pos * dy
        desired_vz = k_pos * dz
        desired_speed = math.sqrt(desired_vx**2 + desired_vy**2 + desired_vz**2)

        # Sadece hem konum hatası HEM de istenen hız sıfıra yakınsa dur —
        # lider hareket ederken (base_vx/vy sıfır değilken) burası hiç
        # tetiklenmez, takipçi liderle birlikte hareket etmeye devam eder.
        if distance < 0.1 and desired_speed < 0.1:
            uav.speed = 0.0
            uav.vz_mps = 0.0
            uav.apply_energy_model(dt)
            return

        speed = min(uav.V_max, desired_speed)

        # Smooth follower acceleration/deceleration (max_accel = 6.0 m/s^2)
        max_accel = 6.0
        dv = speed - uav.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            uav.speed += math.copysign(accel_step, dv)
        else:
            uav.speed = speed

        if desired_speed > 1e-6:
            vx = (desired_vx / desired_speed) * uav.speed
            vy = (desired_vy / desired_speed) * uav.speed
            vz = (desired_vz / desired_speed) * uav.speed
        else:
            vx = vy = vz = 0.0

        uav.x += vx * dt
        uav.y += vy * dt
        uav.z += vz * dt
        uav.vz_mps = vz

        leader_moving = math.hypot(base_vx, base_vy) > FOLLOWER_YAW_FREEZE_LEADER_SPEED_MPS
        if (abs(vx) > 0.01 or abs(vy) > 0.01) and leader_moving:
            uav.yaw = math.atan2(vy, vx)
            uav.roll = 0.0
            gamma = math.asin(vz / uav.speed) if uav.speed > 0 else 0.0
            # Takipçi de LİDERLE (update()) AYNI pitch=gamma+alpha kuralını
            # kullanır — burada roll her zaman 0 olduğu için load_factor=1.
            uav.flight_path_angle = gamma
            uav.angle_of_attack = angle_of_attack_rad(uav.speed, 0.0)
            uav.pitch = gamma + uav.angle_of_attack
        uav.apply_energy_model(dt)

    def telemetry_rows(self):
        rows = []
        for i, uav in enumerate(self.uavs):
            # GPS arızasında son sağlıklı fix döner (bkz. reported_latlon) —
            # gerçek bir GCS'in GPS kaybında gördüğü donmuş konum davranışı.
            lon, lat = self.reported_latlon(uav)
            speed_val = self.center_uav.speed if i == 0 else uav.speed
            rows.append([
                i + 1,
                self.formation_name,
                float(lat),
                float(lon),
                float(uav.z),
                # uav.yaw matematik açısı — encode_swarm_mavlink_batch'teki AYNI
                # dönüşüm: pusula açısına (0°=Kuzey, saat yönünde) çevrilir.
                (90.0 - math.degrees(uav.yaw)) % 360.0,
                float(speed_val if uav.status == "FLYING" else 0.0),
            ])
        return rows
