# kinematik/mission_tasks.py
# Orkestrasyon: asenkron görev planlayıcı (Faz C ve D) — main.py'den taşındı.
#
# Aktif/tek yol planlayıcı artık uav paketi (bkz. uav_bridge.py) — eski
# route_core tabanlı planlayıcı (route_adapter.py/route_core_bridge.py)
# eski_yol/ altında arşivlendi, artık BURADAN import EDİLMİYOR (bkz.
# CHANGELOG.md "uav motoru entegrasyonu" girdisi).
import time

import uav_bridge
import state
from formation import formation_envelope
from models import MissionPayload
from physics import SwarmEngine
from uav_adapter import UAVError
from validation import validate_mission_payload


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
            meta, route_packet = uav_bridge.plan(mission_id, payload, csv_path, envelope)
            state.mission_route_packets[mission_id] = route_packet
            state.active_missions[mission_id] = SwarmEngine(
                csv_path,
                N=payload.N,
                formation_name=payload.formation,
                d=15.0,
                crs=meta["dst_crs"],
                orbit_loop_start_idx=meta.get("orbit_loop_start_idx"),
                restricted_geometry=meta.get("restricted_geometry"),
            )
            state.mission_statuses[mission_id] = "READY"
            state.mission_completed_at[mission_id] = time.time()
            # Öksüz saati READY anında başlar — istemci hiç bağlanmazsa
            # (örn. sekme planlama sırasında kapandıysa) mission grace süresi
            # sonunda temizlenir; normal akışta ilk WS bağlantısı bu damgayı
            # hemen siler (bkz. routes.py#_ws_client_attached).
            state.mission_orphaned_at[mission_id] = time.time()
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
