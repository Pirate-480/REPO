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
# motor_rpm modeli — alarms/rules.py#MotorFailureRule'un "is_flying && rpm==0"
# koşulunu GERÇEK bir sinyalle besler: rpm itki gücüyle orantılı, arızada 0.
SIM_MOTOR_RPM_IDLE = 1800.0
SIM_MOTOR_RPM_MAX = 6500.0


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
    ):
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
        if self.current_idx >= self.total_points:
            if self.orbit_loop_start_idx is not None:
                # Çember (orbit) modu — rota bitince BAŞA (dairesel kuyruğun
                # başlangıcına) SAR, durma. Yeni bir komut (backend'de bu
                # mission'ın WS bağlantısı kapatılıp yerine yenisi açılana
                # kadar) gelmez, frontend zaten "yeni hedef" verildiğinde bu
                # mission'ı terk edip yeni bir POST /plan başlatıyor (bkz.
                # useHybridEngine.js#dispatchToBackend'in redirect mantığı).
                self.current_idx = self.orbit_loop_start_idx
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

        # Ucak, waypoint'e aninda "bakip" o yone ziplayamaz — istek basiyla
        # mevcut bas arasindaki fark, yatis limitinden turetilen azami yaw
        # hizi ile kapatilir. Bu ozellikle havada yeniden hedeflemede ilk
        # telemetri karesindeki gercekci olmayan yon kirilmasini engeller.
        desired_yaw = math.atan2(dy, dx)
        yaw_error = math.atan2(math.sin(desired_yaw - self.yaw), math.cos(desired_yaw - self.yaw))
        turn_speed = max(self.speed, 5.0)
        max_yaw_rate = (self.g * math.tan(self.roll_max)) / turn_speed
        self.yaw_rate = max(-max_yaw_rate, min(max_yaw_rate, yaw_error / dt))
        self.yaw += self.yaw_rate * dt
        self.yaw = math.atan2(math.sin(self.yaw), math.cos(self.yaw))

        horizontal_distance = math.hypot(dx, dy)
        actual_gamma = math.atan2(dz, horizontal_distance) if self.speed > 0 else 0.0
        if abs(actual_gamma) > self.gamma_max:
            actual_gamma = math.copysign(self.gamma_max, actual_gamma)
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
    ):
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
            self.alarm_managers = [AlarmManager() for _ in range(N)]
        # SADECE lider (center_uav) döngüyü bilir — takipçiler kendi
        # .update()'lerini hiç çağırmaz (bkz. CoordinatedUAVEngine'in dosya
        # başı yorumu), o yüzden onlara orbit_loop_start_idx VERİLMEZ.
        shared_route = _load_shared_route(utm_csv_path)
        self.center_uav = CoordinatedUAVEngine(
            utm_csv_path,
            orbit_loop_start_idx=orbit_loop_start_idx,
            shared_route=shared_route,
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
        """
        return (
            self.center_uav.orbit_loop_start_idx is None
            and self.center_uav.current_idx >= self.center_uav.total_points
        )

    def _update_formation_phase(self) -> None:
        remaining_m = self.center_uav.route_remaining_m
        total_m = float(self.center_uav.remaining_xy_m[0])
        distance_flown_m = max(0.0, total_m - remaining_m)
        if (
            self.takeoff_line_active
            and not self.terminal_formation_engaged
            and remaining_m > self.terminal_formation_switch_m
            and distance_flown_m >= self.takeoff_line_switch_m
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
                # Motor arızası enjekte edilmiş takipçi slot takibini bırakır,
                # itkisiz süzülüşe geçer (bkz. glide_without_thrust) — sürünün
                # geri kalanı formasyonda devam eder.
                if self.uavs[i].fault_motor:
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

        # Bu tick'te güncellenmiş TÜM uçakların telemetrisi üzerinden önce
        # uçaklar arası ayrışma mesafelerini, sonra alarm kurallarını
        # değerlendir — bkz. dosya başı "alarms" paket yorumu.
        self._update_separation()
        self._evaluate_alarms()

    def _update_separation(self):
        """Her aktif uçak için en yakın DİĞER uçağa 3B mesafeyi hesapla —
        SeparationBreachRule'un girdisi. Tek uçak/uçmayan uçak için None
        bırakılır (kural atlar); N≤50 için O(N²) kaba kuvvet 50 Hz'de ucuz."""
        for uav in self.uavs:
            uav.separation_min_m = None
        flying = [i for i in self.active_uav_indices if self.uavs[i].status == "FLYING"]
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
            self.alarm_managers[i].evaluate(self._build_telemetry_snapshot(uav, inside_geofence))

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

        if abs(vx) > 0.01 or abs(vy) > 0.01:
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
