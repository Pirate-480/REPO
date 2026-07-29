# kinematik/validation.py
# Mission payload doğrulaması — main.py'den taşındı.
import math

from formation import FORMATIONS

from models import COMMAND_TYPES, MissionPayload
from config import get_backend_config

_VALIDATION_LIMITS = get_backend_config().validation_limits

MAX_RESTRICTED_AREA_VERTICES = _VALIDATION_LIMITS.max_restricted_area_vertices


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
