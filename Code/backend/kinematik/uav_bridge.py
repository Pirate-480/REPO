# kinematik/uav_bridge.py
# mission_tasks.py ile uav_adapter.py (uav paketinin ince adaptoru)
# arasindaki TEK koprü: MissionPayload -> uav_adapter'in bekledigi request
# dict + donen latlon_rows -> MAVLink rota paketi. uav_adapter.py'nin
# kendisi bu repoya OZGU degil (vendor edilmis, upstream ile birebir), bu
# yuzden repoya ozgu adaptasyon burada tutulur — route_core_bridge.py'nin
# (eski_yol/, artik kullanilmiyor) BIREBIR ayni desenidir.
from uav_adapter import plan_uav_mission, UAVError, NoPathError  # noqa: F401
from mavlink_codec import encode_route_packet
from models import MissionPayload


def plan(mission_id: str, payload: MissionPayload, csv_path: str, formation_radius_m: float):
    """uav_adapter.plan_uav_mission'i cagirir, MAVLink rota paketini de
    hesaplayip birlikte dondurur. UAVError (ve alt sinifi NoPathError)
    cagiranin except blogona aynen yukselir."""
    request = {
        "start": payload.start.model_dump(),
        "goal": payload.goal.model_dump(),
        "waypoints": [wp.model_dump() for wp in (payload.waypoints or [])],
        "restricted_features": payload.restricted_areas or [],
        "orbit_center": payload.orbit_center.model_dump() if payload.orbit_center is not None else None,
        "orbit_radius_m": payload.orbit_radius_m,
        "formation_radius_m": formation_radius_m,
    }
    meta = plan_uav_mission(mission_id, request, csv_path)
    route_packet = encode_route_packet(meta["latlon_rows"])
    return meta, route_packet
