# Timeline uçuş komutları — backend uygulama spesifikasyonu

Bu belge, mevcut SkyPath/FastAPI backend’ine operatörün frontend timeline’ından verilecek uçuş komutlarını eklemek için uygulanabilir sözleşme ve iş planıdır. Hedef: frontend bir komutu planlanmış veya hemen çalışacak şekilde gönderdiğinde backend’in komutu doğrulaması, emniyetli alt adımlara ayırması, fizik/simülasyonu yürütmesi ve timeline ile haritaya yeterli durum/telemetri bilgisini göndermesidir.

Bu bir frontend işi değildir. Frontend’in bilmesi gereken tek yüzey burada tanımlanan REST ve event/WebSocket sözleşmesidir.

## 1. Mevcut durum ve hedef boşluk

Mevcut backend aşağıdakileri zaten sağlıyor:

- `POST /plan`: SkyPath ile start/goal arası uçuş rotası üretir.
- `GET /plan/status/{mission_id}`: planlama durumunu döner.
- `POST /plan/reform/{mission_id}`: mevcut mission içindeki kalan üyeleri yeniden formasyona alır.
- `/ws/telemetry/{mission_id}`: ikili MAVLink v2 telemetrisi üretir.
- `/ws/telemetry-json/{mission_id}`: gözlem/debug amaçlı JSON konum satırları üretir.

Eksik olan katman, tekil “rota planla” çağrısını aşağıdaki operasyonel komutlara dönüştüren command orchestrator’dur:

- Taksi
- Kalkış
- Tırman
- Rota takip
- Sürüye katıl
- Sürüden ayrıl
- Noktaya git
- Hedefe git
- Hemen dal
- Piste dön / iniş

Bu komutlar doğrudan frontend durumunu değiştirmemeli; kabul, yürütme, ret ve tamamlanma kararının tek otoritesi backend olmalıdır.

## 2. Mimari kararlar

### 2.1 Yeni modüller

`Code/backend/kinematik/` altında aşağıdaki ayrımı oluşturun:

```text
kinematik/
  commands/
    models.py          # Pydantic request/response/event modelleri
    enums.py           # CommandType, CommandStatus, FlightPhase, RejectCode
    service.py         # CommandService; idempotency, kuyruk, state geçişleri
    validators.py      # yetki, araç durumu, geometri, pist/sürü doğrulaması
    handlers.py        # command type -> handler eşlemesi
    timeline.py        # sim zamanı ile schedule/execute/cancel
  ground_ops.py        # taksi, hold-short, pist giriş/çıkış state modeli
  runway_ops.py        # kalkış/iniş yaklaşma ve touchdown modeli
  swarm_ops.py         # join/split/rejoin slot atama ve separation kontrolü
  mission_state.py     # mission/aircraft state snapshot ve persistence sınırı
  events.py            # event publish + replay buffer
```

SkyPath’a ait rota üretimi `skypath_adapter.py` sınırında kalmalıdır. Command handler’lar SkyPath iç modüllerine doğrudan erişmemeli; gerektiğinde adapter üzerinden yeni rota isteği yapmalıdır.

### 2.2 Tek otorite ilkesi

- Her uçak için anlık uçuş fazı yalnızca backend’de tutulur.
- Frontend, bir komutu “başarılı” saymaz; yalnızca `ACCEPTED` sonrası backend event’lerini gösterir.
- Konum, hız, heading, irtifa, batarya, sürü üyeliği ve aktif route sürümü backend telemetrisinin otoriter alanlarıdır.
- Aynı uçağa çakışan komutlar backend tarafından sıraya alınmalı veya açık hata ile reddedilmelidir.

### 2.3 Asenkron çalışma

`POST /commands` en fazla kısa doğrulama yapmalı ve hemen `202 Accepted` dönmelidir. Uzun SkyPath planlaması, taksi yolu üretimi veya sürü yeniden dizilimi arka planda çalışmalıdır.

Komut yaşam döngüsü:

```text
RECEIVED -> VALIDATING -> ACCEPTED -> SCHEDULED -> EXECUTING
                                              |         |
                                              |         +-> WAITING_FOR_CONDITION
                                              |         +-> REPLANNING
                                              |         +-> COMPLETED
                                              |         +-> FAILED
                                              +-> CANCELLED
RECEIVED/VALIDATING -> REJECTED
```

`ACCEPTED`, komutun fiziksel olarak gerçekleştiği anlamına gelmez. Timeline yalnızca `EXECUTING`, `COMPLETED`, `FAILED` event’lerini kullanarak gerçek ilerlemeyi göstermelidir.

## 3. Ortak command API

### 3.1 Komut gönderme

`POST /commands`

```json
{
  "client_command_id": "ui-01J9A5FQ9RZ4K1",
  "mission_id": "optional-existing-mission-id",
  "aircraft_ids": [1, 2, 3],
  "type": "GO_TO_POINT",
  "execute_at": 1785139000.0,
  "priority": "NORMAL",
  "parameters": {
    "point": { "lat": 41.0082, "lon": 28.9784, "alt": 1200 }
  },
  "expected_state_version": 17
}
```

Alan kuralları:

| Alan | Kural |
| --- | --- |
| `client_command_id` | Zorunlu UUID/ULID-benzeri benzersiz anahtar. Aynı anahtar tekrar gönderilirse idempotent biçimde ilk sonuç dönmelidir. |
| `mission_id` | Varsa aktif mission bağlamı. Yeni görev başlatan komutlarda boş olabilir. |
| `aircraft_ids` | En az bir backend aircraft/sysid. Bir sürü komutunda üyeler tek mission/sürü bağlamında doğrulanmalıdır. |
| `type` | Bölüm 5’teki enum değerlerinden biri. |
| `execute_at` | Opsiyonel simülasyon zamanı. Yoksa “hemen”. Geçmişteyse backend `execute_immediately=true` davranışını açıkça belirtmelidir. |
| `priority` | `NORMAL`, `HIGH`, `EMERGENCY`. Emergency, yalnızca emniyet kurallarıyla izin verilen komutlarda kullanılmalıdır. |
| `parameters` | Komut tipine göre Pydantic discriminated-union modelidir. Serbest dict olmamalıdır. |
| `expected_state_version` | Opsiyonel optimistic-concurrency kontrolü. Farklıysa `409 STATE_VERSION_CONFLICT`. |

Başarılı yanıt (`202`):

```json
{
  "command_id": "cmd_01J9A5G2P4...",
  "client_command_id": "ui-01J9A5FQ9RZ4K1",
  "status": "ACCEPTED",
  "scheduled_for": 1785139000.0,
  "mission_id": "m_12345678",
  "state_version": 18
}
```

Ret yanıtı (`400`, `404`, `409` veya `422`):

```json
{
  "detail": {
    "code": "INVALID_FLIGHT_PHASE",
    "message": "TAKEOFF yalnızca HOLD_SHORT veya TAXI_IN fazından verilebilir.",
    "aircraft_ids": [2],
    "current_phase": "ENROUTE"
  }
}
```

### 3.2 Sorgulama ve iptal

- `GET /commands/{command_id}`: command durumu, hata kodu, aşama, bağlı mission/route sürümü.
- `POST /commands/{command_id}/cancel`: henüz tamamlanmamış iptal edilebilir komutu iptal eder.
- `GET /missions/{mission_id}/timeline?after_event_id=...`: event replay; sayfa yenilendiğinde timeline kaybolmamalıdır.
- `GET /aircraft/{aircraft_id}/state`: backend’in otoriter anlık state snapshot’ı.

İptal yalnızca kuyruktaki veya planlama aşamasındaki komutu hemen durdurabilir. Uçuşta fiziksel olarak güvenli iptal mümkün değilse backend komutu `CANCEL_REQUESTED` durumuna almalı ve güvenli geçiş (örn. hold/loiter) tamamlanınca `CANCELLED` event’i üretmelidir.

### 3.3 Event WebSocket

Yeni endpoint:

```text
ws://127.0.0.1:8000/ws/events/{mission_id}
```

Bu socket, mevcut ikili MAVLink telemetrisinin yerine geçmez. Timeline/komut durumları için düşük frekanslı, sıralı JSON event akışıdır.

Ortak event şeması:

```json
{
  "event_id": 431,
  "timestamp": 1785139001.25,
  "sim_time": 1785139001.25,
  "mission_id": "m_12345678",
  "command_id": "cmd_01J9A5G2P4...",
  "type": "COMMAND_PHASE_CHANGED",
  "severity": "info",
  "aircraft_ids": [1, 2, 3],
  "payload": {
    "command_status": "EXECUTING",
    "flight_phase": "CLIMB",
    "route_version": 6
  }
}
```

Zorunlu event tipleri:

- `COMMAND_ACCEPTED`
- `COMMAND_REJECTED`
- `COMMAND_SCHEDULED`
- `COMMAND_STARTED`
- `COMMAND_PHASE_CHANGED`
- `COMMAND_PROGRESS`
- `COMMAND_REPLANNING`
- `COMMAND_COMPLETED`
- `COMMAND_FAILED`
- `COMMAND_CANCELLED`
- `FLIGHT_PHASE_CHANGED`
- `ROUTE_VERSION_CHANGED`
- `SWARM_MEMBERSHIP_CHANGED`
- `SAFETY_INTERLOCK`
- `ALARM_RAISED` / `ALARM_CLEARED`

Eventler monotonik `event_id` taşımalı, en az son 10.000 event veya zaman bazlı bir ring buffer backend’de tutulmalı ve REST replay ile geri alınabilmelidir.

## 4. Uçuş fazı state machine

Her aircraft için aşağıdaki enum backend’de tutulmalıdır:

```text
PARKED
TAXI_OUT
HOLD_SHORT
TAKEOFF_ROLL
INITIAL_CLIMB
CLIMB
ENROUTE
ROUTE_FOLLOW
LOITER
DIVE
APPROACH
LANDING_ROLL
TAXI_IN
PARKED_COMPLETE
REJOINING
SPLITTING
EMERGENCY
ABORTED
```

İzin verilen ana geçişler:

```text
PARKED -> TAXI_OUT -> HOLD_SHORT -> TAKEOFF_ROLL -> INITIAL_CLIMB -> CLIMB
CLIMB -> ENROUTE -> ROUTE_FOLLOW
ROUTE_FOLLOW <-> LOITER
ROUTE_FOLLOW -> DIVE -> ROUTE_FOLLOW | CLIMB | APPROACH
ENROUTE | ROUTE_FOLLOW | LOITER -> APPROACH -> LANDING_ROLL -> TAXI_IN -> PARKED_COMPLETE
ROUTE_FOLLOW -> REJOINING -> ROUTE_FOLLOW
ROUTE_FOLLOW -> SPLITTING -> ROUTE_FOLLOW
any safe phase -> EMERGENCY -> LOITER | APPROACH | ABORTED
```

Backend, geçişi her zaman doğrulamalıdır. Örnek: `TAKEOFF` komutu `ENROUTE` uçağa verilirse kabul edilmemeli; `GO_TO_POINT` uçak yerdeyse otomatik `TAXI_OUT + TAKEOFF + CLIMB` zinciri oluşturmak ancak `allow_auto_launch=true` ise mümkün olmalıdır.

## 5. Komut sözleşmeleri ve handler davranışı

### 5.1 `TAXI`

Amaç: Park/start alanından hold-short noktasına veya belirtilen ground target’a emniyetli yer hareketi.

```json
{
  "type": "TAXI",
  "aircraft_ids": [1, 2],
  "parameters": {
    "airport_id": "LTFM",
    "start_node_id": "stand-A12",
    "destination_node_id": "hold-short-18R",
    "max_ground_speed_mps": 7,
    "hold_short": true
  }
}
```

Backend işi:

1. Aircraft `PARKED`, `PARKED_COMPLETE` veya emniyetli `TAXI_IN` state’inde mi kontrol et.
2. Airport/ground-network verisi yoksa açık `GROUND_NETWORK_UNAVAILABLE` hatası dön; havada düz çizgi uydurma.
3. Taksi graph üzerinde rota üret; segment rezervasyonu ve ground separation kontrolü yap.
4. `TAXI_OUT` telemetrisinde düşük yer hızı, ground flag, route progress üret.
5. Hold-short’a gelince `HOLD_SHORT` event’i ver ve aircraft’i beklet.

Kabul kriteri: Aynı taxi edge aynı zaman aralığında iki uçak tarafından rezerve edilemez; stop-line ihlali alarm üretir.

### 5.2 `TAKEOFF`

```json
{
  "type": "TAKEOFF",
  "aircraft_ids": [1, 2],
  "parameters": {
    "airport_id": "LTFM",
    "runway_id": "18R",
    "target_altitude_msl": 1200,
    "initial_heading_deg": 180,
    "formation_takeoff_mode": "SEQUENTIAL",
    "separation_seconds": 8
  }
}
```

Backend işi:

1. Faz `HOLD_SHORT`/uygun taksi noktası olmalı; runway occupancy, rüzgâr/heading ve performans doğrulaması yap.
2. Uçakları runway schedule’a sırala. Fixed-wing sürü aynı anda kalkmamalı; varsayılan `SEQUENTIAL` olmalıdır.
3. Her üye için `TAKEOFF_ROLL -> INITIAL_CLIMB` geçişini üret.
4. Vr, rotation, gear/ground-state, climb rate ve güvenli separation fizik modelinden çıkmalıdır.
5. Kalan üyeler hold-short’ta bekler; lead belirli safe altitude/mesafeye ulaştığında sıradaki üye çıkar.
6. Başarısız performans/engine alarmında kalkışı kes, runway blocking event üret, ilgili aircraft’i `ABORTED`/`EMERGENCY` state’ine al.

Kabul kriteri: Timeline her üye için sıra, runway entry, rotation ve initial-climb event’lerini görür.

### 5.3 `CLIMB`

```json
{
  "type": "CLIMB",
  "aircraft_ids": [1, 2, 3],
  "parameters": {
    "target_altitude_msl": 2500,
    "target_speed_mps": 26,
    "rate_limit_mps": 4,
    "resume_route": true
  }
}
```

Backend işi:

- Altitude ceiling, terrain clearance, battery/fuel ve aircraft limits kontrol edilir.
- Mevcut rota üzerinde vertical profile yeniden hesaplanır; gerekirse route version artırılır.
- Flight phase `CLIMB`; hedef irtifa toleransına girince `ENROUTE` veya `ROUTE_FOLLOW`.
- Formation üyeleri aynı anda güvenli tırmanamıyorsa stagger/slot altitudes kullanılır.

### 5.4 `FOLLOW_ROUTE`

```json
{
  "type": "FOLLOW_ROUTE",
  "mission_id": "m_12345678",
  "aircraft_ids": [1, 2, 3],
  "parameters": {
    "route_id": "route_draft_42",
    "waypoints": [
      { "lat": 41.01, "lon": 28.97, "alt": 1200 },
      { "lat": 40.98, "lon": 29.11, "alt": 1400 }
    ],
    "restricted_areas": [],
    "formation": "V",
    "replan_policy": "SAFE_REPLACE"
  }
}
```

Backend işi:

- SkyPath adapter ile rota üret; eski rotayı atomik olarak yeni `route_version` ile değiştir.
- Uçak havadaysa başlangıç noktası frontend’in tahmini değil backend’in son doğrulanmış telemetrisi olmalıdır.
- Her yeni rota için `ROUTE_VERSION_CHANGED`, plan status ve route packet yayınlanır.
- `SAFE_REPLACE`: eski rota, yeni rota ready olana kadar yürürlükte kalır; planlama başarısızsa uçak boşluğa düşmez.
- Uçak saparsa cross-track threshold ile replanning tetikle veya `SAFETY_INTERLOCK` üret.

### 5.5 `JOIN_SWARM`

```json
{
  "type": "JOIN_SWARM",
  "aircraft_ids": [7],
  "parameters": {
    "target_mission_id": "m_12345678",
    "target_swarm_id": "alpha",
    "formation": "V",
    "join_strategy": "REAR_SAFE_SLOT",
    "rendezvous_timeout_s": 180
  }
}
```

Backend işi:

1. Target swarm aktif, uyumlu ve kapasite sınırının altında mı kontrol et.
2. Hedef sürünün gelecekteki güvenli rendezvous noktası hesaplanır; doğrudan merkezine uçuş yasaktır.
3. Katılacak uçak `REJOINING` state’ine geçer, bağımsız safe-route ile rendezvous’a gider.
4. Hız/irtifa farkı kademeli olarak kapatılır; minimum separation korunur.
5. Sadece slot capture toleransı sağlanınca membership atomik güncellenir ve `SWARM_MEMBERSHIP_CHANGED` event’i üretilir.
6. Timeout veya enerji riski halinde önceki mission/loiter fallback uygulanır.

### 5.6 `LEAVE_SWARM`

```json
{
  "type": "LEAVE_SWARM",
  "aircraft_ids": [3, 4],
  "parameters": {
    "exit_direction": "RIGHT",
    "separation_distance_m": 100,
    "next_action": "LOITER"
  }
}
```

Backend işi:

- Ayrılan araçlar için güvenli exit vector ve geçici irtifa/hız profili üret.
- `SPLITTING` sırasında ana sürü slotlarını tekrar hesapla; mevcut `/plan/reform/{mission_id}` davranışını bu handler arkasında kullan veya onun yerine atomik transaction uygula.
- Ayrılan uçaklara yeni child mission/route ver; eski mission üyeliğini ancak fiziksel separation sağlanınca kaldır.
- `next_action`: `LOITER`, `GO_TO_POINT`, `RTB`, `FOLLOW_ROUTE` olabilir.

### 5.7 `GO_TO_POINT`

```json
{
  "type": "GO_TO_POINT",
  "aircraft_ids": [1, 2],
  "parameters": {
    "point": { "lat": 41.0082, "lon": 28.9784, "alt": 1500 },
    "arrival_radius_m": 80,
    "hold_after_arrival": false,
    "allow_auto_launch": false
  }
}
```

Backend işi:

- Havadaki araç için mevcut konumdan SkyPath safe-route üret.
- Araç yerdeyse `allow_auto_launch=false` ile `AIRCRAFT_NOT_AIRBORNE` dön; true ise gerekli taxi/takeoff/climb child commands oluştur.
- Arrival radius içinde route completion event’i üret; `hold_after_arrival=true` ise loiter’a geç.

### 5.8 `GO_TO_TARGET`

```json
{
  "type": "GO_TO_TARGET",
  "aircraft_ids": [1, 2, 3],
  "parameters": {
    "target_id": "target-17",
    "target": { "lat": 40.985, "lon": 29.124, "alt": 1400 },
    "approach_mode": "STANDOFF",
    "standoff_distance_m": 300,
    "heading_constraint_deg": 270,
    "hold_after_arrival": true
  }
}
```

Backend işi:

- Target id sunucuda bulunuyorsa koordinatı server tarafında çöz; frontend koordinatını yalnızca doğrulama/preview için kullan.
- Hedefin üstüne güvenliksiz biçimde gitmek yerine `STANDOFF`, `ORBIT`, `PASS_THROUGH` gibi açık approach mode’lar kullan.
- Moving target desteklenecekse target update’leri versioned olmalı; her küçük konum değişimi yeni plan başlatmamalı, debounce/hysteresis kullanılmalıdır.

### 5.9 `DIVE_NOW`

Bu komut yüksek risklidir. “Hemen” kullanıcı arayüzü önceliğidir; fizik ve emniyet kontrollerinin atlanacağı anlamına gelmez.

```json
{
  "type": "DIVE_NOW",
  "aircraft_ids": [1],
  "priority": "HIGH",
  "parameters": {
    "target": { "lat": 40.99, "lon": 29.11, "alt": 600 },
    "min_agl_m": 150,
    "max_descent_rate_mps": 12,
    "pullout_altitude_msl": 900,
    "post_dive_action": "CLIMB"
  }
}
```

Backend işi:

1. Terrain, no-fly-zone, mission ceiling, stall/load-factor, hız ve minimum AGL kontrolü yap.
2. Güvenli ingress ve pull-out segmenti üret. Yalnızca hedefe düz çizgiyle dalış yasaktır.
3. `DIVE` fazında descent rate, speed limit, bank/load ve pull-out point telemetriye yansır.
4. Safety envelope ihlalinde komutu reddet veya güvenli parametreye clamp et; her clamp `SAFETY_INTERLOCK` event’i üretir.
5. Pull-out tamamlanınca `CLIMB` veya belirtilen post action’a geç.

### 5.10 `RETURN_TO_RUNWAY` / `RTB`

```json
{
  "type": "RETURN_TO_RUNWAY",
  "aircraft_ids": [1, 2, 3],
  "priority": "HIGH",
  "parameters": {
    "airport_id": "LTFM",
    "runway_id": "18R",
    "arrival_altitude_msl": 900,
    "go_around_policy": "AUTO",
    "land_sequentially": true
  }
}
```

Backend işi:

- Havaalanı/pist verisini, runway occupancy’yi, kalan enerji ve yaklaşma rotasını doğrular.
- Her uçak için ayrı arrival slotu üretir; sürü doğrudan tek noktaya inmez.
- SkyPath ile en yakın güvenli yaklaşma noktasına rota üretir, sonra runway-specific approach/flare/touchdown fizik modeline devreder.
- `APPROACH -> LANDING_ROLL -> TAXI_IN -> PARKED_COMPLETE` event zinciri zorunludur.
- Pist dolu, yaklaşma kararsız veya separation bozuksa `GO_AROUND` event’i ve yeniden sequencing üretilir.

## 6. Safety, concurrency ve hata kuralları

### 6.1 Komut çakışması

Aynı aircraft üzerinde iki hareket komutu aynı anda yürüyemez. Backend command lock matrisi tanımlamalıdır:

| Yeni komut | Aktif komut | Davranış |
| --- | --- | --- |
| `RETURN_TO_RUNWAY` | herhangi normal uçuş | Öncelikli; mevcut komutu güvenli iptal/hold ile devralır. |
| `DIVE_NOW` | `APPROACH`/`LANDING_ROLL` | Reddedilir. |
| `FOLLOW_ROUTE` | `GO_TO_POINT` | `SAFE_REPLACE` ise yeni rota hazır olunca devralır. |
| `JOIN_SWARM` | `LEAVE_SWARM` | Çakışma; `409 COMMAND_CONFLICT`. |
| `TAKEOFF` | `TAXI_OUT` | Hold-short’a kadar schedule edilir; hemen runway entry yapmaz. |

### 6.2 Idempotency

- `client_command_id` en az mission ömrü boyunca saklanmalıdır.
- Aynı id + aynı gövde: önceki `command_id` ve durum dönmelidir.
- Aynı id + farklı gövde: `409 IDEMPOTENCY_KEY_REUSED`.

### 6.3 Route versioning

- Her rota değiştiren komut `route_version` artırır.
- Telemetri/event içinde `route_version` taşınır.
- Frontend, eski route packet’i yeni version gelene kadar çizmeye devam eder.
- Hatalı replan eski güvenli rotayı yok edemez.

### 6.4 Emniyet gate’leri

Her handler aşağıdakileri merkezi validator’dan geçirmelidir:

- lat/lon/alt sonlu ve izinli sınırda mı?
- terrain clearance / min AGL?
- no-fly-zone ihlali?
- mission ceiling ve aircraft limitleri?
- batarya/yakıt yeterli mi?
- formation minimum separation?
- pist/ground occupancy?
- aircraft’in geçerli flight phase’i?
- emergency/active alarm varsa komut izinli mi?

Validation sonucu sessiz fallback olmamalı; `REJECTED` veya `SAFETY_INTERLOCK` event’i üretmelidir.

## 7. Telemetri gereksinimleri

Mevcut MAVLink stream konum/fizik için korunur. Aşağıdaki alanlar ya JSON event stream’de ya da yeni `MISSION_STATE`/özel MAVLink mesajında sağlanmalıdır:

```json
{
  "aircraft_id": 1,
  "mission_id": "m_12345678",
  "command_id": "cmd_...",
  "flight_phase": "ROUTE_FOLLOW",
  "command_status": "EXECUTING",
  "route_version": 6,
  "swarm_id": "alpha",
  "formation": "V",
  "formation_slot": 0,
  "grounded": false,
  "runway_id": null,
  "route_progress": 0.42,
  "eta_seconds": 83.5,
  "safety_interlocks": [],
  "state_version": 18
}
```

Frekans:

- Simulation/physics: 50 Hz korunur; MAVLink position UI yayını: 10 Hz.
- Timeline command event: state değiştiğinde anlık; sürekli progress için en fazla 2–5 Hz.
- `/missions/{id}/timeline` replay: bağlantı sonrası eksik eventleri kapatmak için.

## 8. Persistence ve yeniden başlatma

Minimum kalıcı kayıtlar:

- command envelope, idempotency key, status, rejection/failure code
- mission state, member aircraft IDs, swarm membership, route version
- timeline eventleri
- son güvenli aircraft state snapshot

Backend yeniden başlatıldığında iki seçenekten biri açıkça uygulanmalıdır:

1. **Simulation persistence:** aktif mission/command/sim state geri yüklenir ve devam eder.
2. **Explicit abort:** aktif mission’lar `ABORTED_BACKEND_RESTART` event’i alır; frontend bunu net gösterir.

Sessizce mission kaybetmek kabul edilmez.

## 9. Test ve kabul kriterleri

### 9.1 Unit testler

- Her CommandType için Pydantic validation.
- Tüm flight-phase geçişleri; izinli ve yasak geçişler.
- Aynı `client_command_id` idempotency davranışı.
- `expected_state_version` conflict.
- Ground/runway/separation validatorları.
- Route version atomik swap ve planlama hata fallback’i.
- Sürü join/leave slot hesaplama ve timeout.
- Dive safety clamp/reject.

### 9.2 API testleri

- `POST /commands` 202 döner, event sırası doğru gelir.
- Aynı komut iki kez gönderildiğinde çift hareket başlamaz.
- Scheduled command sim time’da başlar, wall-clock’a göre değil.
- `cancel` sonrası event ve aircraft state tutarlıdır.
- WS koptuktan sonra REST replay ile event kaybı kapatılır.

### 9.3 Uçtan uca senaryolar

1. `PARKED -> TAXI -> HOLD_SHORT -> TAKEOFF -> CLIMB -> FOLLOW_ROUTE -> RTB -> LANDING -> TAXI_IN`.
2. Aktif sürüden iki aracın ayrılması, loiter, sonra tekrar güvenli join.
3. Uzun rota planlanırken `RETURN_TO_RUNWAY` gönderilmesi: eski rota güvenli biçimde bırakılır.
4. `DIVE_NOW` terrain/min-AGL ihlalinde reddedilir veya clamp edilir; uçak zemine çarpmaz.
5. Aynı komut iki browser sekmesinden iletilir: yalnızca bir fiziksel yürütme oluşur.
6. Backend restart senaryosunda persistence veya açık abort event’i.

### 9.4 Performans hedefleri

- Sıraya girmeyen basit command validation/publish: p95 < 200 ms.
- Command event’in WebSocket’e ulaşması: p95 < 500 ms.
- 50 Hz simulation loop planlama CPU yükü altında bozulmamalı; UI telemetrisi 10 Hz yayınlanmalı.
- Uzun SkyPath planlama ayrı worker’da kalmalı; command state API event loop’u bloklamamalı.
- Queue delay, planlama süresi, validator süresi ve route packet boyutu ayrı metrikler olarak `/metrics` veya debug endpoint’inde görünmelidir.

## 10. Uygulama sırası

1. Enum/model/event şemalarını ve `POST /commands` idempotency iskeletini kurun.
2. Mission/aircraft state store + timeline event publisher/replay ekleyin.
3. Var olan `POST /plan` akışını `FOLLOW_ROUTE`, `GO_TO_POINT`, `GO_TO_TARGET` handler’larının altına alın; eski endpoint geriye uyumluluk için adapter olarak kalabilir.
4. `CLIMB`, `LOITER`, `RETURN_TO_RUNWAY` command handler’larını ekleyin.
5. `LEAVE_SWARM` ve `JOIN_SWARM` için atomik membership/slot mantığını ekleyin.
6. Airport ground graph verisi sağlandıktan sonra `TAXI`, `TAKEOFF`, `LANDING`, `TAXI_IN` ekleyin.
7. En son `DIVE_NOW`, emergency override, persistence, metrics ve kapsamlı E2E testlerini ekleyin.

## 11. Açık kararlar (uygulamadan önce netleştirilmeli)

- Ground/taxi graph ve runway geometrisi hangi veri kaynağından gelecek?
- Simülasyon mu, gerçek MAVLink araç mı, yoksa ikisini destekleyen bir transport abstraction mı hedefleniyor?
- `DIVE_NOW` operasyonel olarak keşif manevrası mı, saldırı/etki davranışı mı? Safety envelope ve hedef yaklaşımı buna göre kesinleştirilmeli.
- Backend restart’ta active mission persistence mi, explicit abort mu?
- Timeline `execute_at` hangi saat tabanını kullanacak: mevcut `/sim/time` sim clock mı, UTC mi? Öneri: sim clock.
- `RETURN_TO_RUNWAY` yalnızca kalkış yapılan piste mi, yoksa alternatif havaalanına da mı izin verecek?
- Çoklu operatör/rol yetkilendirmesi gerekli mi? Gerekliyse command envelope’a actor identity/audit alanı eklenmelidir.

Bu kararlar netleşmeden frontend’e geçici state/animasyon eklenmemelidir; backend event sözleşmesi önce sabitlenmelidir.