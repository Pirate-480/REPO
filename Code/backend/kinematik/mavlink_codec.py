# kinematik/mavlink_codec.py
# MAVLink v2 encoding + rota paketi encoding + paket-izleyici snapshot
# yakalama — main.py'den taşındı.
import math
import struct
import time
from collections import deque

from pymavlink.dialects.v20 import common as mavlink2

import state

ROUTE_PACKET_DISPLAY_MAX_POINTS = state.CONFIG.telemetry.route_packet_max_display_points


def make_display_route_rows(latlon_rows, max_points: int = ROUTE_PACKET_DISPLAY_MAX_POINTS):
    """Harita icin rota kopyasini paket sinirinin altina indir.

    Kinematik motoru, rota koridoruna kilitli kalmak icin ~20 m aralikli TAM
    latlon_rows dizisini kullanmaya devam eder (CSV degismez). GPLN v1 paketi
    ise sadece Cesium'da cizim icindir; uzun ulke-capli rotalarda encode_
    route_packet'in 65535 satir sinirini asmamasi icin esit mesafeli bir alt
    ornek gonderilir. Ilk/son nokta her zaman korunur ve cizim paketinin
    sadelemesi ucus davranisini etkilemez."""
    rows = list(latlon_rows)
    if len(rows) <= max_points:
        return rows, 1
    stride = math.ceil((len(rows) - 1) / (max_points - 1))
    display = rows[::stride]
    if display[-1] is not rows[-1]:
        display.append(rows[-1])
    return display, stride


def encode_route_packet(latlon_rows):
    """MAVLink-benzeri kompakt rota paketi: GPLN v1 + int32 lat/lon + float alt."""
    rows = list(latlon_rows)
    if len(rows) > 65535:
        raise ValueError("Rota paketi 65535 waypoint sinirini asiyor.")
    payload = bytearray(struct.pack("<4sBH", b"GPLN", 1, len(rows)))
    for row in rows:
        lat_i = int(round(float(row["latitude"]) * 1e7))
        lon_i = int(round(float(row["longitude"]) * 1e7))
        alt = float(row["altitude_msl"])
        payload.extend(struct.pack("<iif", lat_i, lon_i, alt))
    return bytes(payload)


# frontend'in mavlinkDecoder.js'i (mavlink-mappings kütüphanesinden üretilmiş
# gerçek CRC_EXTRA/alan tablolarını kullanır) ile birebir bit-uyumlu olduğu
# doğrulandı: GLOBAL_POSITION_INT (msgid 33) için pymavlink'in crc_extra'sı
# (104) ile frontend'in MSG_ID_MAGIC_NUMBER[33]'ü (104) eşleşiyor, alan
# sırası/tipleri de (time_boot_ms, lat, lon, alt, relative_alt, vx, vy, vz,
# hdg) aynı. Eskiden burada backend'in kendi uydurma "SWM" binary paketi
# gönderiliyordu (gerçek MAVLink DEĞİLDİ) — frontend'in zaten hazır olan
# gerçek MAVLink v2 çözücüsü hiç kullanılamıyordu.
_mavlink = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
_mavlink_seq = 0


def encode_swarm_mavlink_batch(swarm, include_slow_fields: bool = True) -> tuple[bytes, list[int]]:
    """Sürüdeki her UAV için bir GLOBAL_POSITION_INT çerçevesi (HER çağrıda)
    + isteğe bağlı bir SYS_STATUS ve bir BATTERY_STATUS çerçevesi üretir,
    hepsini tek bir WS mesajında ardışık olarak birleştirir (frontend'de
    MavlinkStreamParser.js#parse'ın beklediği format). sysid = i+1 —
    frontend'in useHybridEngine.js#sysidToAircraftId eşlemesiyle (orijinal
    filo dizisindeki 1-tabanlı indeks) aynı kural.

    include_slow_fields (PERFORMANCE_EVIDENCE.md §1 / ROADMAP.md A1): konum
    (GLOBAL_POSITION_INT) HER tick'te (çağıranın kare hızında, bkz. routes.py)
    gönderilir — ama pil/yakıt/rüzgar SANİYELER mertebesinde değişen yavaş
    alanlardır, HER tick'te göndermek gereksiz. False verilirse SYS_STATUS/
    BATTERY_STATUS/WIND_COV bu çağrıda HİÇ üretilmez (çağıran taraf, routes.py,
    bunu ~1Hz'de bir True yaparak seyreltir). MavlinkStreamParser.js msgid
    tabanlı dispatch yaptığından (bkz. TECHNICAL_REVIEW.md §10) ve
    DroneStateManager.js eksik mesajda "son bilinen değeri koru" deseni
    kullandığından (bkz. ingest'in hasFuel/hasBattery koruması) — frontend'te
    HİÇBİR değişiklik GEREKMEZ, eksik tick'lerde uçak son bilinen pil/yakıt/
    rüzgar değerini göstermeye devam eder.

    SYS_STATUS: pil bilgisini (uav.battery — CoordinatedUAVEngine'in HER
    tick'te gerçekten hesapladığı, 100'den başlayıp uçuş süresince azalan
    GERÇEK bir değer) taşıyan standart MAVLink mesajı — battery_remaining
    alanı (%, 0-100).
    BATTERY_STATUS: yakıt bilgisini (uav.fuel — battery'den BAĞIMSIZ, AYNI
    şekilde gerçekten azalan bir kaynak) taşır — battery_remaining alanı
    burada "yakıt tankı" anlamında kullanılıyor (id=0, tek "battery" örneği).
    Ölçülmeyen/modellenmeyen diğer alanlar (her iki mesajda da: voltaj, akım,
    CPU yükü, sıcaklık vb.) MAVLink spesifikasyonunun "bilinmiyor" sentinel
    değerleriyle (UINT16_MAX, -1) işaretlenir — sahte bir sayı UYDURULMAZ.
    WIND_COV: swarm.wind_direction_deg/wind_speed_ms'i (bkz. SwarmEngine.
    __init__ — mission başına sabit, RASTGELE üretilir, fizik denklemlerine
    HİÇ karışmaz, SADECE telemetri) taşır — SADECE gösterim amaçlı.

    Dönüş: (batch_bytes, per_aircraft_bytes) — per_aircraft_bytes, swarm.uavs
    ile AYNI sırada, her uçağın BU tick'te (include_slow_fields'e göre 1 ya da
    3 frame) kapladığı TOPLAM bayt sayısı — /debug/missions'ın Paket
    İzleyici'sinde "bu paket sabit boyutlu mu" sorusunu test edebilmek için
    (bkz. capture_swarm_packet_snapshot).
    """
    global _mavlink_seq
    now_ms = int(time.time() * 1000) & 0xFFFFFFFF
    frames = bytearray()
    per_aircraft_bytes = []

    for i, uav in enumerate(swarm.uavs):
        frame_start = len(frames)
        # GPS arızası enjekte edilmişse son sağlıklı fix gönderilir (bkz.
        # SwarmEngine.reported_latlon) — gerçek konum değil.
        lon, lat = swarm.reported_latlon(uav)
        # yaw, CoordinatedUAVEngine.update()'te AYNI atan2(dy,dx) kuralıyla
        # üretiliyor (bkz. main.py'nin fly_towards'ı) — burada tersine
        # çevirip vx/vy'yi speed*cos/sin(yaw) ile yeniden kurmak, frontend'in
        # Math.hypot(vx,vy) ile hesapladığı hız büyüklüğünün uav.speed'e
        # (m/s) tam eşit çıkmasını sağlar.
        vx_ms = uav.speed * math.cos(uav.yaw)
        vy_ms = uav.speed * math.sin(uav.yaw)
        # ÖNEMLİ: uav.yaw MATEMATİK açısı (0°=Doğu, SAAT YÖNÜNÜN TERSİNE artar —
        # atan2(dy,dx), UTM x/y üzerinde). MAVLink'in hdg alanı VE frontend'in
        # AircraftLayer.jsx'i PUSULA açısı bekler (0°=Kuzey, SAAT YÖNÜNDE artar).
        # Bu dönüşüm olmadan uçak ikonları ~90° yanlış yöne (gerçek rotanın
        # dikine) bakıyordu.
        hdg_deg = (90.0 - math.degrees(uav.yaw)) % 360.0

        _mavlink.srcSystem = i + 1
        _mavlink_seq = (_mavlink_seq + 1) & 0xFF
        _mavlink.seq = _mavlink_seq

        msg = _mavlink.global_position_int_encode(
            now_ms,
            int(round(lat * 1e7)),
            int(round(lon * 1e7)),
            int(round(float(uav.z) * 1000)),      # alt: mm
            int(round(float(uav.z) * 1000)),      # relative_alt: mm (zemin referansı ayrı taşınmıyor)
            int(round(vx_ms * 100)),               # cm/s
            int(round(vy_ms * 100)),               # cm/s
            0,                                       # vz: cm/s (dikey hız ayrı izlenmiyor)
            int(round(hdg_deg * 100)) % 36000,     # centidegree
        )
        frames.extend(msg.pack(_mavlink))

        if include_slow_fields:
            _mavlink_seq = (_mavlink_seq + 1) & 0xFF
            _mavlink.seq = _mavlink_seq
            battery_msg = _mavlink.sys_status_encode(
                0, 0, 0,           # onboard_control_sensors_present/enabled/health — hiç sensör modellenmiyor
                0,                  # load: CPU yükü — modellenmiyor
                0xFFFF,             # voltage_battery: bilinmiyor (MAVLink "unknown" sentinel'i)
                -1,                 # current_battery: bilinmiyor
                int(round(max(0.0, min(100.0, uav.battery)))),  # battery_remaining (%) — GERÇEK, uav.battery'den
                0, 0, 0, 0, 0, 0,   # drop_rate_comm/errors_* — izlenmiyor
            )
            frames.extend(battery_msg.pack(_mavlink))

            _mavlink_seq = (_mavlink_seq + 1) & 0xFF
            _mavlink.seq = _mavlink_seq
            fuel_msg = _mavlink.battery_status_encode(
                0, 0, 0,                       # id, battery_function, type — hiçbiri anlamlı şekilde modellenmiyor
                32767,                          # temperature: bilinmiyor (INT16_MAX sentinel'i)
                [0xFFFF] * 10,                  # voltages: bilinmiyor (hücre başına "yok" sentinel'i)
                -1, -1, -1,                     # current_battery/current_consumed/energy_consumed: bilinmiyor
                int(round(max(0.0, min(100.0, uav.fuel)))),  # battery_remaining (%) — GERÇEK, uav.fuel'den ("yakıt tankı")
            )
            frames.extend(fuel_msg.pack(_mavlink))

        per_aircraft_bytes.append(len(frames) - frame_start)

    if include_slow_fields:
        # Rüzgar — mission-seviyeli (belirli bir uçağa ait DEĞİL), bu yüzden
        # uçak döngüsünün DIŞINDA, batch başına BİR kez eklenir; per_aircraft_
        # bytes'ı ETKİLEMEZ (frame_start/append zaten döngü içinde tamamlandı).
        # srcSystem=0 — "belirli bir araca ait değil" kuralı.
        _mavlink.srcSystem = 0
        _mavlink_seq = (_mavlink_seq + 1) & 0xFF
        _mavlink.seq = _mavlink_seq
        wind_rad = math.radians(swarm.wind_direction_deg)
        wind_msg = _mavlink.wind_cov_encode(
            now_ms * 1000,  # time_usec
            swarm.wind_speed_ms * math.cos(wind_rad),  # wind_x (Kuzey bileşeni)
            swarm.wind_speed_ms * math.sin(wind_rad),  # wind_y (Doğu bileşeni)
            0.0,  # wind_z — dikey rüzgar modellenmiyor
            float("nan"), float("nan"), float("nan"), float("nan"), float("nan"),  # var_horiz/var_vert/wind_alt/horiz_accuracy/vert_accuracy: bilinmiyor (MAVLink float "unknown" sentinel'i)
        )
        frames.extend(wind_msg.pack(_mavlink))

    return bytes(frames), per_aircraft_bytes


def capture_swarm_packet_snapshot(
    mission_id: str, swarm, packet_bytes: int | None = None, per_aircraft_bytes: list[int] | None = None,
) -> None:
    """encode_swarm_mavlink_batch'in ürettiğiyle AYNI ANLIK değerleri
    (yeniden hesaplayarak — MAVLink baytlarını tekrar ÇÖZMEDEN) hem "ham"
    (İHA'nın o anki gerçek konum/hız/pil/yakıt alanları) hem "wireRow"
    (frontend'in mavlinkMessagesToWireRows'unun ÜRETTİĞİ İLE AYNI şekil)
    olarak saklar — kullanıcı /debug/missions sayfasında bu paketleri tek
    tek (ileri/geri) gezebilir. NOT (include_slow_fields=False tick'leri,
    bkz. ROADMAP.md A1): pil/yakıt burada HER ZAMAN uav.battery/uav.fuel'in
    O ANKİ gerçek değerini gösterir — bu tick'in WS batch'i SYS_STATUS/
    BATTERY_STATUS'u FİİLEN içermese bile (1Hz'e seyreltildi), Paket
    İzleyici'deki "ham" alan hâlâ doğru/güncel bilgi taşır, sadece "bu tam
    olarak telden geçen bayt dizisiyle bit-bit eşleşiyor" garantisi o
    tick'lerde pil/yakıt için geçerli DEĞİLDİR. packet_bytes: bu tick'te WS
    üzerinden GERÇEKTEN gönderilen MAVLink batch'inin toplam bayt boyutu
    (çağıran taraf zaten encode_swarm_mavlink_batch'i hesaplayıp gönderdiği
    için burada YENİDEN hesaplanmaz, olduğu gibi alınır) — None ise (örn.
    doğrudan test amaçlı çağrılmışsa) paket boyutu bilinmiyor sayılır.
    per_aircraft_bytes: AYNI çağrıdan gelen, swarm.uavs ile aynı sırada,
    her uçağın bu tick'te KAÇ BAYT kapladığı (MAVLink v2'nin sondaki-sıfır-
    kırpması dahil GERÇEK değer) — paket boyutunun uçak başına sabit olup
    olmadığını (sıfır-bayt kırpması yüzünden tick'ten tick'e birkaç bayt
    oynayabilir) test edebilmek için /debug/missions'ın Paket İzleyici'sinde
    gösterilir. None ise (örn. test amaçlı çağrılmışsa) "bilinmiyor" sayılır.
    """
    aircraft = []
    for i, uav in enumerate(swarm.uavs):
        # GPS arızası enjekte edilmişse son sağlıklı fix gönderilir (bkz.
        # SwarmEngine.reported_latlon) — gerçek konum değil.
        lon, lat = swarm.reported_latlon(uav)
        vx_ms = uav.speed * math.cos(uav.yaw)
        vy_ms = uav.speed * math.sin(uav.yaw)
        hdg_deg = (90.0 - math.degrees(uav.yaw)) % 360.0
        speed_kmh = math.hypot(vx_ms, vy_ms) * 3.6
        battery_pct = round(max(0.0, min(100.0, uav.battery)), 1)
        fuel_pct = round(max(0.0, min(100.0, uav.fuel)), 1)
        aircraft.append({
            "aircraftId": i + 1,
            "bytes": per_aircraft_bytes[i] if per_aircraft_bytes and i < len(per_aircraft_bytes) else None,
            # "raw" carries EVERY field this aircraft's CoordinatedUAVEngine
            # tracks this tick, not just the ones actually MAVLink-encoded —
            # the Packet Inspector is a diagnostic view, not a byte-for-byte
            # wire dump (that's what the WS bytes themselves are for), so it
            # intentionally shows more than what's on the wire (motor_rpm,
            # gps_fix, separation_min_m, attitude, fuel burn rate, etc.) to
            # answer "what is this aircraft's full simulated state right now".
            "raw": {
                "lat": round(float(lat), 7), "lon": round(float(lon), 7),
                "alt_m": round(float(uav.z), 2), "hdg_deg": round(hdg_deg, 2),
                "vx_ms": round(vx_ms, 3), "vy_ms": round(vy_ms, 3),
                "vz_ms": round(float(uav.vz_mps), 3),
                "battery_remaining_pct": battery_pct, "fuel_remaining_pct": fuel_pct,
                "fuel_rate_pct_s": round(float(uav.fuel_rate_pct_s), 5),
                "motor_rpm": round(float(uav.motor_rpm), 0),
                "gps_fix": not uav.fault_gps,
                "roll_deg": round(math.degrees(uav.roll), 3),
                "pitch_deg": round(math.degrees(uav.pitch), 3),
                "flight_path_angle_deg": round(math.degrees(uav.flight_path_angle), 3),
                "angle_of_attack_deg": round(math.degrees(uav.angle_of_attack), 3),
                "yaw_rate_deg_s": round(math.degrees(uav.yaw_rate), 3),
                "path_curvature_ahead_rad_m": round(float(uav.path_curvature_ahead), 6),
                "separation_min_m": (
                    round(float(uav.separation_min_m), 1) if uav.separation_min_m is not None else None
                ),
                "status": uav.status,
            },
            "wireRow": [
                i + 1, swarm.formation_name, round(float(lat), 7), round(float(lon), 7),
                round(float(uav.z), 2), round(hdg_deg, 2), round(speed_kmh, 2),
                fuel_pct, battery_pct,
            ],
        })
    log = state.mission_packet_log.setdefault(mission_id, deque(maxlen=state.MISSION_PACKET_LOG_MAX))
    log.append({"t": time.time(), "bytes": packet_bytes, "aircraft": aircraft})
