# kinematik/validation.py
# Mission payload doğrulaması — main.py'den taşındı.
import math

from formation import FORMATIONS

from models import COMMAND_TYPES, MissionPayload


def validate_mission_payload(payload: MissionPayload):
    if payload.formation not in FORMATIONS:
        allowed = ", ".join(sorted(FORMATIONS))
        raise ValueError(f"Gecersiz formasyon: {payload.formation}. Izin verilenler: {allowed}")
    if payload.N < 1:
        raise ValueError("N en az 1 olmali.")
    if payload.N > 200:
        raise ValueError("Prototip backend icin N en fazla 200 olmali.")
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
