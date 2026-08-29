# kinematik/uav_bridge.py
# mission_tasks.py ile uav_adapter.py (uav paketinin ince adaptoru)
# arasindaki TEK koprü: MissionPayload -> uav_adapter'in bekledigi request
# dict + donen latlon_rows -> MAVLink rota paketi. uav_adapter.py'nin
# kendisi bu repoya OZGU degil (vendor edilmis, upstream ile birebir), bu
# yuzden repoya ozgu adaptasyon burada tutulur — route_core_bridge.py'nin
# (eski_yol/, artik kullanilmiyor) BIREBIR ayni desenidir.
from uav_adapter import plan_uav_mission_auto, route_cache_stats, UAVError, NoPathError  # noqa: F401
from mavlink_codec import encode_route_packet, make_display_route_rows
from models import MissionPayload


def plan(mission_id: str, payload: MissionPayload, csv_path: str, formation_envelope: dict, **extra):
    """uav_adapter.plan_uav_mission'i cagirir, MAVLink rota paketini de
    hesaplayip birlikte dondurur. UAVError (ve alt sinifi NoPathError)
    cagiranin except blogona aynen yukselir.

    formation_envelope: formation.formation_envelope()'in donusu — adapter
    bunu formasyonun HER slotunu (sadece merkez rotayi degil) araziye/zone'a
    karsi dogrulamak icin kullanir (bkz. uav_adapter.py#_validate_formation_sweep).
    extra: hold_altitude_msl / initial_heading_deg / initial_speed_mps /
    checkpoint_mode / checkpoint_capture_radius_m gibi istege bagli, canli
    yeniden-yonlendirme alanlari — verilmezse adapter kendi guvenli
    varsayilanlarina duser (bkz. uav_adapter.py#plan_uav_mission)."""
    request = {
        "start": payload.start.model_dump(),
        "goal": payload.goal.model_dump(),
        "waypoints": [wp.model_dump() for wp in (payload.waypoints or [])],
        "restricted_features": payload.restricted_areas or [],
        "orbit_center": payload.orbit_center.model_dump() if payload.orbit_center is not None else None,
        "orbit_radius_m": payload.orbit_radius_m,
        "formation_envelope": formation_envelope,
        "mission_ceiling_msl": payload.mission_ceiling_msl,
        # Taxi VE Takeoff (bkz. uav_adapter.py#_clamp_alt'in ground_hugging
        # parametresi) — normal ucus icin var olan dikey emniyet payi/irtifa-
        # katman atlaması bir yer manevrasina uygulanirsa ucak "taksi"/
        # "kalkis" sirasinda yuzlerce/binlerce metre yukselir. command_type
        # buraya SADECE bu ayrimi yapabilmek icin tasinir, baska hicbir
        # planlama karari onu okumaz.
        "command_type": payload.command_type,
        # SADECE command_type=="TAKEOFF" icin anlamli (bkz. models.py'nin
        # yorumu) — None ise plan_uav_mission tum waypoint'leri "GROUND"
        # sayar (eski tek-waypoint davranisiyla AYNI).
        "takeoff_waypoint_stages": payload.takeoff_waypoint_stages,
        "takeoff_emergency_landing": payload.takeoff_emergency_landing,
        # SADECE command_type=="LANDING" icin anlamli (bkz. models.py'nin
        # yorumu) — None ise plan_uav_mission tum ara waypoint'leri
        # "APPROACH" sayar (tek-bacaklik dogrudan inis davranisi).
        "landing_waypoint_stages": payload.landing_waypoint_stages,
        **{k: v for k, v in extra.items() if v is not None},
    }
    meta = plan_uav_mission_auto(mission_id, request, csv_path)
    # Bu WORKER surecinin (bkz. state.planning_process_pool) kendi izole
    # uav_adapter._service onbellek anlik goruntusu — ana surece geri donen
    # meta'ya ucretsiz (ek IPC/kilit YOK) biner, /debug/missions'ta bu
    # mission'in gercekten cache-hit alip almadigini gosterir (bkz.
    # mission_tasks.py'nin bunu state.mission_route_cache_stats'e tasidigi yer).
    meta["route_cache_stats"] = route_cache_stats()
    # GPLN paketi SADECE harita cizimi icindir (Cesium) — SwarmEngine'in
    # okudugu CSV ve meta TAM rota noktalariyla kalir; uzun ulke-capli
    # rotalarda encode_route_packet'in 65535 satir sinirini asmamak icin
    # esit mesafeli bir alt ornek gonderilir (bkz. mavlink_codec.py#
    # make_display_route_rows).
    display_rows, display_stride = make_display_route_rows(meta["latlon_rows"])
    meta["display_waypoints"] = len(display_rows)
    meta["display_decimation_stride"] = display_stride
    route_packet = encode_route_packet(display_rows)
    return meta, route_packet
