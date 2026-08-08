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


def _resolve_takeoff_stages(payload: MissionPayload) -> list[str]:
    """payload.takeoff_waypoint_stages'i dogrular ve (gerekirse tumu "GROUND"
    varsayilarak doldurulmus) nihai listeyi dondurur — ValueError yukseltirse
    validate_mission_payload'in TAKEOFF dalindan aynen yukselir. start VE goal
    bu listede YER ALMAZ: ikisi de her zaman kendi sabit anlamini tasir
    (start=yerde, goal=seyir irtifasina ulasilan nokta) — bkz. models.py'nin
    takeoff_waypoint_stages yorumu."""
    stages = payload.takeoff_waypoint_stages
    if stages is None:
        return ["GROUND"] * len(payload.waypoints)
    if len(stages) != len(payload.waypoints):
        raise ValueError(
            "takeoff_waypoint_stages, waypoints ile ayni uzunlukta olmali "
            f"({len(stages)} != {len(payload.waypoints)})."
        )
    for i in range(1, len(stages)):
        if stages[i] == "GROUND" and stages[i - 1] == "CLIMB":
            raise ValueError(
                "takeoff_waypoint_stages once 'CLIMB' basladiktan sonra tekrar "
                "'GROUND'a donemez — ucak havalandiktan sonra yeniden yer "
                "manevrasi yapamaz."
            )
    if "GROUND" not in stages:
        raise ValueError(
            "Takeoff en az bir 'GROUND' (yer/kalkis kosusu) asamasi icermeli — "
            "asgari pist uzunlugu (MIN_TAKEOFF_DISTANCE_M) ancak yerde kat "
            "edilen bir mesafeyle dogrulanabilir."
        )
    return stages


def _resolve_landing_stages(payload: MissionPayload) -> list[str]:
    """_resolve_takeoff_stages'in TAM AYNASI (bkz. o fonksiyonun yorumu) —
    ters yonde: 'GROUND'dan sonra tekrar 'APPROACH'a donulemez (ucak yere
    indikten sonra yeniden havalanamaz), '' varsayilan HEPSI 'APPROACH'
    (tek-bacaklik dogrudan inis). start/goal bu listede YER ALMAZ: start
    HER ZAMAN havada, goal HER ZAMAN yerdedir (bkz. models.py'nin
    landing_waypoint_stages yorumu)."""
    stages = payload.landing_waypoint_stages
    if stages is None:
        return ["APPROACH"] * len(payload.waypoints)
    if len(stages) != len(payload.waypoints):
        raise ValueError(
            "landing_waypoint_stages, waypoints ile ayni uzunlukta olmali "
            f"({len(stages)} != {len(payload.waypoints)})."
        )
    for i in range(1, len(stages)):
        if stages[i] == "APPROACH" and stages[i - 1] == "GROUND":
            raise ValueError(
                "landing_waypoint_stages once 'GROUND' basladiktan sonra tekrar "
                "'APPROACH'a donemez — ucak yere indikten sonra yeniden havalanamaz."
            )
    return stages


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
    if payload.takeoff_emergency_landing and payload.command_type != "TAKEOFF":
        raise ValueError("takeoff_emergency_landing sadece command_type=='TAKEOFF' ile birlikte gonderilebilir.")
    if payload.formation_transition_altitude_m is not None and payload.command_type != "TAKEOFF":
        raise ValueError("formation_transition_altitude_m sadece command_type=='TAKEOFF' ile birlikte gonderilebilir.")
    if payload.climb_speed_mps is not None and payload.command_type != "CLIMB":
        raise ValueError("climb_speed_mps sadece command_type=='CLIMB' ile birlikte gonderilebilir.")
    if payload.landing_waypoint_stages is not None and payload.command_type != "LANDING":
        raise ValueError("landing_waypoint_stages sadece command_type=='LANDING' ile birlikte gonderilebilir.")
    if payload.command_type == "TAXI":
        # Compared PER alt_reference group, not across all points raw — this
        # function is deliberately pure/DEM-free (see the module docstring
        # above each test file that calls it), so it cannot resolve an AGL
        # point to an absolute elevation the way uav_adapter.py#_clamp_alt
        # does later with real terrain. `start` is always the aircraft's own
        # REAL current position (AGL=0 by default — see
        # useBackendTelemetryEngine.js#sendTaxi), while a drawn via-point/goal
        # can now carry an operator-configured MSL target altitude — comparing
        # those raw numbers directly (e.g. AGL 0 vs. MSL 100, both legitimately
        # "at the same real ground level") would produce a meaningless spread
        # and reject an otherwise-flat taxi path.
        points = _path_points(payload)
        for reference in ("MSL", "AGL"):
            altitudes = [p.alt for p in points if p.alt_reference == reference]
            if len(altitudes) < 2:
                continue
            spread = max(altitudes) - min(altitudes)
            if spread > TAXI_MAX_ALTITUDE_SPREAD_M:
                raise ValueError(
                    f"Taxi rotasinin ucdan uca irtifa farki ({spread:.0f}m) "
                    f"{TAXI_MAX_ALTITUDE_SPREAD_M:.0f}m'yi asamaz — taksi sabit irtifada bir yer manevrasidir."
                )
    elif payload.command_type == "TAKEOFF":
        # start = ucagin GERCEK o anki konumu (frontend artik bunu drawn bir
        # noktayla EZMEZ, bkz. useBackendTelemetryEngine.js#sendTakeoff),
        # waypoints = operatorun cizdigi dinamik sayida ara nokta (1 veya
        # daha fazla), her biri takeoff_waypoint_stages'e gore "GROUND" (hala
        # yerde/kalkis kosusu) ya da "CLIMB" (havada, bir sonraki noktaya
        # tirmanan) olarak isaretli, goal = seyir irtifasina ulasilan nokta —
        # bkz. models.py'nin takeoff_waypoint_stages yorumu ve
        # uav_adapter.py#plan_uav_mission'in bunu nasil kullandigi.
        if not payload.waypoints:
            raise ValueError(
                "Takeoff en az bir ara nokta gerektirir — start ucagin mevcut konumu, "
                "ara nokta(lar) yer/tirmanis asamalarini, goal seyir irtifasina ulasilan noktadir."
            )
        stages = _resolve_takeoff_stages(payload)
        # Asgari pist uzunlugu, TUM "GROUND" bacaklarinin (start'tan son
        # "GROUND" isaretli noktaya kadar, ardisik) TOPLAM yatay mesafesiyle
        # dogrulanir — kalkis kosusu tek bir duz bacak yerine birden fazla
        # (donuslu) parcaya bolunmus olsa bile, ucagin kalkis hizina ulasmak
        # icin kat etmesi gereken GERCEK zemin mesafesi budur.
        ground_roll_points = [payload.start]
        for point, stage in zip(payload.waypoints, stages):
            if stage != "GROUND":
                break
            ground_roll_points.append(point)
        ground_roll_m = sum(
            _haversine_distance_m(ground_roll_points[i], ground_roll_points[i + 1])
            for i in range(len(ground_roll_points) - 1)
        )
        if ground_roll_m < MIN_TAKEOFF_DISTANCE_M:
            raise ValueError(
                f"Kalkis kosu mesafesi ({ground_roll_m:.0f}m) asgari pist uzunlugundan "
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
                    f"kalkisin ulastigi irtifadan ({payload.goal.alt:.0f}m) yuksek olmali."
                )
        if payload.takeoff_emergency_landing:
            if "CLIMB" not in stages:
                raise ValueError(
                    "takeoff_emergency_landing icin en az bir 'CLIMB' asamasi gerekir — "
                    "hic havalanmamis bir ucak acil inis yapamaz."
                )
            if payload.post_takeoff_behavior is not None:
                raise ValueError(
                    "takeoff_emergency_landing, post_takeoff_behavior ile birlikte gonderilemez "
                    "— inis sonrasi ucak zaten HER komut gibi oldugu yerde durur."
                )
    elif payload.command_type == "LANDING":
        # start = ucagin GERCEK o anki (havadaki) konumu, waypoints =
        # operatorun cizdigi dinamik sayida ara nokta, her biri
        # landing_waypoint_stages'e gore "APPROACH" (hala havada) ya da
        # "GROUND" (zaten inmis) olarak isaretli, goal = inisin gerceklestigi
        # nokta — bkz. models.py'nin landing_waypoint_stages yorumu.
        # TAKEOFF'un aksine burada asgari bir yer-mesafesi dogrulamasi YOK:
        # ucak goal'da HER komut gibi zaten durur (bkz. physics.py#
        # CoordinatedUAVEngine.update'in varsayilan donma dali) — TAKEOFF'un
        # "asgari pist uzunlugu" kisiti kalkis HIZINA ulasmak icin gercek bir
        # mesafe gerektirdigi icin var; inis icin simetrik bir zorunluluk yok.
        if not payload.waypoints:
            raise ValueError(
                "Landing en az bir ara nokta gerektirir — start ucagin mevcut (havadaki) konumu, "
                "ara nokta(lar) alcalma/yer asamalarini, goal inisin gerceklestigi noktadir."
            )
        _resolve_landing_stages(payload)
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
