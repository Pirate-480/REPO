# kinematik/models.py
# API veri modelleri (Frontend Sözleşmesi) — main.py'den taşındı.
from typing import List, Optional, Dict, Any, Literal
from pydantic import BaseModel, Field

from config import get_backend_config

_VALIDATION_LIMITS = get_backend_config().validation_limits

# Timeline swim-lane komut turleri (bkz. MissionPayload.command_type,
# state.py#record_command) — backend'in gercekten calistirdigi ucus
# komutlari ve mevcut mission uzerinde calisan REFORM/IMMEDIATE_DIVE/
# LEAVE_SWARM/JOIN_SWARM islemleri. TAXI/TAKEOFF/CLIMB, GOTO_POINT/
# FOLLOW_ROUTE ile AYNI /plan(MissionPayload) yolunu kullanir — start/
# goal/waypoints rotayi, command_type ise validate_mission_payload'in
# komuta-ozgu dogrulamasini (taxi duz irtifa, takeoff pist uzunlugu,
# climb acisi fizibilite) ve mission_tasks.py'nin SwarmEngine fizik
# ayarini (bkz. physics.py#TAXI_MAX_SPEED_MPS) tetikler. LEAVE_SWARM/
# JOIN_SWARM ise IMMEDIATE_DIVE/REFORM gibi MissionPayload UZERINDEN
# DEGIL, kendi LeaveSwarmPayload/JoinSwarmPayload'i ve
# /plan/leave|join/{mission_id} uzerinden calisir — bkz.
# docs/MISSION_COMMAND_CONTRACT.md.
COMMAND_TYPES = (
    # GOTO_MARKER: reuses GOTO_POINT's execution semantics exactly (see
    # uav_adapter.py — neither GOTO_POINT nor GOTO_TARGET is ever branched on
    # there; both are just start/goal planning, differentiated only for
    # Timeline swim-lane display and validation/flight_state bookkeeping).
    # GOTO_MARKER is the same: a plain goal coordinate picked from a map
    # marker instead of typed/drawn fresh.
    "GOTO_POINT", "GOTO_TARGET", "GOTO_MARKER", "RTB", "LOITER", "FOLLOW_ROUTE",
    "REFORM", "IMMEDIATE_DIVE", "LEAVE_SWARM", "JOIN_SWARM",
    "TAXI", "TAKEOFF", "CLIMB", "LANDING",
)

# Post-takeoff behavior catalog — the AUTHORITATIVE, single source of truth
# for what MissionPayload.post_takeoff_behavior below accepts (values must
# match that field's Literal — pydantic's Literal can't be built FROM this
# tuple at class-definition time without extra machinery, so the two are
# kept in sync by hand, same as this file's own COMMAND_TYPES/validation.py
# split and CLIMB_MAX_GAMMA_DEG's cross-referenced duplication between
# validation.py and the frontend's ClimbAltitudeModal.jsx).
#
# Previously this catalog (value/label/hint/whether a cruise altitude is
# required) was hardcoded a SECOND time in the frontend
# (TakeoffBehaviorModal.jsx's own BEHAVIORS array), manually mirroring this
# Literal with no shared source and no fetch — see routes.py's
# GET /takeoff/behaviors, which now serves this list directly so the
# frontend renders whatever the backend actually supports instead of a
# hand-copied guess that can silently drift.
POST_TAKEOFF_BEHAVIOR_OPTIONS = (
    {
        "value": "LOITER",
        "label": "Loiter at cruise altitude",
        "hint": "Circles safely at the altitude reached after climb-out until redirected.",
        "requires_cruise_altitude": False,
    },
    {
        "value": "CONTINUE",
        "label": "Continue straight & level",
        "hint": "Keeps flying forward on the current heading/altitude until redirected.",
        "requires_cruise_altitude": False,
    },
    {
        "value": "CLIMB_THEN_LOITER",
        "label": "Climb further, then loiter",
        "hint": "Climbs out again at a shallow angle, then holds once it reaches the altitude below.",
        "requires_cruise_altitude": True,
    },
)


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
    # command_type=="TAKEOFF" ICIN SECMELI: rota (start=pist esigi, goal=
    # kalkis/liftoff noktasi) tamamlaninca ucagin varsayilan olarak DONMASI
    # (physics.py#CoordinatedUAVEngine.update'in her komut icin ortak
    # davranisi: self.speed = 0.0) YERINE ne yapacagi — operator bunu cizim
    # sirasinda secer (bkz. TakeoffBehaviorModal.jsx). None (varsayilan,
    # geriye-donuk uyumlu) diger HER komut gibi eski donma davranisini korur.
    # Diger command_type'larda set edilmesi validation.py tarafindan reddedilir.
    post_takeoff_behavior: Optional[Literal["LOITER", "CONTINUE", "CLIMB_THEN_LOITER"]] = None
    # SADECE post_takeoff_behavior=="CLIMB_THEN_LOITER" icin zorunlu — ucagin
    # tirmanip sonra beklemeye (loiter) girecegi MSL irtifasi (bkz.
    # physics.py#CoordinatedUAVEngine._apply_post_takeoff_climb).
    post_takeoff_cruise_altitude_m: Optional[float] = Field(
        default=None, gt=0, allow_inf_nan=False
    )
    # command_type=="TAKEOFF" ICIN SECMELI, `waypoints` ile AYNI uzunlukta
    # paralel dizi — operatorun her CIZILEN noktayi (start ve goal HARIC,
    # ikisi de her zaman kendi sabit anlamini tasir: start=yerde/GROUND,
    # goal=seyir irtifasina ulasilan/CLIMB) "GROUND" (hala yer-tasima/kalkis
    # kosusu) mu yoksa "CLIMB" (havada, bir sonraki noktaya tirmanan) mi
    # olarak isaretledigi dinamik "alt-asama" sayisi (bkz. TakeoffBehaviorModal.jsx'in
    # per-point secici UI'i, uav_adapter.py#plan_uav_mission'in bunu nasil
    # kullandigi). None (varsayilan, geriye-donuk uyumlu) validation.py
    # tarafindan HER waypoint'in "GROUND" oldugu varsayilarak doldurulur —
    # eski tek-waypoint (start->liftoff->goal) davranisini AYNEN korur.
    takeoff_waypoint_stages: Optional[List[Literal["GROUND", "CLIMB"]]] = Field(
        default=None, max_length=_VALIDATION_LIMITS.max_waypoints_per_request
    )
    # command_type=="TAKEOFF" ICIN SECMELI — True ise `goal` ARTIK "seyir
    # irtifasina ulasilan nokta" DEGIL, "ucagin acil inis yaparak yere
    # indigi nokta"dir: kalkis IPTAL edilir, son bacak bir TIRMANIS degil bir
    # ALCALIStir (uav_adapter.py#plan_uav_mission bunu simetrik bir gamma-
    # kirpma ile dogrudan kurar, tıpkı tirmanis bacaklari gibi). En az bir
    # "CLIMB" asamasi gerektirir (hic havalanmamis bir ucak "acil inis"
    # yapamaz — validation.py) ve post_takeoff_behavior ile BIRLIKTE
    # gonderilemez (inis sonrasi ucak zaten HER komut gibi oldugu yerde
    # durur — bkz. physics.py#CoordinatedUAVEngine.update'in varsayilan
    # donma dali). simulation.py#_settle_flight_states rota tamamlaninca
    # ucagi AIRBORNE degil GROUNDED'a gecirir. Varsayilan False — geriye-
    # donuk uyumlu, davranis degismez.
    takeoff_emergency_landing: bool = False
    # command_type=="TAKEOFF" ICIN SECMELI — N>1 (birden fazla ucak) icin
    # SwarmEngine zaten "LINE formasyonunda kalkis, sonra istenen formasyona
    # gec" mekanizmasina (takeoff_line_active/takeoff_line_switch_m) sahip,
    # ama o gecis SADECE yatay mesafeye bakar — Takeoff'ta bu mesafe cogunlukla
    # HALA ALCAKTA (yer/tirmanma) kat edilir, salt-mesafe kosulu "hala
    # alcaktayken erken formasyon degisimi" riski tasir. Verilirse, gecis icin
    # EK bir kosul olur: grup HEM yeterli mesafe katetmis HEM DE bu irtifaya
    # (MSL) gercekten ulasmis olmalidir (bkz. physics.py#SwarmEngine.
    # _update_formation_phase). None (varsayilan) = sadece mevcut mesafe
    # kosulu (davranis degismez). TakeoffBehaviorModal.jsx'te N>1 ucak
    # secildiginde gosterilir.
    formation_transition_altitude_m: Optional[float] = Field(
        default=None, gt=0, allow_inf_nan=False
    )
    # command_type=="CLIMB" ICIN SECMELI — bu mission'a ozel V_max (bkz.
    # physics.py#SwarmEngine.__init__'in climb_speed_mps parametresi,
    # ground_speed_cap_mps ile AYNI desen). Verilmezse (varsayilan, geriye-
    # donuk uyumlu) davranis degismez: airci normal seyir V_max'i (25 m/s)
    # ile tirmanir. Frontend'in ClimbAltitudeModal.jsx'i bunu rotanin yatay
    # mesafesi + ara nokta sayisi + gerekli tirmanis acisindan turetir (kisa/
    # dik/cok donuslu bir tirmanis icin dusuk, uzun/sig/az donuslu bir
    # tirmanis icin cruise'a yakin) — nihai fizibilite kontrolu (CLIMB_MAX_
    # GAMMA_DEG) yine SADECE aciya bakar, bu alandan bagimsizdir.
    climb_speed_mps: Optional[float] = Field(
        default=None, gt=0, allow_inf_nan=False
    )
    # Independent of climb_speed_mps above — that one caps HORIZONTAL cruise
    # speed (V_max) during a climb; this one caps the resulting VERTICAL rate
    # directly. physics.py#CoordinatedUAVEngine.update applies it as a
    # dynamic flight-path-angle ceiling (asin(rate/speed)) that only ever
    # TIGHTENS, never replaces or loosens, the aircraft's fixed gamma_max.
    # Unlike climb_speed_mps this is not restricted to command_type=="CLIMB":
    # update()'s gamma clamp runs for every route-following command, so an
    # operator can rate-limit a normal altitude change too. None (default,
    # backward-compatible) = unchanged behavior, only gamma_max bounds
    # vertical rate.
    climb_rate_limit_mps: Optional[float] = Field(
        default=None, gt=0, le=30, allow_inf_nan=False
    )
    # command_type=="LANDING" ICIN SECMELI, `waypoints` ile AYNI uzunlukta
    # paralel dizi — takeoff_waypoint_stages'in TAM AYNASI, ama ters yonde:
    # operatorun her CIZILEN ARA noktayi (start ve goal HARIC) "APPROACH"
    # (hala havada, seyir/alcalma bacagi) mi yoksa "GROUND" (zaten inmis,
    # yer-tasima bacagi) mi olarak isaretledigi asama. start HER ZAMAN
    # havadadir (ucagin GERCEK o anki konumu — TAKEOFF'un start'inin HER
    # ZAMAN yerde olmasinin aynasi), goal HER ZAMAN yerdedir (inisin
    # noktasi budur — TAKEOFF'un goal'unun HER ZAMAN havada olmasinin
    # aynasi; TAKEOFF'un aksine burada "acil inis" gibi ayri bir bayrak
    # gerekmez, bir Landing komutunun butun amaci zaten inmektir). None
    # (varsayilan, geriye-donuk uyumlu) validation.py tarafindan HER ara
    # waypoint'in "APPROACH" oldugu varsayilarak doldurulur — tek-bacaklik
    # (start->goal, dogrudan) davranisi verir.
    landing_waypoint_stages: Optional[List[Literal["APPROACH", "GROUND"]]] = Field(
        default=None, max_length=_VALIDATION_LIMITS.max_waypoints_per_request
    )


class ReformPayload(BaseModel):
    """Bir mission'da kalan 1-tabanli UAV numaralarini yeniden formasyona al
    (bkz. routes.py#api_reform_remaining, physics.py#SwarmEngine.reform_remaining)."""
    aircraft_ids: List[int]
    formation: str


class DivePayload(BaseModel):
    """Immediate Dive komutu (bkz. routes.py#api_immediate_dive,
    physics.py#SwarmEngine.begin_immediate_dive) — ReformPayload ile AYNI
    mission-ici 1-tabanli aircraft_ids konvansiyonu. REFORM gibi var olan
    mission_id'nin UCUS PROFILINI degistirir, yeni bir mission YARATMAZ.
    terminal_altitude_m verilmezse HER ucak icin kendi o anki
    irtifasina goreceli bir varsayilan inis miktari kullanilir; verilirse
    HER ucagin kendi irtifasindan gercek bir inis olmasi dogrulanir (bkz.
    SwarmEngine.begin_immediate_dive'in bu davranisi aciklayan yorumu)."""
    aircraft_ids: List[int] = Field(min_length=1)
    dive_angle_deg: float
    terminal_altitude_m: Optional[float] = None


class LeaveSwarmPayload(BaseModel):
    """Leave Swarm komutu (bkz. routes.py#api_leave_swarm,
    physics.py#SwarmEngine.leave_swarm) — DivePayload/ReformPayload ile
    AYNI mission-ici 1-tabanli aircraft_ids konvansiyonu. Ayrilan
    ucak(lar)i active_uav_indices'ten cikarir ve HER birini guvenli bir
    bekleme (holding pattern) donusune sokar — REFORM'un "donmus kal"
    davranisindan BILEREK farkli."""
    aircraft_ids: List[int] = Field(min_length=1)


class JoinSwarmPayload(BaseModel):
    """Join Swarm komutu (bkz. routes.py#api_join_swarm,
    physics.py#SwarmEngine.absorb_aircraft) — DIGER komutlardan farkli
    olarak IKI CANLI mission'i birden adreler: source_mission_id KENDI
    1-tabanli aircraft_ids'ini tasir (bu mission-ici sysid'ler URL'deki
    HEDEF mission'in DEGIL, source_mission_id'nin numaralandirmasidir).
    formation verilmezse hedef mission'in mevcut cruise formasyonu
    korunur."""
    source_mission_id: str
    aircraft_ids: List[int] = Field(min_length=1)
    formation: Optional[str] = None


class ResetFlightStatePayload(BaseModel):
    """/plan/reset-flight-state (bkz. routes.py#api_reset_flight_state,
    flight_state.py#reset) — bir kurtarma/ops komutu: bir veya daha fazla
    ucagin tracked flight-state kaydini TAMAMEN siler. Yukaridaki DIGER
    payload'lardan farkli olarak MISSION-KAPSAMLI DEGILDIR — mission-ici
    1-tabanli sysid degil, frontend'in KENDI kararli client aircraft id'lerini
    (bkz. client_aircraft_ids alaninin yukaridaki yorumu) dogrudan
    flight_state.py'nin global deposunda arar."""
    aircraft_ids: List[int | str] = Field(min_length=1)
