# kinematik/models.py
# API veri modelleri (Frontend Sözleşmesi) — main.py'den taşındı.
from typing import List, Optional, Dict, Any, Literal
from pydantic import BaseModel, Field

from config import get_backend_config

_VALIDATION_LIMITS = get_backend_config().validation_limits

# Timeline swim-lane komut turleri (bkz. MissionPayload.command_type,
# state.py#record_command) — backend'in gercekten calistirdigi bes ucus
# komutu ve mevcut mission uzerindeki REFORM islemi. PROJECT-UAV spec'inin
# diger alti turu (Taxi/Takeoff/Climb/Immediate Dive/Join/Leave Swarm) bu
# backend'de hicbir fizik/durum karsiligi olmadigi icin burada yoktur;
# frontend bunlari "Phase 2" olarak devre disi gosterir.
COMMAND_TYPES = ("GOTO_POINT", "GOTO_TARGET", "RTB", "LOITER", "FOLLOW_ROUTE", "REFORM")


class GeoPoint(BaseModel):
    lat: float
    lon: float
    alt: float
    # "MSL" (varsayilan, geriye donuk uyumlu — alt dogrudan mutlak deger
    # sayilir) ya da "AGL" (alt bu noktanin zemininden itibaren bir yukseklik
    # sayilir — uav_adapter.py#_clamp_alt backend'in KENDI terrain modeliyle
    # cozer, boylece frontend'in ayri Cesium terrain kaynagiyla olasi datum
    # uyusmazligi hic devreye girmez). "Ucaklar zeminde/alcaktayken daha
    # dogru hesap" istegi icin — bkz. o hesabin zaten yaptigi guvenlik
    # clamp'i (zemin+clearance altina asla inmez) AGL icin de aynen gecerli.
    alt_reference: Literal["MSL", "AGL"] = "MSL"


class MissionPayload(BaseModel):
    start: GeoPoint
    goal: GeoPoint
    formation: str = "V"
    N: int = 5
    restricted_areas: Optional[List[Dict[str, Any]]] = Field(
        default=None, max_length=_VALIDATION_LIMITS.max_restricted_areas_per_request
    )
    # Kullanıcının haritada çizdiği çok noktalı rotanın start/goal ARASINDAKİ ara
    # noktaları (sırayla ziyaret edilir) — bkz. _plan_chained_path. None/boş ise
    # eskisi gibi start->goal arası backend'in kendi roadmap'i doğrudan planlar.
    waypoints: Optional[List[GeoPoint]] = Field(
        default=None, max_length=_VALIDATION_LIMITS.max_waypoints_per_request
    )
    # "Çember At" komutu — verilirse `goal` çemberin KENAR (yaklaşım) noktası
    # sayılır: sürü önce oraya normal rota/kaçınmayla gider, vardığında YENİ
    # bir komut verilene kadar bu merkez etrafında sonsuza dek döner (bkz.
    # _run_global_planner_in_process'in dairesel kuyruk eklemesi,
    # CoordinatedUAVEngine.orbit_loop_start_idx).
    orbit_center: Optional[GeoPoint] = None
    orbit_radius_m: Optional[float] = None
    # Canli yeniden yonlendirme (zaten ucan bir aracin rotasini degistirme) —
    # verilirse uav_adapter.py'nin ilk bacaginin r_min-uyumlu bir donusle
    # baslamasini saglar, aksi halde start'tan itibaren ~180 derecelik
    # imkansiz bir donus secilebilir (bkz. uav_adapter.py#plan_uav_mission).
    # Frontend SADECE lider zaten canli/ucan bir aracin yeniden yonlendirmesiyse
    # doldurur (bkz. useBackendTelemetryEngine.js#dispatchToBackend).
    initial_heading_deg: Optional[float] = None
    initial_speed_mps: Optional[float] = None
    # Canli yeniden yonlendirmede mevcut MSL irtifasini once korumayi dener;
    # guvenli degilse (terrain/zone), reddetmek yerine guvenli rota irtifasina
    # yumusak bir tirmanis gecisi ekler (bkz. uav_adapter.py#plan_uav_mission).
    hold_altitude_msl: Optional[float] = None
    # Checkpoint (ara nokta) yumusatma ayarlari. Frontend'in route editoru
    # PASS_THROUGH ve capture radius degerini acikca gonderebilir; eski
    # istemciler icin None adapter'in guvenli varsayilanlarini (PASS_THROUGH,
    # 250.0 m) korur.
    checkpoint_mode: Optional[str] = None
    checkpoint_capture_radius_m: Optional[float] = None
    # Formasyon merkezini (lider yerine) rota eksenine ankore eder — canli
    # split/redirect senaryolarinda anlamli, su an frontend'de bir kontrolu yok.
    center_formation_on_route: bool = False
    # Mission basjnamadan once verilebilen MSL tavani — verilirse SwarmEngine
    # bu mission'a ozel alarms.AltitudeLimitRule esigini DEGISTIRIR (diger tum
    # kurallar varsayilan haliyle korunur). None ise alarms/config.py#
    # DEFAULT_MAX_ALTITUDE_M kullanilmaya devam eder.
    mission_ceiling_msl: Optional[float] = Field(
        default=None, gt=0, allow_inf_nan=False
    )
    # Timeline swim-lane goruntusu (bkz. state.py#record_command) icin — bu
    # /plan cagrisinin HANGI kullanici komutundan geldigini frontend zaten
    # biliyor (Go to Point mi, Go to Target mi, RTB mi...), backend bunu
    # sadece start/goal/orbit_center'dan GUVENILIR sekilde ayirt edemez (ucu
    # ayni: bir goal koordinati). Verilmezse routes.py#api_plan kendi
    # geometriye-dayali tahminine duser (orbit_center varsa LOITER, waypoints
    # varsa FOLLOW_ROUTE, aksi halde GOTO_POINT).
    command_type: Optional[str] = None
    # Stable frontend fleet identifiers in the exact order used to assign
    # mission-local MAVLink sysids (1..N).  Older clients may omit this; the
    # backend then falls back to the mission-local ids.  Persisting the mapping
    # lets a refreshed or separately connected browser reconstruct the same
    # aircraft identities from authoritative mission state.
    client_aircraft_ids: Optional[List[int | str]] = Field(
        default=None, max_length=_VALIDATION_LIMITS.max_client_aircraft_ids
    )


class ReformPayload(BaseModel):
    """Bir mission'da kalan 1-tabanli UAV numaralarini yeniden formasyona al
    (bkz. routes.py#api_reform_remaining, physics.py#SwarmEngine.reform_remaining)."""
    aircraft_ids: List[int]
    formation: str
