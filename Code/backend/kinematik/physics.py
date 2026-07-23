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

from formation import FORMATIONS, rotate_offset, formation_bounding_radius
from alarms import AlarmManager, TelemetrySnapshot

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


def compute_risk_score(battery_pct: float, fuel_pct: float) -> float:
    """0-100 risk skoru — battery/fuel ikisinden HANGİSİ eşiğe daha yakınsa
    (oranca) onu esas alır. Eski (silinmiş) frontend SIM'inin
    computeFuelBatteryRisk'iyle BİREBİR AYNI formül — artık istemci tarafında
    DEĞİL, burada, backend'in GERÇEK battery/fuel değerleriyle hesaplanıyor.
    """
    fuel_ratio = max(0.0, (LOW_FUEL_THRESHOLD_PCT - fuel_pct) / LOW_FUEL_THRESHOLD_PCT)
    battery_ratio = max(0.0, (LOW_BATTERY_RISK_THRESHOLD_PCT - battery_pct) / LOW_BATTERY_RISK_THRESHOLD_PCT)
    return round(min(100.0, max(fuel_ratio, battery_ratio) * 100.0), 1)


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
    def __init__(self, utm_csv_path: str, orbit_loop_start_idx: int | None = None):
        self.df_utm = pd.read_csv(utm_csv_path)
        self.total_points = len(self.df_utm)
        self.orbit_loop_start_idx = orbit_loop_start_idx

        self.x = self.df_utm.iloc[0]['x']
        self.y = self.df_utm.iloc[0]['y']
        self.z = self.df_utm.iloc[0]['z']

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

        # Bu uçağın en son BAŞARIYLA güncellendiği an (time.monotonic()) —
        # alarms/rules.py#ConnectionLostRule'un CONNECTION_LOST alarmı için
        # "son telemetriden bu yana geçen süre"yi hesaplamakta kullanılır
        # (bkz. SwarmEngine.update()/_fly_towards()'daki güncelleme).
        self.last_ok_update_ts = time.monotonic()

    def update(self, dt: float):
        self.last_ok_update_ts = time.monotonic()
        if self.status != "FLYING":
            self.speed = 0.0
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

        target_x = self.df_utm.iloc[self.current_idx]['x']
        target_y = self.df_utm.iloc[self.current_idx]['y']
        target_z = self.df_utm.iloc[self.current_idx]['z']

        dx = target_x - self.x
        dy = target_y - self.y
        dz = target_z - self.z
        distance = math.sqrt(dx**2 + dy**2 + dz**2)

        if distance < self.look_ahead_distance:
            self.current_idx += 1
            return

        # 1. Coordinated Turn Speed Limit based on turn rate
        # V_safe = g * tan(roll_max) / |yaw_rate|
        if abs(self.yaw_rate) > 0.01:
            v_safe = (self.g * math.tan(self.roll_max)) / abs(self.yaw_rate)
            V_target = min(self.V_max, max(5.0, v_safe))
        else:
            V_target = self.V_max

        # 2. Smooth Acceleration/Deceleration (max_accel = 4.0 m/s^2)
        max_accel = 4.0
        dv = V_target - self.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            self.speed += math.copysign(accel_step, dv)
        else:
            self.speed = V_target

        vx = (dx / distance) * self.speed
        vy = (dy / distance) * self.speed
        vz = (dz / distance) * self.speed

        actual_gamma = math.asin(vz / self.speed) if self.speed > 0 else 0.0
        if abs(actual_gamma) > self.gamma_max:
            actual_gamma = math.copysign(self.gamma_max, actual_gamma)
            vz = self.speed * math.sin(actual_gamma)
            v_xy_mag = self.speed * math.cos(actual_gamma)
            old_v_xy_mag = math.sqrt(vx**2 + vy**2)
            if old_v_xy_mag > 0:
                vx = (vx / old_v_xy_mag) * v_xy_mag
                vy = (vy / old_v_xy_mag) * v_xy_mag

        self.x += vx * dt
        self.y += vy * dt
        self.z += vz * dt
        self.battery = max(0.0, self.battery - BATTERY_DRAIN_PER_SECOND * dt)
        self.fuel = max(0.0, self.fuel - BATTERY_DRAIN_PER_SECOND * dt)

        if math.fabs(vx) > 0.01 or math.fabs(vy) > 0.01:
            old_yaw = self.yaw
            self.yaw = math.atan2(vy, vx)
            self.yaw_rate = (self.yaw - old_yaw) / dt

            calculated_roll = math.atan2(self.yaw_rate * self.speed, self.g)
            self.roll = max(-self.roll_max, min(self.roll_max, calculated_roll))

        self.pitch = actual_gamma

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
            xs = self.df_utm['x'].to_numpy()
            ys = self.df_utm['y'].to_numpy()
            horizontal_length = float(np.sum(np.hypot(np.diff(xs), np.diff(ys)))) if self.total_points > 1 else 0.0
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
    ):
        self.N = N
        self.d = d
        # V/echelon gibi "lideri referans alan" standart formasyonlar, aksi
        # halde tum grubun geometrik merkezini rota ekseninin bir tarafina
        # tasir — canli split/redirect'te cizilen rota grubun ORTASINDAN
        # gecmeli (bkz. set_formation).
        self.center_formation_on_route = center_formation_on_route
        # Kullanıcının bu mission için çizdiği yasak bölge(ler) — terrain'in
        # dst_crs'ine (yani self.uavs[i].x/y ile AYNI UTM izdüşümüne) zaten
        # reprojekte edilmiş bir shapely geometrisi (bkz.
        # _run_global_planner_in_process'in meta["restricted_geometry"]'si).
        # None ise (bölge çizilmemiş) GEOFENCE_BREACH hiçbir zaman tetiklenmez.
        self.restricted_geometry = restricted_geometry
        # Her uçak için AYRI bir AlarmManager — alarm durumu (aktif/pasif,
        # id, timestamp) uçaklar arasında KARIŞMAZ (bkz. alarms/manager.py).
        self.alarm_managers = [AlarmManager() for _ in range(N)]
        # SADECE lider (center_uav) döngüyü bilir — takipçiler kendi
        # .update()'lerini hiç çağırmaz (bkz. CoordinatedUAVEngine'in dosya
        # başı yorumu), o yüzden onlara orbit_loop_start_idx VERİLMEZ.
        self.center_uav = CoordinatedUAVEngine(utm_csv_path, orbit_loop_start_idx=orbit_loop_start_idx)
        self.uavs = [CoordinatedUAVEngine(utm_csv_path) for _ in range(N)]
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
        self.set_formation(formation_name)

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
        self.max_offset = formation_bounding_radius(formation_name, len(indices), self.d)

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

    def update(self, dt: float):
        if self.center_uav.status != "FLYING":
            return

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
        except Exception as e:
            print(f"[HATA] Lider UAV güncellemesi başarısız — SADECE bu uçak durduruldu: {e}")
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
                self._fly_towards(self.uavs[i], target_x, target_y, target_z, dt, ff_vx, ff_vy)
            except Exception as e:
                print(f"[HATA] Takipçi UAV #{i} güncellemesi başarısız — SADECE bu uçak durduruldu: {e}")
                # status="ERROR" — alarms/rules.py#MotorFailureRule'un GERÇEK
                # bir arızayı (uydurma değil) MOTOR_FAILURE alarmı olarak
                # görebilmesi için (bkz. _evaluate_alarms/telemetry adapter).
                self.uavs[i].status = "ERROR"

        # Bu tick'te güncellenmiş TÜM uçakların telemetrisi üzerinden alarm
        # kurallarını değerlendir — bkz. dosya başı "alarms" paket yorumu.
        self._evaluate_alarms()

    def _build_telemetry_snapshot(self, uav, inside_geofence: bool) -> TelemetrySnapshot:
        """Bir CoordinatedUAVEngine'in o anki durumunu, alarms paketinin
        anlayacağı jenerik TelemetrySnapshot şekline çevirir — bu METOD
        (alarms paketinin KENDİSİ DEĞİL) bu projenin simülasyonuna özel
        "adapter"dır; ileride gerçek İHA telemetrisi entegre edilirse SADECE
        burada (veya onun için yazılacak eşdeğer bir adapter'da) değişiklik
        gerekir, alarms/rules.py ve alarms/manager.py'ye DOKUNULMAZ.

        gps_fix ve motor_rpm için bu simülasyonda GERÇEK bir sinyal
        modellenmiyor — sahte alarm üretmemek için hep "sağlıklı" (gps_fix=
        True, motor_rpm=None → MotorFailureRule bu alanı atlar) varsayılır;
        gerçek telemetri bu alanları doldurduğunda ilgili kurallar kendiliğinden
        devreye girer.

        inside_geofence: ARTIK burada HESAPLANMIYOR — çağıran taraf
        (_evaluate_alarms) TÜM filo için TEK bir vektörize sorguyla
        (bkz. _geofence_mask) önceden hesaplayıp geçiriyor (ROADMAP.md A3).
        """
        return TelemetrySnapshot(
            battery_pct=uav.battery,
            gps_fix=True,
            speed_mps=uav.speed,
            altitude_m=uav.z,
            motor_rpm=None,
            motor_status="FAILED" if uav.status == "ERROR" else "OK",
            is_flying=uav.status == "FLYING",
            seconds_since_last_update=time.monotonic() - uav.last_ok_update_ts,
            inside_geofence=inside_geofence,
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
            fuel_seconds_remaining = uav.fuel / BATTERY_DRAIN_PER_SECOND if uav.fuel > 0 else 0.0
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
            xs = self.center_uav.df_utm['x'].to_numpy()
            ys = self.center_uav.df_utm['y'].to_numpy()
            zs = self.center_uav.df_utm['z'].to_numpy()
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
            uav.battery = max(0.0, uav.battery - BATTERY_DRAIN_PER_SECOND * dt)
            uav.fuel = max(0.0, uav.fuel - BATTERY_DRAIN_PER_SECOND * dt)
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
        uav.battery = max(0.0, uav.battery - BATTERY_DRAIN_PER_SECOND * dt)
        uav.fuel = max(0.0, uav.fuel - BATTERY_DRAIN_PER_SECOND * dt)

        if abs(vx) > 0.01 or abs(vy) > 0.01:
            uav.yaw = math.atan2(vy, vx)
            uav.pitch = math.asin(vz / uav.speed) if uav.speed > 0 else 0.0
            uav.roll = 0.0

    def telemetry_rows(self):
        rows = []
        for i, uav in enumerate(self.uavs):
            lon, lat = self.geo_transformer.transform(float(uav.x), float(uav.y))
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
