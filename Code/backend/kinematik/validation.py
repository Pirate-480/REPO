# kinematik/validation.py
# Mission payload doğrulaması — main.py'den taşındı.
import math

from formation import FORMATIONS
from physics import MIN_TAKEOFF_DISTANCE_M

from models import COMMAND_TYPES, MissionPayload
from config import get_backend_config

_VALIDATION_LIMITS = get_backend_config().validation_limits

MAX_RESTRICTED_AREA_VERTICES = _VALIDATION_LIMITS.max_restricted_area_vertices

# Taxi (bkz. physics.py#TAXI_MAX_SPEED_MPS) — bir taksi rotasinin uctan uca
# irtifa farki bu payi asarsa reddedilir: taksi TANIM GEREGI yerde, sabit
# irtifada bir manevradir, kucuk GPS/DEM gurultusu payi disinda bir
# yukseklik degisimi operator hatasini (yanlislikla Climb/Takeoff cizmek)
# isaret eder.
TAXI_MAX_ALTITUDE_SPREAD_M = 10.0
# Climb (bkz. spec'in "Feasibility... Required climb angle" istegi) —
# CoordinatedUAVEngine.gamma_max (physics.py) ile AYNI 15° ucus yolu acisi
# tavani; backend bu acinin USTUNDE bir tirmanis TALEP EDEN bir Climb
# komutunu SESSIZCE kirpmak yerine ACIKCA reddeder.
CLIMB_MAX_GAMMA_DEG = 15.0


def _haversine_distance_m(a, b) -> float:
    """İki GeoPoint arasi buyuk daire (great-circle) mesafesi (metre) —
    bu noktada henuz UTM izdusumu YAPILMAMIS (bkz. uav_bridge.plan'in
    projeksiyonu ASIL planlamadan hemen once yaptigi), taxi/takeoff/climb
    dogrulamasi HAM lat/lon uzerinde calisir."""
    earth_radius_m = 6_371_000.0
    lat1, lat2 = math.radians(a.lat), math.radians(b.lat)
    dlat = math.radians(b.lat - a.lat)
    dlon = math.radians(b.lon - a.lon)
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * earth_radius_m * math.asin(min(1.0, math.sqrt(h)))


def _path_points(payload: MissionPayload) -> list:
    return [payload.start, *(payload.waypoints or []), payload.goal]


def _count_coordinate_vertices(value) -> int:
    count = 0
    pending = [value]
    while pending:
        current = pending.pop()
        if not isinstance(current, list):
            continue
        if len(current) >= 2 and all(isinstance(item, (int, float)) for item in current[:2]):
            count += 1
            if count > MAX_RESTRICTED_AREA_VERTICES:
                return count
        else:
            pending.extend(current)
    return count


def validate_mission_payload(payload: MissionPayload):
    if payload.formation not in FORMATIONS:
        allowed = ", ".join(sorted(FORMATIONS))
        raise ValueError(f"Gecersiz formasyon: {payload.formation}. Izin verilenler: {allowed}")
    if payload.N < 1:
        raise ValueError("N en az 1 olmali.")
    if payload.N > _VALIDATION_LIMITS.max_fleet_size:
        raise ValueError(
            f"Prototip backend icin N en fazla {_VALIDATION_LIMITS.max_fleet_size} olmali."
        )
    if payload.client_aircraft_ids is not None:
        if len(payload.client_aircraft_ids) != payload.N:
            raise ValueError("client_aircraft_ids uzunlugu N ile ayni olmali.")
        normalized_ids = [str(value) for value in payload.client_aircraft_ids]
        if any(not value or len(value) > 128 for value in normalized_ids):
            raise ValueError("client_aircraft_ids bos olamaz ve her kimlik en fazla 128 karakter olabilir.")
        if len(set(normalized_ids)) != len(normalized_ids):
            raise ValueError("client_aircraft_ids benzersiz olmali.")
    named_points = [("baslangic", payload.start), ("hedef", payload.goal)]
    named_points += [(f"ara nokta {i + 1}", wp) for i, wp in enumerate(payload.waypoints or [])]
    if payload.orbit_center is not None:
        named_points.append(("cember merkezi", payload.orbit_center))
        if payload.orbit_radius_m is None or not math.isfinite(payload.orbit_radius_m) or payload.orbit_radius_m <= 0:
            raise ValueError("Cember yaricapi (orbit_radius_m) pozitif ve sonlu bir sayi olmali.")
    for label, point in named_points:
        if not (-90 <= point.lat <= 90 and -180 <= point.lon <= 180):
            raise ValueError(f"{label} koordinati gecersiz lat/lon araliginda.")
        if not math.isfinite(point.alt):
            raise ValueError(f"{label} irtifasi sonlu bir sayi olmali.")
    if payload.mission_ceiling_msl is not None:
        if not math.isfinite(payload.mission_ceiling_msl) or payload.mission_ceiling_msl <= 0:
            raise ValueError("Gorev irtifa tavani (mission_ceiling_msl) pozitif ve sonlu bir sayi olmali.")
    if payload.command_type is not None and payload.command_type not in COMMAND_TYPES:
        allowed = ", ".join(COMMAND_TYPES)
        raise ValueError(f"Gecersiz command_type: {payload.command_type}. Izin verilenler: {allowed}")
    if payload.post_takeoff_behavior is not None and payload.command_type != "TAKEOFF":
        raise ValueError("post_takeoff_behavior sadece command_type=='TAKEOFF' ile birlikte gonderilebilir.")
    if payload.command_type == "TAXI":
        altitudes = [point.alt for point in _path_points(payload)]
        spread = max(altitudes) - min(altitudes)
        if spread > TAXI_MAX_ALTITUDE_SPREAD_M:
            raise ValueError(
                f"Taxi rotasinin ucdan uca irtifa farki ({spread:.0f}m) "
                f"{TAXI_MAX_ALTITUDE_SPREAD_M:.0f}m'yi asamaz — taksi sabit irtifada bir yer manevrasidir."
            )
    elif payload.command_type == "TAKEOFF":
        # start = ucagin GERCEK o anki konumu (frontend artik bunu drawn bir
        # noktayla EZMEZ, bkz. useBackendTelemetryEngine.js#sendTakeoff),
        # tek waypoint = liftoff (tekerlek kesme) noktasi, goal = seyir
        # irtifasina ulasilan nokta — 3 nokta, TAM OLARAK bir ara nokta.
        if not payload.waypoints or len(payload.waypoints) != 1:
            raise ValueError(
                "Takeoff tam olarak bir ara nokta gerektirir — start ucagin mevcut konumu, "
                "ara nokta kalkis (liftoff) noktasi, goal seyir irtifasina ulasilan noktadir."
            )
        liftoff_point = payload.waypoints[0]
        distance_m = _haversine_distance_m(payload.start, liftoff_point)
        if distance_m < MIN_TAKEOFF_DISTANCE_M:
            raise ValueError(
                f"Kalkis kosu mesafesi ({distance_m:.0f}m) asgari pist uzunlugundan "
                f"({MIN_TAKEOFF_DISTANCE_M:.0f}m) kisa."
            )
        if payload.post_takeoff_behavior == "CLIMB_THEN_LOITER":
            if payload.post_takeoff_cruise_altitude_m is None:
                raise ValueError(
                    "post_takeoff_behavior=='CLIMB_THEN_LOITER' icin post_takeoff_cruise_altitude_m zorunlu."
                )
            if payload.post_takeoff_cruise_altitude_m <= payload.goal.alt:
                raise ValueError(
                    f"post_takeoff_cruise_altitude_m ({payload.post_takeoff_cruise_altitude_m:.0f}m) "
                    f"kalkis (liftoff) irtifasindan ({payload.goal.alt:.0f}m) yuksek olmali."
                )
    elif payload.command_type == "CLIMB":
        points = _path_points(payload)
        horizontal_m = sum(
            _haversine_distance_m(points[i], points[i + 1]) for i in range(len(points) - 1)
        )
        altitude_delta_m = payload.goal.alt - payload.start.alt
        if horizontal_m <= 0:
            raise ValueError("Climb rotasi sifir olmayan bir yatay mesafe icermeli.")
        required_gamma_deg = math.degrees(math.atan2(altitude_delta_m, horizontal_m))
        if abs(required_gamma_deg) > CLIMB_MAX_GAMMA_DEG:
            raise ValueError(
                f"Bu Climb komutu {required_gamma_deg:.1f}° gerektirir, "
                f"izin verilen azami tirmanis/alcalis acisi {CLIMB_MAX_GAMMA_DEG:.0f}°'dir "
                f"— irtifa hedefini dusurun ya da yatay mesafeyi artirin."
            )
    restricted_vertex_count = 0
    for feature in payload.restricted_areas or []:
        geometry = feature.get("geometry")
        if not isinstance(geometry, dict):
            raise ValueError("Yasak bolge geometry alani bir nesne olmali.")
        if geometry.get("type") != "Polygon":
            raise ValueError("Yasak bolge geometry turu Polygon olmali.")
        coordinates = geometry.get("coordinates") or []
        restricted_vertex_count += _count_coordinate_vertices(coordinates)
    if restricted_vertex_count > MAX_RESTRICTED_AREA_VERTICES:
        raise ValueError(
            f"Yasak bolge geometrisi en fazla {MAX_RESTRICTED_AREA_VERTICES} nokta icerebilir."
        )
