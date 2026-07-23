# kinematik/mission_tasks.py
# Orkestrasyon: asenkron görev planlayıcı (Faz C ve D) — main.py'den taşındı.
#
# Aktif/tek yol planlayıcı artık uav paketi (bkz. uav_bridge.py) — eski
# route_core tabanlı planlayıcı (route_adapter.py/route_core_bridge.py)
# eski_yol/ altında arşivlendi, artık BURADAN import EDİLMİYOR (bkz.
# CHANGELOG.md "uav motoru entegrasyonu" girdisi).
import threading
import time

from pyproj import Transformer

import uav_bridge
import state
from formation import formation_envelope
from mavlink_codec import encode_route_packet, make_display_route_rows
from models import MissionPayload
from physics import CoordinatedUAVEngine, SwarmEngine
from uav_adapter import UAVError
from validation import validate_mission_payload


def _build_followed_route_packet_async(mission_id: str, csv_path: str, crs,
                                        orbit_loop_start_idx: int | None,
                                        initial_yaw: float, initial_speed_mps: float) -> None:
    """Ates-et-unut: A*'nin duz-cizgi/yay smoothed rotasindan FARKLI olarak,
    gercek takipci fizigiyle (ivme/donus-yaricapi kisitlari) ucagin GERCEKTE
    nasil ucacagini onceden gosteren bir "takip izi" uretir — kendi ATILABILIR
    CoordinatedUAVEngine kopyasi uzerinde calisir, canli mission'a DOKUNMAZ
    (bkz. physics.py#predicted_followed_route_rows). Hata mission akisini
    ASLA etkilemez, sadece /plan/followed-path-bytes bos kalir."""
    try:
        preview_uav = CoordinatedUAVEngine(csv_path, orbit_loop_start_idx=orbit_loop_start_idx)
        preview_uav.yaw = initial_yaw
        preview_uav.speed = initial_speed_mps
        transformer = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
        followed_rows = preview_uav.predicted_followed_route_rows(transformer)
        if followed_rows:
            display_rows, _ = make_display_route_rows(followed_rows)
            state.mission_followed_route_packets[mission_id] = encode_route_packet(display_rows)
    except Exception as e:  # best-effort onizleme: hata mission akisini etkilemez
        print(f"[UYARI] Takip-izi onizlemesi uretilmedi ({mission_id}): {e}")


def plan_mission_task(mission_id: str, payload: MissionPayload):
    with state.planning_lock:
        try:
            validate_mission_payload(payload)
            state.mission_statuses[mission_id] = "BUILDING_ENVIRONMENT"

            # Göreve özel dosya yolları — hepsi missions/{id}/ altında toplanır.
            mission_dir = state.PROJECT_ROOT / "kinematik" / "missions" / mission_id
            mission_dir.mkdir(parents=True, exist_ok=True)
            csv_path = str(mission_dir / "path.csv")

            # envelope, formation.py'deki TÜM slot ofsetlerini (sadece
            # bounding radius değil) taşır — uav_adapter artık her slotu
            # (yalnız merkez rotayı değil) arazi/zone'a karşı ayrıca
            # doğruluyor (bkz. uav_adapter.py#_validate_formation_sweep),
            # bu da geniş formasyonların dar dönüşte dış kanadın araziye/
            # zone'a girmesini merkez-rota-güvenli göründüğü halde
            # yakalıyor. z bileşeni hep 0.0 — yatay güvenlik tamponu
            # (zone inflate) DİKEY clearance_margin'e değil buraya eklenir.
            envelope = formation_envelope(payload.formation, payload.N, 15.0)

            state.mission_statuses[mission_id] = "PLANNING_GLOBAL_PATH"
            # initial_heading_deg/initial_speed_mps/hold_altitude_msl SADECE
            # canli yeniden yonlendirmede (frontend zaten ucan bir aracin
            # rotasini degistiriyorsa) doldurulur — bkz. models.py'nin bu
            # alanlardaki yorumu. uav_bridge.plan **extra ile None olanlari
            # otomatik eler, bu yuzden burada kosulsuz gecirilebilir.
            meta, route_packet = uav_bridge.plan(
                mission_id, payload, csv_path, envelope,
                initial_heading_deg=payload.initial_heading_deg,
                initial_speed_mps=payload.initial_speed_mps,
                hold_altitude_msl=payload.hold_altitude_msl,
                checkpoint_mode=payload.checkpoint_mode,
                checkpoint_capture_radius_m=payload.checkpoint_capture_radius_m,
                center_formation_on_route=payload.center_formation_on_route,
            )
            state.mission_route_packets[mission_id] = route_packet
            state.active_missions[mission_id] = SwarmEngine(
                csv_path,
                N=payload.N,
                formation_name=payload.formation,
                d=15.0,
                crs=meta["dst_crs"],
                orbit_loop_start_idx=meta.get("orbit_loop_start_idx"),
                restricted_geometry=meta.get("restricted_geometry"),
                initial_heading_deg=payload.initial_heading_deg,
                initial_speed_mps=payload.initial_speed_mps,
                center_formation_on_route=payload.center_formation_on_route,
                max_altitude_m=payload.mission_ceiling_msl,
            )
            state.mission_statuses[mission_id] = "READY"
            state.mission_completed_at[mission_id] = time.time()
            # Öksüz saati READY anında başlar — istemci hiç bağlanmazsa
            # (örn. sekme planlama sırasında kapandıysa) mission grace süresi
            # sonunda temizlenir; normal akışta ilk WS bağlantısı bu damgayı
            # hemen siler (bkz. routes.py#_ws_client_attached).
            state.mission_orphaned_at[mission_id] = time.time()
            leader = state.active_missions[mission_id].center_uav
            threading.Thread(
                target=_build_followed_route_packet_async,
                args=(mission_id, csv_path, meta["dst_crs"], meta.get("orbit_loop_start_idx"),
                      leader.yaw, leader.speed),
                name=f"followed-route-{mission_id}",
                daemon=True,
            ).start()
            print(
                f"[BASARILI] Gorev {mission_id} planlandi: "
                f"{meta.get('waypoints')} waypoint, packet={len(route_packet)} byte."
            )

        except UAVError as e:
            # uav paketinin hata mesaji duz string (e.details gibi yapili
            # ornek-nokta bilgisi YOK) — bu yuzden mission_failure_geometry
            # BURADA doldurulmaz (eski fast_create_path.NoSafeRawPathError
            # dalinin yaptigi gibi); /debug/missions'in hata-noktasi
            # gorsellestirmesi bu akista bos kalir, bilinen/kabul edilen kayip.
            state.mission_statuses[mission_id] = f"FAILED: {e}"
            state.mission_completed_at[mission_id] = time.time()
            print(f"[HATA] Gorev planlama basarisiz (uav): {e}")
        except Exception as e:
            state.mission_statuses[mission_id] = f"FAILED: {str(e)}"
            state.mission_completed_at[mission_id] = time.time()
            print(f"[HATA] Görev planlama yarıda kaldı: {e}")
