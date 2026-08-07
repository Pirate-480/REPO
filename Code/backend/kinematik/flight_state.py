# kinematik/flight_state.py
# Ucak-basi, mission_id SINIRLARINI ASAN "ucus fazi" (flight state) —
# routes.py'nin /plan, /plan/dive, /plan/leave, /plan/join, /plan/reform
# endpoint'lerinin bir komutu KABUL ETMEDEN once "bu ucagin su anki fazinda
# bu komut mantikli mi" sorusunu sorabilmesi icin (bkz. state.py#
# flight_state_by_aircraft_id/record_flight_state — bu modul SADECE o
# deponun uzerindeki kurallari tasir, kendisi bir depo TUTMAZ).
#
# GERIYE-DONUK UYUMLULUK (kritik tasarim karari): daha once HICBIR komut
# icin izlenmemis (state.flight_state_by_aircraft_id'de kaydi olmayan) bir
# ucak, HER komut icin daima izin verilir — current_state() bu durumda None
# doner ve check_command_legal None'u "kisitlama yok" sayar. Bunsuz, bu
# ozellikten ONCE yazilmis ~200 backend testinin (ve bugune kadarki her
# gercek kullanimin) TAMAMI kirilirdi: hicbiri once TAKEOFF/TAXI cagirip
# sonra ucus komutu vermiyor, ucaklar dogrudan GOTO_POINT/FOLLOW_ROUTE/...
# ile "havada baslatiliyor" (bkz. physics.py#SwarmEngine.start_flight). Bu
# fallback SADECE hic tracked olmayan ucaklar icindir — bir ucak BIR KEZ
# tracked olduktan sonra (herhangi bir komutla) asagidaki tabloya tam olarak
# tabidir (docs/... planindaki asil tasarim).
import state

GROUNDED = "GROUNDED"
TAXIING = "TAXIING"
TAKING_OFF = "TAKING_OFF"
AIRBORNE = "AIRBORNE"
CLIMBING = "CLIMBING"
DIVING = "DIVING"
LOITERING = "LOITERING"

ALL_STATES = frozenset({GROUNDED, TAXIING, TAKING_OFF, AIRBORNE, CLIMBING, DIVING, LOITERING})
_AIRBORNE_LIKE = frozenset({AIRBORNE, LOITERING, CLIMBING})
_GROUND_LIKE = frozenset({GROUNDED, TAXIING})
# TAKING_OFF/DIVING KASITLI olarak hicbir komutun legal source kumesinde yer
# almaz — kisa, fiziksel olarak taahhut edilmis (committed) manevralar,
# kendi tamamlanma sinyaliyle (bkz. simulation.py#_settle_flight_states)
# kendiliginden biter; bir komutla YARIDA KESILEMEZ.

# command_type -> (bu komutun legal SOURCE fazlari, basarili olursa yazilacak
# YENI faz). Burada olmayan (None dahil) bir command_type HICBIR kisitlamaya
# tabi degildir (bkz. check_command_legal) — ve state YAZMAZ (bkz. transition).
# Ucus komutlarinin (FOLLOW_ROUTE/GOTO_*/RTB/REFORM/JOIN_SWARM/LOITER/
# LEAVE_SWARM/IMMEDIATE_DIVE) TUMU _AIRBORNE_LIKE gerektirir — bunlarin
# hicbiri zeminde/taksi halindeyken fiziksel olarak anlamli degildir
# (kullanicinin "mantikli bir komut sirasi" istegi TAM OLARAK bunu kapsar).
_TRANSITIONS: dict[str, tuple[frozenset[str], str]] = {
    "TAXI": (_GROUND_LIKE, TAXIING),
    "TAKEOFF": (_GROUND_LIKE, TAKING_OFF),
    "CLIMB": (_AIRBORNE_LIKE, CLIMBING),
    "FOLLOW_ROUTE": (_AIRBORNE_LIKE, AIRBORNE),
    "GOTO_POINT": (_AIRBORNE_LIKE, AIRBORNE),
    "GOTO_TARGET": (_AIRBORNE_LIKE, AIRBORNE),
    "GOTO_MARKER": (_AIRBORNE_LIKE, AIRBORNE),
    "RTB": (_AIRBORNE_LIKE, AIRBORNE),
    "REFORM": (_AIRBORNE_LIKE, AIRBORNE),
    "JOIN_SWARM": (_AIRBORNE_LIKE, AIRBORNE),
    "LOITER": (_AIRBORNE_LIKE, LOITERING),
    # LEAVE_SWARM digerlerinden farkli: ucak havada olmasa (GROUNDED/TAXIING)
    # bile formasyondan ayrilabilmeli (operator talebi) — sadece TAKING_OFF/
    # DIVING gibi KESILEMEZ (committed) fazlardan baslatilamaz, o kisitlama
    # HICBIR komut icin kaldirilmiyor (bkz. dosya-basi yorumu).
    "LEAVE_SWARM": (_AIRBORNE_LIKE | _GROUND_LIKE, LOITERING),
    "IMMEDIATE_DIVE": (_AIRBORNE_LIKE, DIVING),
}


class IllegalFlightStateTransition(ValueError):
    """command_type, aircraft_id'nin su anki (tracked) fazindan izin
    verilmeyen bir gecis istedi — routes.py bunu yakalayip HTTP 409'a
    cevirir (400 DEGIL: payload SEKIL olarak GECERLI, sadece SU AN icin
    uygulanamaz — bkz. validation.py'nin sekil hatalari icin kullandigi 400
    ile kasitli ayrim)."""

    def __init__(self, aircraft_id, command_type: str, current_state: str):
        self.aircraft_id = aircraft_id
        self.command_type = command_type
        self.current_state = current_state
        super().__init__(
            f"aircraft {aircraft_id} su an {current_state} fazinda; {command_type} bu fazdan baslatilamaz."
        )


def current_state(aircraft_id) -> str | None:
    """None: bu ucak HICBIR flight-state-izlenen komutla goreve alinmadi
    (izin verilir, yukaridaki dosya-basi yorumuna bkz). Aksi halde tracked
    faz string'i (GROUNDED/TAXIING/...)."""
    entry = state.flight_state_by_aircraft_id.get(str(aircraft_id))
    return entry["state"] if entry is not None else None


def check_command_legal(client_ids: list, command_type: str) -> None:
    """client_ids'teki HERHANGI bir ucak icin command_type su anki fazindan
    baslatilamiyorsa IllegalFlightStateTransition yukseltir (ILK ihlalde
    durur — routes.py TEK bir tutarli hata mesaji dondurur, kismi/karisik
    kabul YOK: HEPSI ya kabul ya red)."""
    transition_rule = _TRANSITIONS.get(command_type)
    if transition_rule is None:
        return
    legal_sources, _ = transition_rule
    for aircraft_id in client_ids:
        tracked = current_state(aircraft_id)
        if tracked is not None and tracked not in legal_sources:
            raise IllegalFlightStateTransition(aircraft_id, command_type, tracked)


def transition(client_ids: list, command_type: str, mission_id: str | None) -> None:
    """check_command_legal BASARILI OLDUKTAN SONRA cagrilir — her aircraft_id
    icin yeni fazi kaydeder. command_type _TRANSITIONS'ta yoksa (izlenmeyen
    komut turu) HICBIR SEY yazmaz (o ucagin son tracked fazi degismeden kalir)."""
    transition_rule = _TRANSITIONS.get(command_type)
    if transition_rule is None:
        return
    _, new_state = transition_rule
    for aircraft_id in client_ids:
        previous = current_state(aircraft_id) or GROUNDED
        state.record_flight_state(aircraft_id, new_state, previous, mission_id)


def revert_on_failure(client_ids: list, mission_id: str) -> None:
    """mission_tasks.py#plan_mission_task basarisiz oldugunda (asenkron /plan
    yolunda transition() cagrilmis olabilir ama planlama sonradan patlamis
    olabilir) optimistik yaziyi geri alir. SADECE ucagin GUNCEL kaydi HALA
    bu mission_id'ye aitse geri alir — aksi halde, bu basarisizlik ile geri
    alma arasinda BASKA (daha yeni, gecerli) bir komut o ucagi zaten baska
    bir faza tasimis olabilir; onu ezmek YENI komutu sessizce bozar."""
    for aircraft_id in client_ids:
        entry = state.flight_state_by_aircraft_id.get(str(aircraft_id))
        if entry is None or entry.get("mission_id") != mission_id:
            continue
        state.record_flight_state(aircraft_id, entry["previous_state"], entry["previous_state"], None)


def settle(client_id, new_state: str) -> None:
    """simulation.py#_settle_flight_states'in TEK yazma noktasi — fizigin
    KENDI tamamlanma sinyalinden (orn. TAKING_OFF -> AIRBORNE, rota
    current_idx >= total_points oldugunda) sonra cagrilir. transition()'dan
    farkli olarak bir command_type'a degil DOGRUDAN hedef faza gore yazar,
    ve zaten o fazdaysa (no-op) gereksiz updated_at churn'unu atlar."""
    previous = current_state(client_id)
    if previous == new_state:
        return
    entry = state.flight_state_by_aircraft_id.get(str(client_id))
    owning_mission_id = entry.get("mission_id") if entry is not None else None
    state.record_flight_state(client_id, new_state, previous or GROUNDED, owning_mission_id)
