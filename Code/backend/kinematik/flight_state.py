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
# Ucak bir Taxi rotasini TAMAMLADI (fizigin kendi tamamlanma sinyaliyle,
# bkz. simulation.py#_settle_flight_states) ve son taxi waypoint'inde
# duruyor — TAKEOFF'un TEK legal source fazi (bkz. asagidaki
# _TRANSITIONS/_REQUIRES_TRACKED_STATE). GROUNDED'dan KASITLI olarak AYRI:
# "hic taksi yapmadi" (GROUNDED/hic izlenmedi) ile "taksiyi bitirdi, kalkisa
# hazir" (TAXIED) ayni fazda BIRLESTIRILIRSE Takeoff'un "once taksiyi
# tamamlamis olmali" sarti (kullanici talebi) ifade edilemez.
TAXIED = "TAXIED"
TAKING_OFF = "TAKING_OFF"
AIRBORNE = "AIRBORNE"
CLIMBING = "CLIMBING"
DIVING = "DIVING"
LOITERING = "LOITERING"
# TAKING_OFF'un TAM AYNASI — kisa, fiziksel olarak taahhut edilmis (committed)
# bir inis manevrasi, kendi tamamlanma sinyaliyle (bkz.
# simulation.py#_settle_flight_states) GROUNDED'a kendiliginden biter.
LANDING = "LANDING"

ALL_STATES = frozenset({GROUNDED, TAXIING, TAXIED, TAKING_OFF, AIRBORNE, CLIMBING, DIVING, LOITERING, LANDING})
_AIRBORNE_LIKE = frozenset({AIRBORNE, LOITERING, CLIMBING})
# Taxi'nin KENDI legal source'u — GROUNDED (hic taksi yapmamis/izlenmemis),
# TAXIING (zaten taksi halindeyken yeniden yonlendirme, mevcut davranis), ve
# TAXIED (bir taksiyi bitirmis ama HENUZ kalkisi verilmemis bir ucagi BASKA
# bir noktaya yeniden taksi etmek — meşru bir kullanim, TAXIED'i kalkissiz
# bir cikmaza sokmaz).
_GROUND_LIKE = frozenset({GROUNDED, TAXIING, TAXIED})
# TAKEOFF'un TEK legal source'u — bkz. TAXIED'in dosya-ici yorumu. GROUNDED
# ve TAXIING KASITLI olarak DISLANMISTIR: "hic taksi yapmadi" ve "taksi
# HENUZ bitmedi" ikisi de "taksiyi TAMAMLAMIS degil" demektir (kullanicinin
# acik talebi: "A takeoff command must only be accepted if the aircraft has
# successfully completed its assigned taxi route").
_TAXI_COMPLETE = frozenset({TAXIED})
# TAKING_OFF/DIVING/LANDING KASITLI olarak hicbir komutun legal source
# kumesinde yer almaz — kisa, fiziksel olarak taahhut edilmis (committed)
# manevralar, kendi tamamlanma sinyaliyle (bkz.
# simulation.py#_settle_flight_states) kendiliginden biter; bir komutla
# YARIDA KESILEMEZ.

# command_type -> (bu komutun legal SOURCE fazlari, basarili olursa yazilacak
# YENI faz). Burada olmayan (None dahil) bir command_type HICBIR kisitlamaya
# tabi degildir (bkz. check_command_legal) — ve state YAZMAZ (bkz. transition).
# Ucus komutlarinin (FOLLOW_ROUTE/GOTO_*/RTB/REFORM/JOIN_SWARM/LOITER/
# LEAVE_SWARM/IMMEDIATE_DIVE) TUMU _AIRBORNE_LIKE gerektirir — bunlarin
# hicbiri zeminde/taksi halindeyken fiziksel olarak anlamli degildir
# (kullanicinin "mantikli bir komut sirasi" istegi TAM OLARAK bunu kapsar).
_TRANSITIONS: dict[str, tuple[frozenset[str], str]] = {
    "TAXI": (_GROUND_LIKE, TAXIING),
    "TAKEOFF": (_TAXI_COMPLETE, TAKING_OFF),
    "CLIMB": (_AIRBORNE_LIKE, CLIMBING),
    "FOLLOW_ROUTE": (_AIRBORNE_LIKE, AIRBORNE),
    "GOTO_POINT": (_AIRBORNE_LIKE, AIRBORNE),
    "GOTO_TARGET": (_AIRBORNE_LIKE, AIRBORNE),
    "GOTO_MARKER": (_AIRBORNE_LIKE, AIRBORNE),
    "RTB": (_AIRBORNE_LIKE, AIRBORNE),
    "REFORM": (_AIRBORNE_LIKE, AIRBORNE),
    "JOIN_SWARM": (_AIRBORNE_LIKE, AIRBORNE),
    "LOITER": (_AIRBORNE_LIKE, LOITERING),
    "LEAVE_SWARM": (_AIRBORNE_LIKE, LOITERING),
    "IMMEDIATE_DIVE": (_AIRBORNE_LIKE, DIVING),
    "LANDING": (_AIRBORNE_LIKE, LANDING),
}
# TAKEOFF is the ONE command_type that must reject even an UNTRACKED
# aircraft — every other command_type here keeps this module's general
# backward-compat default (see file header: "never tracked" = "never
# restricted"). TAKEOFF is a deliberate exception: "no tracked history" and
# "never completed a Taxi" are the SAME fact here, and the whole point of
# this rule is that a Takeoff must never launch from an unverified position
# (see check_command_legal).
_REQUIRES_TRACKED_STATE: frozenset[str] = frozenset({"TAKEOFF"})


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


def current_command_type(aircraft_id) -> str | None:
    """Bu ucagin GUNCEL tracked fazini ureten command_type — current_state
    ile AYNI kayittan okunur (bkz. transition/settle'in command_type'i
    NASIL yazdigi/korudugu). None: hic izlenmedi, VEYA son yazi
    revert_on_failure'dan geldi (basarisiz bir plan geri alindi — su an
    hicbir sey bu ucagi aktif olarak surmuyor). operational_runtime.py'nin
    telemetry-extra activeCommandType alaninin TEK kaynagi."""
    entry = state.flight_state_by_aircraft_id.get(str(aircraft_id))
    return entry.get("command_type") if entry is not None else None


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
        if tracked is None:
            if command_type in _REQUIRES_TRACKED_STATE:
                raise IllegalFlightStateTransition(aircraft_id, command_type, "GROUNDED (no completed Taxi on record)")
            continue
        if tracked not in legal_sources:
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
        state.record_flight_state(aircraft_id, new_state, previous, mission_id, command_type=command_type)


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


def reset(aircraft_id) -> None:
    """routes.py#api_reset_flight_state'in TEK yazma noktasi — bir ucagin
    tracked fazini TAMAMEN siler, "hic izlenmedi" durumuna (current_state()
    None doner) dondurur. Dosya-basi geriye-donuk-uyumluluk kuralinin AYNISI
    o andan itibaren gecerli olur: TAKEOFF haric her komut tekrar serbesttir.
    Kurtarma amaclidir — TAKING_OFF/DIVING/LANDING (bkz. _TRANSITIONS'in
    dosya-ici yorumu) KASITLI olarak hicbir komutun legal source'unda yer
    almaz; bunlardan biri ANORMAL bicimde biten bir mission'dan (crash,
    manuel mudahale) sonra takili KALIRSA, o ucak icin normal komut akisinda
    ORADAN CIKACAK hicbir yol yoktur — bu fonksiyon o kilidi acar."""
    state.flight_state_by_aircraft_id.pop(str(aircraft_id), None)


def settle(client_id, new_state: str) -> None:
    """simulation.py#_settle_flight_states'in TEK yazma noktasi — fizigin
    KENDI tamamlanma sinyalinden (orn. TAKING_OFF -> AIRBORNE, rota
    current_idx >= total_points oldugunda) sonra cagrilir. transition()'dan
    farkli olarak bir command_type'a degil DOGRUDAN hedef faza gore yazar,
    ve zaten o fazdaysa (no-op) gereksiz updated_at churn'unu atlar.
    command_type kaydi (bkz. current_command_type) DEGISMEDEN korunur — bu
    fizigin KENDI tamamlanma sinyali, YENI bir komut degil, o yuzden "bu
    fazi ureten komut" hala GECERLI bir cevap."""
    previous = current_state(client_id)
    if previous == new_state:
        return
    entry = state.flight_state_by_aircraft_id.get(str(client_id))
    owning_mission_id = entry.get("mission_id") if entry is not None else None
    owning_command_type = entry.get("command_type") if entry is not None else None
    state.record_flight_state(
        client_id, new_state, previous or GROUNDED, owning_mission_id, command_type=owning_command_type,
    )
