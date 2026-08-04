# Staging Zone Tabanlı Uçak Import ve Ground Operations Planı

> **Durum:** İlk yazıldığında yalnızca inceleme/plandı. **Faz 0 artık uygulandı** (bkz. §8) — `ground_command_bridge.py` eklendi, `main.py`'ye arka plan görevi olarak bağlandı, kabul testleri (`tests/test_ground_command_bridge.py`) yeşil. §1.5-D'deki "POST /commands ile TAXI/TAKEOFF/CLIMB GroundOperationsService'e ulaşmıyor" bulgusu artık geçerli değil; `Code/docs/static-ground-operations.md`'nin satır 22'deki iddiası da artık doğru. Faz 1-5 (staging-zone import şeması) henüz uygulanmadı.

---

## 1. Mevcut Sistem Bulguları

### 1.1 Dosya yolları (bu planı doğrudan ilgilendiren)

**Frontend**
- `Code/frontend/src/engine/aircraftImport.js` — import JSON şeması, doğrulama, template.
- `Code/frontend/src/hooks/useFleetFileIO.js` — dosya okuma → `fleetStore.addMany` çağrısı (`handleAircraftFileChange`, satır 52-78).
- `Code/frontend/src/store/fleetStore.js` — `add`/`addMany` (satır 215-273), entity kimlik üretimi (`nextId`, satır 190), doğrulama (`validateEntities`, satır 64-76).
- `Code/frontend/src/engine/aircraftIdentity.js` — `canonicalizeAircraftSelection` (fleet id ↔ systemId takma adı çözümü).
- `Code/frontend/src/engine/fleetReconciliation.js` (satır 68-100) — birleşik `.id` kuralının belgelendiği yer: `id = systemId ?? fleetStoreId`.
- `Code/frontend/src/config/zoneKinds.js` (satır 11-32) — `GROUND_START` zon türü tanımı ("Staging Zone" adıyla gösterilen, kullanıcı tarafından çizilen zon).
- `Code/frontend/src/components/ZoneDetailsPanel.jsx` (satır 72, 147, 366) — çizilen zonu backend'in statik `staging_zone_id`'sine bağlayan `<select>`.
- `Code/frontend/src/components/MapWindow.jsx` (satır 729-763) — `applyStagingZoneToSimulation`: mevcut tek örnek "toplu staging" akışı (bkz. §1.4).
- `Code/frontend/src/engine/startZonePlacement.js` — çizilen zon içine **backend'e hiç sormadan**, tamamen istemci tarafında koordinat üreten yerleştirici (grid/line/column/ring).
- `Code/proxy/backendAdapter/backendMissionClient.js` (satır 421-542) — `submitCommand`, `stageGroundAircraft`, `engageGroundAircraftCommand`, `fetchGroundInfrastructure`, `fetchGroundAircraft`, `fetchGroundTaxiOptions`, `updateGroundStagingZone`.
- `Code/frontend/src/components/ExpanderPanel.jsx` (satır 184, 369, 439-445) — ground audit event gösterimi ve per-aircraft `REJECTED` gösterimi.
- `Code/frontend/src/hooks/useBackendTelemetryEngine.js` (satır 1199-1240, `dispatchToBackend` satır 747+) — **kritik bulgu, bkz. §1.5.**

**Backend**
- `Code/backend/kinematik/ground_operations.py` (970 satır) — statik altyapı modelleri, `GroundOperationsService` (staging/taxi/takeoff/climb state machine).
- `Code/backend/kinematik/command_service.py` — `CommandType`/`TaxiParameters`/`TakeoffParameters`/`ClimbParameters`, `CommandService.submit`/`process_due`.
- `Code/backend/kinematik/routes.py` (satır ~1090-1250) — `/ground/*` ve `/commands` endpointleri.
- `Code/backend/kinematik/operational_store.py` — kullanıcı çizim (`DRAWING_TYPES`) deposu; ground_operations'tan tamamen bağımsız.
- `Code/backend/kinematik/tests/test_ground_operations.py` (218 satır) — staging/taxi/takeoff testleri.
- `Code/docs/static-ground-operations.md` — mevcut (ama kısmen **yanlış/eskimiş**, bkz. §1.5) mimari özet dokümanı.

### 1.2 Mevcut veri modelleri (backend, `ground_operations.py`)

```python
class ParkingSlot(BaseModel):
    slot_id: str
    point: GeoPoint
    taxi_node_id: str          # <-- her slot kendi taxi node'una bağlı

class StagingZoneRecord(BaseModel):
    staging_zone_id: str
    airport_id: str
    name: str
    boundary: list[GeoPoint] = Field(min_length=3)
    parking_slots: list[ParkingSlot] = Field(min_length=1)
    linked_runway_ids: list[str] = Field(min_length=1)
    default_loiter_pattern: DefaultLoiterPattern = Field(default_factory=DefaultLoiterPattern)

class GroundAircraftState(BaseModel):
    aircraft_id: str
    airport_id: str
    swarm_id: str | None = None
    staging_zone_id: str        # zorunlu — staging'siz uçak var olamaz
    parking_slot_id: str        # zorunlu
    current_node_id: str        # zorunlu — slot.taxi_node_id'den geliyor
    position: GeoPoint          # zorunlu — slot.point'ten geliyor
    phase: GroundPhase = GroundPhase.PARKED
    ...
```

Seed veri (`default_ground_sites()`): `TR-MARMARA-01` havalimanı, tek staging zone `stg-marmara-01` (8×8 = **64 park slotu**, `PARK-01`..`PARK-64`, satır 0-3 → `APRON-A`, satır 4-7 → `APRON-B`), 6 taxi node, 5 taxi segment, tek pist `RWY-09-27` (`hold_short_node_id="HOLD-09"`, `max_queue=64`).

Kapasite ayrı bir alan değil — `len(zone.parking_slots)` olarak hesaplanıyor.

### 1.3 Bulunan endpointler

| Route | Method | İş |
|---|---|---|
| `GET /ground/infrastructure` | — | `AirportGroundSite[]` (statik katalog) |
| `GET /ground/aircraft` | — | `{aircraft, runways, staging_zones, history}` |
| `GET /ground/taxi-options` | — | taksi seçenekleri |
| `GET /ground/status` | — | `/ground/aircraft` ile aynı şekil |
| `PATCH /ground/staging-zones/{id}` | — | zon ayarı güncelle (runway linki, loiter deseni) |
| **`POST /ground/aircraft/stage`** | — | `StageAircraftRequest{aircraft_id, staging_zone_id, parking_slot_id?}` → `GroundAircraftState` |
| `POST /ground/aircraft/engage-command` | — | havadaki komuta geçiş (idempotent) |
| `POST /commands` | — | `CommandService.submit()` — **yalnızca kaydeder, ground_operations'ı hiç çağırmaz** (bkz. §1.5) |

`GroundOperationError` her yerde HTTP **409** olarak dönüyor (`{"detail": "<mesaj>"}`), 404 kullanılmıyor (bilinmeyen zon dahi 409).

### 1.4 Var olan akışın kısa açıklaması

Bugün "backend zon içinde boş slot seçer" davranışı **zaten var**, ama yalnızca **sonradan** (import değil, önceden oluşturulmuş uçak için) ve **tek tek** çağrılıyor:

1. Operatör haritada bir "Staging Zone" (`GROUND_START` türünde çizim) çizer.
2. Uçak(lar) bu çizime `assignedStartZoneId` ile atanır (frontend-only ilişki).
3. Operatör `ZoneDetailsPanel.jsx`'ten bu çizimi backend'in statik `staging_zone_id`'sine (`stg-marmara-01`) manuel olarak bağlar (`staticGroundStagingZoneId` alanı).
4. "Simülasyona Uygula" tetiklenince `MapWindow.jsx#applyStagingZoneToSimulation` (satır 729-763), o zona atanmış **her uçak için ayrı ayrı** `stageGroundAircraft({aircraft_id, staging_zone_id})` çağırır (`Promise.allSettled` ile, **parking_slot_id vermeden** → backend ilk-boş-slot seçer), sonuçları `results.map(...→failures[])` ile toplayıp kısmi-başarı mesajı gösterir.

Bu **zaten §5'te önerilecek "toplu staging" desenine çok yakın bir prototip** — yeni import akışı bu deseni tekrar keşfetmek yerine genişletebilir.

### 1.5 Mevcut eksikler ve çakışmalar (kritik bulgular)

**(A) Import akışı backend'e hiç dokunmuyor.** `useFleetFileIO.js#handleAircraftFileChange` tamamen senkron bir `FileReader` akışıdır; `fleetStore.addMany(...)` çağrısından sonra **hiçbir backend isteği yapılmaz**. Bugün import edilen bir uçak, `MapWindow.jsx` başka bir yerde manuel olarak "Simülasyona Uygula" tetiklenene kadar backend'de **staged değildir** (`GroundOperationsService._aircraft` sözlüğünde karşılığı yoktur).

**(B) `position` frontend katmanında zorunlu, ama store katmanında değil.** `aircraftImport.js#parseAircraftImportPayload` (satır 75-77) `position`'ı sert şekilde zorunlu kılıyor ve reddediyor. Ama `fleetStore.add` (satır 215-236) `position: null` ile entity oluşturmayı zaten destekliyor ve test ediliyor (`fleetStore.test.js`, `store.add("aircraft", {systemId: N})` — pozisyonsuz, satır 38/60-61/98-99/152). Yani **kısıtlama yalnızca `aircraftImport.js`'in kendi doğrulama katmanında**, mimari bir zorunluluk değil.

**(C) "Staging Zone" iki farklı, birbirinden manuel bağlanan kavram.** Frontend'in `assignedStartZoneId`'i her zaman **kullanıcı tarafından çizilen zon**'un id'sidir (örn. `"zone-3"`), backend'in statik `staging_zone_id`'si değil (örn. `"stg-marmara-01"`). Bu ikisi arasındaki köprü, çizilen zonun `properties.staticGroundStagingZoneId` alanına operatörün **elle** girdiği bir referanstır. Kullanıcının import JSON'ında önerdiği `stagingZoneId` alanının **hangi ID'yi temsil ettiği açıkça karara bağlanmalı** (bkz. §2 ve §3 — bu planda backend statik ID'si olarak ele alınıyor, gerekçesi §2'de).

**(D) EN KRİTİK BULGU — `POST /commands` ile gönderilen TAXI/TAKEOFF/CLIMB, `GroundOperationsService`'e hiç ulaşmıyor.** `command_service.py`'deki `CommandType.TAXI/TAKEOFF/CLIMB` ve ilgili parametre modelleri (`TaxiParameters` vb.) sadece **doğrulama/şema** katmanı olarak var; `CommandService.submit()` yalnızca kaydı saklar ve `COMMAND_ACCEPTED` event'i üretir — **`GroundOperationsService.start_taxi/start_takeoff/start_climb`'i hiçbir yerden çağırmaz.** `CommandService.process_due()` (dokümantasyonuna göre tam da bu köprüyü kurması gereken metod) repo genelinde **yalnızca kendi birim testinde** çağrılıyor; `main.py`'de arka planda çalışan bir döngüsü yok. Bunu doğrudan grep ile teyit ettim: `start_taxi`/`start_takeoff`/`start_climb`'in tek çağıranı `test_ground_operations.py`.
  - **Ayrıca:** `Code/docs/static-ground-operations.md` (satır 22) *"POST /commands with TAXI or TAKEOFF drives the state machine through the existing command service and timeline replay"* diyor — bu **doğru değil / eskimiş dokümantasyon**, kodda karşılığı yok. Bu plan hayata geçirilirken bu dokümanın da düzeltilmesi gerekiyor.
  - **Fiilen çalışan taksi/kalkış yolu tamamen farklı bir sistemdir:** Haritada elle çizilen Taxi/Takeoff (`useGroundPhaseTool.js` → `GroundPhaseDrawLayer.jsx`), `engine.sendTaxi`/`sendTakeoff`'u çağırır; bunlar da `useBackendTelemetryEngine.js`'teki `dispatchToBackend`'e gider — bu fonksiyon **`POST /plan`'i** (eski, staging-zone/parking-slot/hold-short/runway-queue **kavramı olmayan**, salt fizik tabanlı `mission_tasks.py`/`physics.py#CoordinatedUAVEngine` mission-planlama hattı) çağırır. Yani **bugün ekranda gördüğünüz taksi/kalkış davranışı `GroundOperationsService`'in state machine'inden GEÇMİYOR.**
  - **Sonuç:** Bu planın hedeflediği "staging zone → parking slot → o slotun taxi node'undan taksi → hold-short → runway queue'lu takeoff" zincirinin **uçtan uca gerçekten çalışması için**, yalnızca import şemasını değiştirmek yetmez — `/commands` (veya eşdeğer bir tetikleyici) ile `GroundOperationsService` arasındaki **eksik köprünün de kurulması gerekir.** Bu, §4/§6/§8'de ayrı, açıkça işaretlenmiş bir ön koşul (Faz 0) olarak ele alınıyor.

**(E) Toplu (batch) staging endpoint'i yok.** `stage_aircraft` tek `aircraft_id` alır. Bugünkü tek örnek (`applyStagingZoneToSimulation`) N kez tek-tek çağırıp `Promise.allSettled` ile birleştiriyor — gerçek bir backend batch endpoint'i değil.

**(F) `stage_aircraft`'ın idempotency'sinde bir kenar durumu var.** Aynı `aircraft_id`+aynı `staging_zone_id`+`PARKED` fazındaysa no-op (aynı slotu korur) — ama istek **farklı bir `parking_slot_id`** talep etse bile bu sessizce yok sayılır (mevcut slot korunur, hata verilmez). Ayrıca `TAXI_HOLD` fazındaki bir uçak "yeniden staging"e izin veriyor ve bu, `swarm_id` gibi diğer alanları sıfırlayarak state'in tamamen üzerine yazılmasına yol açıyor (mevcut `existing` değişkeni bu ikinci dalda bir daha okunmuyor). Bu, yeni kod tarafından miras alınacak, bilinen bir davranış — değiştirmek bu planın kapsamı dışında ama **dokümante edilmesi gerekiyor.**

---

## 2. Kavram ve Kimlik Sözleşmesi

| Kimlik | Sahibi / üretildiği yer | Örnek değer | API'de nasıl taşınır |
|---|---|---|---|
| **Frontend UI staging zone ID** | Frontend `drawingStore` — kullanıcının haritada çizdiği `GROUND_START` türü zon | `"zone-3"` | `fleetStore` entity'sinde `properties.assignedStartZoneId`; backend'e **hiç gönderilmez** |
| **Backend static staging zone ID** | Backend `ground_operations.py#default_ground_sites()` — sabit, kod içinde seed edilen katalog | `"stg-marmara-01"` | `StageAircraftRequest.staging_zone_id`, `GroundAircraftState.staging_zone_id`; frontend'de çizilen zonun `properties.staticGroundStagingZoneId` alanında **operatörün elle girdiği** referans olarak saklanır |
| **Fleet entity ID** | Frontend `fleetStore` — otomatik sayaç (`nextId`) veya import'ta açıkça verilen `properties.id` | `"aircraft-7"` | Backend'e `aircraft_id` olarak gönderilirken `fleetEntityId ?? id` önceliğiyle seçilir |
| **MAVLink / system ID** | Frontend `fleetStore` `properties.systemId` (1-255, benzersiz) — import JSON'ında `systemId` alanı | `2` | UI birleşik kimliği `.id = systemId ?? fleetStoreId` (`fleetReconciliation.js`); backend'e ayrı bir alan olarak gönderilmez, yalnızca `aircraft_id` string'i içinde dolaylı yer alabilir |
| **Parking slot ID** | Backend, `StagingZoneRecord.parking_slots[].slot_id` (seed) | `"PARK-01"` | `StageAircraftRequest.parking_slot_id` (istek, opsiyonel); `GroundAircraftState.parking_slot_id` (yanıt, her zaman dolu) |
| **Taxi node ID** | Backend, `AirportGroundSite.taxi_nodes[].node_id` (seed) | `"APRON-A"`, `"HOLD-09"` | `GroundAircraftState.current_node_id` (staging anında `slot.taxi_node_id`'den otomatik set edilir); `TAXI` isteğinde `start_node_id` **opsiyonel bir doğrulama echo'su**dur (backend state'iyle uyuşmazsa reddedilir, uyuşuyorsa/`None` ise rotanın gerçek kaynağı yine `state.current_node_id`'dir) |
| **Runway ID** | Backend, `AirportGroundSite.runways[].runway_id` (seed) | `"RWY-09-27"` | `TakeoffParameters.runway_id`; `StagingZoneRecord.linked_runway_ids` |

**Karar (bu plan için varsayım olarak işaretlenmiştir — bkz. §4 kısıt notları):** Kullanıcının örnek JSON'ındaki `stagingZoneId`, **backend'in statik `staging_zone_id`'sini** temsil etmelidir (yani `"stg-marmara-01"`), frontend'in çizilen-zon id'sini değil. Gerekçe: kullanıcı "backend staging zone içindeki uygun boş parking slotunu otoriter olarak seçmeli" diyor — bu doğrudan `stage_aircraft`'ın zaten uyguladığı davranış, ve o fonksiyon yalnızca backend statik `staging_zone_id` kabul ediyor. Frontend'in çizilen-zon kavramı bu akışın **dışında tutulmalı** (import edilen bir uçağın haritada önceden çizilmiş bir zona atanmış olması gerekmiyor).

---

## 3. Önerilen Import JSON Sözleşmesi

```json
{
  "aircraft": [
    { "name": "Falcon Two", "systemId": 2, "stagingZoneId": "stg-marmara-01" },
    { "name": "Falcon Three", "systemId": 3, "stagingZoneId": "stg-marmara-01", "parkingSlotId": "PARK-05" },
    { "name": "Falcon Four", "systemId": 4, "position": [39.94, 32.87] },
    { "name": "Falcon Five", "systemId": 5, "stagingZoneId": "stg-marmara-01", "position": [39.9334, 32.8597] }
  ]
}
```

`parkingSlotId` opsiyonel — verilirse `StageAircraftRequest.parking_slot_id` olarak iletilir (belirli bir slota sabitleme); verilmezse backend ilk-boş-slotu seçer (bugünkü `stage_aircraft` davranışı, değişiklik gerekmiyor).

### Durum matrisi

| Durum | Davranış |
|---|---|
| **Yalnızca `position`** | Bugünkü davranışla **birebir geriye uyumlu** — backend'e staging isteği hiç gönderilmez, uçak doğrudan verilen koordinatta oluşturulur (mevcut kod yolu değişmeden çalışır). |
| **Yalnızca `stagingZoneId`** | Uçak `position: null` ile fleetStore'a eklenir (§1.5-B'de gösterildiği gibi bu zaten desteklenen bir store durumu); import akışı hemen ardından backend'e `POST /ground/aircraft/stage` çağırır; başarılı yanıttaki `position`/`parking_slot_id`/`phase` fleetStore'a geri yazılır (bkz. §4, "ASSIGN PARKING SLOT" adımı). |
| **Hem `position` hem `stagingZoneId`** | **Backend otoriter olmalı** (kısıt: "park slotu... frontend tarafından belirlenmemeli"). `position` yalnızca staging isteği başarısız olursa devreye giren bir **fallback/geçici görüntü** olarak kullanılabilir (aşağıya bkz.), ama staging başarılı olduğunda backend'in döndürdüğü `position` her zaman kazanır ve fleetStore'daki değer bununla üzerine yazılır. Bu, iki değer çakıştığında hangisinin geçerli olacağını gösterme kararını da beraberinde getirir — kullanıcıya "verdiğiniz konum yok sayıldı, backend X konumunu atadı" bilgisi (uyarı seviyesinde, hata değil) gösterilmesi önerilir. |
| **Hiçbiri yok** | Import reddedilir — bu, bugünkü `"position" is required...` hatasının yerini alacak yeni mesaj: `"name" (X): either "position" or "stagingZoneId" is required.` |
| **Geçersiz `stagingZoneId`** | Backend `409 Staging zone <id> was not found.` döner; frontend bu kaydı **başarısız** olarak işaretler (bkz. §5 kısmi-başarı modeli), diğer kayıtları etkilemez. |
| **Kapasitesi dolu staging zone** | Backend `409 Staging zone <id> has no free parking slot (capacity <n>).` döner; aynı şekilde tek kaydı başarısız yapar, batch'in geri kalanını etkilemez. |

---

## 4. Hedef İş Akışı

```
IMPORT → VALIDATE → CREATE FLEET ENTITY → STAGE AIRCRAFT → ASSIGN PARKING SLOT
→ PARKED → TAXI → HOLD_SHORT → TAKEOFF QUEUE → TAKEOFF → CLIMB → POST-TAKEOFF ACTION
```

> **Ön koşul uyarısı:** Adımlar TAXI'den itibaren, §1.5-D'de tarif edilen köprü (Faz 0, §8) kurulmadan **gerçek bir komut dispatch'i olarak çalışmaz** — bugün yalnızca `GroundOperationsService`'in birim-test-doğrulanmış, ama HTTP'den ulaşılamayan iç mantığı olarak var olurlar. Aşağıdaki tablo, o köprü kurulduktan SONRAKİ hedef durumu tarif eder.

| Adım | Frontend sorumluluğu | Backend sorumluluğu | Hata/ret koşulları | Üretilen event(ler) | Kalıcı state güncellemesi |
|---|---|---|---|---|---|
| **IMPORT** | Dosyayı okur (`FileReader`), JSON'ı parse eder | — | Bozuk JSON, boş dizi, geçersiz kayıt şekli | — | — |
| **VALIDATE** | Her kayıt için: `name` zorunlu; `position` **veya** `stagingZoneId`'den en az biri zorunlu; `systemId` 1-255 aralığı; `parkingSlotId` yalnızca `stagingZoneId` ile birlikte anlamlı | — (bu adım tamamen frontend'de, backend'e istek atılmadan önce) | Yukarıdaki alan kuralları ihlal edilirse **tüm import** reddedilir (mevcut `parseAircraftImportPayload` "ya hep ya hiç" felsefesi korunur — kısmi geçersiz şekil importu başlatmaz) | — | — |
| **CREATE FLEET ENTITY** | `fleetStore.addMany(...)` — `stagingZoneId` olan kayıtlar için `position: null` ile oluşturulur | — | `systemId` çakışması (`validateEntities`) | — | fleetStore'da yeni `aircraft` entity'leri, `properties.pendingStagingZoneId` gibi geçici bir işaretle (bkz. not) |
| **STAGE AIRCRAFT** | `stagingZoneId`'i olan her yeni entity için `POST /ground/aircraft/stage` çağırır (N ayrı istek — bkz. §5 batch tartışması) | `GroundOperationsService.stage_aircraft()`: zonu bulur, boş slot seçer (veya `parkingSlotId` verildiyse onu dener) | Bilinmeyen zon → 409 `"...was not found."`; kapasite dolu → 409 `"...has no free parking slot..."`; aircraft_id zaten farklı fazda → 409 `"...cannot be re-staged while moving."` | `STAGING_APPLIED` (audit) | `GroundAircraftState` oluşturulur: `staging_zone_id`, `parking_slot_id`, `current_node_id=slot.taxi_node_id`, `position=slot.point`, `phase=PARKED` |
| **ASSIGN PARKING SLOT** | Backend yanıtındaki `position`/`parking_slot_id`/`phase`'i alır, `fleetStore.update(id, {position, properties: {parkingSlotId, groundPhase}})` ile yazar | (STAGE AIRCRAFT ile aynı çağrının yanıtı — ayrı bir adım değil, response'un frontend'e yansıtılması) | İstek reddedilirse (§ önceki satır) bu adım atlanır, kayıt "başarısız" listesine eklenir | — | fleetStore entity'sinde artık backend-authoritative `position` var; `pendingStagingZoneId` geçici işareti temizlenir |
| **PARKED** | Haritada uçağı backend'in verdiği konumda gösterir | `phase=PARKED` zaten set (önceki adımda) | — | — | — |
| **TAXI** | Operatör bir TAXI komutu tetikler (**önerilen**: `destination_node_id` seçimiyle, `start_node_id` GÖNDERMEDEN — backend zaten `state.current_node_id`'den başlıyor) | `GroundOperationsService.start_taxi()` — rota `state.current_node_id`'den (yani staging'de atanan slotun taxi node'undan) hesaplanır | Bilinmeyen `destination_node_id`; `PARKED` dışında bir fazdaysa reddedilir; `hold_short=True` ise hedef bir hold-short node olmalı | `GROUND_PHASE_CHANGED` (`TAXIING`) | `phase=TAXI_OUT`, `active_route`/`remaining_route` set edilir |
| **HOLD_SHORT** | — (backend zamanına göre otomatik ilerler) | Taksi rotası tamamlanınca `tick()` fazı `HOLD_SHORT`'a çeker | — | `GROUND_PHASE_CHANGED` tamamlanma event'i | `phase=HOLD_SHORT`, `wait_reason="AWAITING_TAKEOFF_COMMAND"` |
| **TAKEOFF QUEUE** | Operatör TAKEOFF komutu tetikler (`runway_id` seçilir) | `start_takeoff()`: `_require_aircraft(phase=QUEUED_FOR_TAKEOFF döngüsünden ÖNCE state'i doğrula)`, `zone.linked_runway_ids` kontrolü, `current_node_id == runway.hold_short_node_id` kontrolü, pist kuyruk kapasitesi | Zon bu pist ile bağlı değilse → per-aircraft `"REJECTED: STAGING_NOT_LINKED_TO_<runway_id>"`; hold-short'ta değilse → `"REJECTED: NOT_AT_HOLD_SHORT_<node>"`; kuyruk doluysa → `"REJECTED: RUNWAY_QUEUE_FULL (...)"` | `RUNWAY_QUEUE_ENTERED` | `active_command_id` set, `wait_reason="RUNWAY_SEPARATION"` |
| **TAKEOFF** | — | Sıradaki uçak için roll başlar, `takeoff_roll_seconds` sonra `INITIAL_CLIMB` | Pist `active=False` ise en baştan reddedilir | `GROUND_PHASE_CHANGED` (`TAKING_OFF`, `INITIAL_CLIMB`) | irtifa, konum enterpolasyonla ilerler (önceki oturumda doğrulandı) |
| **CLIMB** | (kalkış otomatik `AIRBORNE_LOITER`'a bağlanır; ek CLIMB komutu operatör tarafından ayrıca tetiklenebilir) | `start_climb()` | `LOITERING` dışında bir fazdaysa reddedilir; hedef irtifa mevcut irtifadan düşükse reddedilir | `GROUND_PHASE_CHANGED` (`CLIMBING`) | `phase=CLIMBING`, irtifa lineer enterpole edilir |
| **POST-TAKEOFF ACTION** | Sırada bekleyen bir Timeline görevi varsa (bu oturumda eklenen `_finish_command_or_loiter` zincirlemesi) | Bekleyen görev yoksa `LOITERING`'e döner, varsa `EXECUTING_COMMAND`'a doğrudan geçer | — | `COMMAND_CHAIN_READY` veya loiter girişi | — |

**Not (fleetStore geçici işaret önerisi):** `stagingZoneId` verilmiş ama henüz backend yanıtı gelmemiş bir entity için `properties.pendingStagingZoneId = "<zone>"` gibi geçici bir alan önerilir — UI bu süre boyunca "Staging..." rozeti gösterebilir, `position: null` olduğu için `AircraftLayer` gibi tüketiciler onu atlar (mevcut `position: null` sözleşmesiyle zaten uyumlu, bkz. §1.5-B).

---

## 5. API Değişiklikleri

### 5.1 Yeni/değişecek endpoint önerisi

**Tercih edilen: yeni bir toplu staging endpoint'i**, `POST /ground/aircraft/stage-batch`:

```json
// İstek
{
  "requests": [
    {"aircraft_id": "aircraft-7", "staging_zone_id": "stg-marmara-01"},
    {"aircraft_id": "aircraft-8", "staging_zone_id": "stg-marmara-01", "parking_slot_id": "PARK-05"},
    {"aircraft_id": "aircraft-9", "staging_zone_id": "stg-unknown"}
  ]
}
```

```json
// Yanıt — HTTP 200 (kısmi başarı da 200 döner; başarısızlıklar gövdede raporlanır, bkz. gerekçe)
{
  "outcomes": {
    "aircraft-7": {"status": "APPLIED", "state": { "...GroundAircraftState..." }},
    "aircraft-8": {"status": "APPLIED", "state": { "...GroundAircraftState..." }},
    "aircraft-9": {"status": "REJECTED", "error": "Staging zone stg-unknown was not found."}
  }
}
```

**Gerekçe — neden yeni endpoint, neden mevcut `stage_aircraft`'ı N kez çağırmıyoruz:** §1.5-E'de gösterildiği gibi bugün zaten N-ayrı-çağrı deseni var (`applyStagingZoneToSimulation`) ve çalışıyor — teknik olarak import akışı da aynısını yapabilir, **hiçbir backend değişikliği gerekmez.** Ama:
1. N ayrı HTTP round-trip'i (büyük filo importlarında yavaş).
2. Backend'de kilit (`self._lock`) her çağrıda ayrı ayrı alınıp bırakılıyor — aynı zonun kapasitesi için N istek arasında **yarış durumu** riski var (iki paralel import aynı son boş slotu "görebilir").
3. Mevcut `outcomes: dict[str,str]` deseni (§1.5, `start_takeoff`/`begin_airborne_command`'da kullanılan "ev tarzı") backend'de zaten var ve test edilmiş — yeni endpoint bunu birebir taklit ederek (`"APPLIED"` / `"REJECTED: ..."`) hem tutarlı hem de frontend'in `ExpanderPanel.jsx`'teki mevcut `outcome.startsWith("APPLIED")` ayrıştırma mantığıyla **doğrudan uyumlu** olur.

Bu nedenle önerilen: `GroundOperationsService`'e yeni bir `stage_aircraft_batch(requests: list[StageAircraftRequest]) -> dict[str, GroundAircraftState | GroundOperationError]` metodu — **tek kilit altında**, sırayla işler, her biri için `stage_aircraft`'ın iç mantığını (kopyalanmış/refactor edilmiş) uygular, sonuçları `outcomes` sözlüğünde biriktirir. Böylece kapasite kontrolü batch içinde de doğru işler (örn. son 1 boş slotu isteyen 2 kayıttan yalnızca 1'i kazanır, ikincisi düzgün `REJECTED` alır — N-ayrı-çağrı deseninde bu doğru çalışır zaten çünkü senkron/sıralı ise, ama paralel `Promise.allSettled` kullanılırsa yarış riski taşır).

**Alternatif (daha düşük efor, daha düşük garanti):** Yeni backend endpoint'i yazmadan, import akışını `applyStagingZoneToSimulation`'daki gibi **frontend'de sıralı** (paralel değil, `for...of` + `await`) N-çağrı ile yapmak. Yarış riski ortadan kalkar (sıralı olduğu için), ama N round-trip performans dezavantajı kalır ve backend'de tek-kilit garantisi yerine "istemci sırayla çağırıyor" varsayımına dayanır (başka bir istemci aynı anda staging yaparsa yine yarış olur). **Bu plan, küçük filolar için bu alternatifin Faz 1'de geçici çözüm olarak kabul edilebileceğini, ama Faz 2'de gerçek batch endpoint'ine geçilmesini önerir** (bkz. §8).

### 5.2 Idempotency yaklaşımı

Mevcut `stage_aircraft` no-op kuralı (aynı `aircraft_id`+aynı `staging_zone_id`+`PARKED` fazı → mevcut state'i değişmeden döndür) **batch endpoint'ine de aynen taşınmalı.** Aynı import dosyasının tekrar çalıştırılması: zaten staged olan uçaklar için no-op (yanıt `"APPLIED"`, state değişmez), henüz staged olmayanlar için normal staging.

`command_service.py`'nin `client_command_id` + fingerprint deseni (§ araştırma bulgusu) bu senaryo için **fazla** — staging bir "komut" değil, doğrudan bir state-kurma çağrısı; mevcut dar "hedef state zaten aynıysa no-op" kuralı yeterli ve tutarlı.

### 5.3 Hata kodları

Mevcut kural korunur: `GroundOperationError` → HTTP 409, `{"detail": "<mesaj>"}`. Batch endpoint'i için: **istek şekli** geçersizse (örn. `requests` boş dizi) HTTP 400; batch içindeki **tekil** hatalar HTTP seviyesinde değil, yanıt gövdesindeki `outcomes[...].status="REJECTED"` ile raporlanır (yani tüm batch'in HTTP durumu, en az bir kayıt başarılıysa 200'dür — bu, `start_takeoff`'un "bazı uçaklar reddedilse bile komut kabul edilir" felsefesiyle tutarlı).

### 5.4 Batch import için transaction / partial-success kararı

**Karar: Partial-success (all-or-nothing DEĞİL).** Gerekçe: (a) kullanıcının kısıt listesi zaten "bazı uçakların staging'i başarısız olursa ne yapılmalı" sorusunu soruyor ve mevcut `applyStagingZoneToSimulation` örneği zaten partial-success modelini kullanıyor; (b) `start_takeoff`/`begin_airborne_command` gibi tüm mevcut batch-benzeri backend akışları partial-success; (c) all-or-nothing, 64 slotluk bir zona 65 uçak import edilmeye çalışıldığında **1 hatalı kayıt yüzünden 64 geçerli kaydın da reddedilmesine** yol açar — kullanıcı deneyimi açısından kötü.

`fleetStore.addMany` seviyesinde de aynı felsefe: entity oluşturma (VALIDATE sonrası) zaten "ya hep ya hiç" (şekil hatası varsa hiçbiri oluşturulmaz), ama STAGE AIRCRAFT adımı entity'ler oluşturulduktan SONRA, her biri bağımsız sonuçlanır.

---

## 6. Dosya Bazlı Uygulama Planı

### Backend

| Dosya | Neden değişecek | Eklenecek/değişecek | Veri dönüşümü | Geriye dönük uyumluluk |
|---|---|---|---|---|
| `ground_operations.py` | Batch staging + (Faz 0) komut köprüsü | `stage_aircraft_batch()` metodu (mevcut `stage_aircraft`'ın iç mantığını `_stage_one(...)` gibi özel bir yardımcıya çıkarıp hem tekil hem batch'in onu çağırması önerilir — kod tekrarını önler) | `list[StageAircraftRequest]` → `dict[str, GroundAircraftState \| GroundOperationError]` | Mevcut `stage_aircraft()` tekil metodu **değişmeden** kalır (var olan çağıranlar — `applyStagingZoneToSimulation` — etkilenmez) |
| `routes.py` | Yeni endpoint + (Faz 0) commands→ground_operations köprüsü | `POST /ground/aircraft/stage-batch` handler'ı; (Faz 0) `/commands` handler'ının veya yeni bir arka plan döngüsünün `GroundOperationsService`'i çağırması | `BatchStageRequest` (yeni Pydantic model) → `stage_aircraft_batch()` çağrısı → yanıt serileştirme | Yeni route eklemek, mevcut route'ları etkilemez |
| `command_service.py` | (Faz 0) `process_due()`'nun gerçekten çağrılması gerekiyor | Yok (mevcut `process_due` API'si yeterli) — asıl değişiklik `main.py`'de arka plan döngüsü eklemek | — | Riskli alan: `process_due` ile `GroundOperationsService` metodlarını eşleştiren yeni bir dispatch fonksiyonu (`_dispatch_ground_command` gibi) yazılmalı — bu, bu planın kapsamındaki en büyük "yeni kod" parçası |
| `tests/test_ground_operations.py` | Batch senaryoları | Yeni test sınıfı/metodları (§7) | — | Mevcut testler değişmez, yalnızca eklenir |

### Frontend

| Dosya | Neden değişecek | Eklenecek/değişecek | Veri dönüşümü | Geriye dönük uyumluluk |
|---|---|---|---|---|
| `engine/aircraftImport.js` | `position` artık koşullu zorunlu olmalı | `isValidPosition` çağrısı `stagingZoneId` varsa atlanır; yeni `isValidStagingZoneId` (string, boş değil) kontrolü; hata mesajı güncellenir (`"either position or stagingZoneId is required"`) | `aircraftAddArgsFromImportRecord`'a `stagingZoneId`/`parkingSlotId` alanlarının properties'e taşınması (`pendingStagingZoneId`, `pendingParkingSlotId` gibi) eklenir; `position` yoksa `[null, null]` yerine gerçek `null` döndürülmeli (fonksiyon imzası küçük bir değişiklik gerektirir) | `position`-only kayıtlar **tamamen değişmeden** çalışmaya devam eder |
| `hooks/useFleetFileIO.js` | Import artık backend'e staging isteği atmalı | `handleAircraftFileChange` (veya ondan çağrılan yeni bir `stageImportedAircraft` fonksiyonu) — `stagingZoneId`'i olan kayıtlar için `stageGroundAircraft`/`stageGroundAircraftBatch` çağrısı, yanıtı `fleetStore.update(...)` ile yazma, kısmi hataları `setAircraftImportError`'a benzer yeni bir state'te (örn. `setAircraftStagingWarnings`) toplama | senkron akış → asenkron (`async handleAircraftFileChange`) | `stagingZoneId` içermeyen importlar için bu yeni kod yolu hiç tetiklenmez |
| `@proxy/backendAdapter/backendMissionClient.js` | Yeni endpoint client'ı | `stageGroundAircraftBatch(requests, apiBaseUrl)` — mevcut `stageGroundAircraft`'la aynı hata deseni (`detail` çıkar, `Error` fırlat) | — | Mevcut `stageGroundAircraft` değişmeden kalır |
| `components/MapWindow.jsx` (opsiyonel, Faz 2) | `applyStagingZoneToSimulation`'ı yeni batch endpoint'ini kullanacak şekilde sadeleştirme | N-ayrı-`Promise.allSettled` yerine tek `stageGroundAircraftBatch` çağrısı | — | Davranışsal olarak eşdeğer olmalı (aynı kısmi-başarı mesajları) — **isteğe bağlı**, bu plan zorunlu kılmıyor |
| `Code/docs/static-ground-operations.md` | Yanlış/eskimiş iddiayı düzeltme | Satır 22'deki "`POST /commands` with TAXI/TAKEOFF drives the state machine" cümlesi, Faz 0 tamamlanana kadar kaldırılmalı veya "planned, not yet wired" olarak işaretlenmeli | — | Salt dokümantasyon |

---

## 7. Test Planı

| # | Senaryo | Katman | Beklenen |
|---|---|---|---|
| 1 | `stagingZoneId` ile başarılı import | Frontend (`aircraftImport.test.js`) + Backend (`test_ground_operations.py`, yeni batch testi) | Uçak `position: null` ile oluşturulur → staging isteği sonrası `position` backend'in verdiği slot noktasıyla güncellenir |
| 2 | Boş slotun backend tarafından atanması | Backend | `parking_slot_id` verilmeden staging → yanıtta ilk-boş slot dolu, `current_node_id` o slotun `taxi_node_id`'si |
| 3 | Kapasite dolu staging zone | Backend | Zonun tüm slotları doluyken yeni istek → `409 "...has no free parking slot (capacity N)."`; batch'te bu tek kayıt `REJECTED`, diğerleri etkilenmez |
| 4 | Bilinmeyen staging zone ID | Backend + Frontend | `409 "...was not found."`; frontend import özet ekranında bu kayıt "başarısız" listelenir, diğer kayıtlar başarıyla import edilir |
| 5 | Tekrar import / idempotency | Backend | Aynı `aircraft_id`+zon ile ikinci `stage_aircraft`/batch çağrısı → no-op, aynı `parking_slot_id` döner, yeni audit event üretilmez (veya üretilirse de state değişmez) |
| 6 | Position tabanlı eski import uyumluluğu | Frontend | `stagingZoneId` içermeyen, yalnızca `position` olan bir import dosyası → mevcut davranışla bit-bit aynı sonuç (backend'e hiç istek atılmaz) |
| 7 | Taxi'nin park slotundan başlaması | Backend | Staged bir uçak için `start_taxi(start_node_id=None, destination_node_id=...)` → rota `slot.taxi_node_id`'den başlar (mevcut `test_taxi_chain_exposes_backend_waypoint_progress_and_stable_loiter`'ın staging-zone-import bağlamında tekrarı) |
| 8 | Hold-short öncesi takeoff reddi | Backend | `HOLD_SHORT` fazına ulaşmamış bir uçak için `start_takeoff` → `"REJECTED: NOT_AT_HOLD_SHORT_<node>"` |
| 9 | Staging zone ile bağlı olmayan runway için takeoff reddi | Backend | `zone.linked_runway_ids`'de olmayan bir `runway_id` ile `start_takeoff` → `"REJECTED: STAGING_NOT_LINKED_TO_<runway_id>"` (mevcut `test_takeoff_returns_per_aircraft_reason_for_unlinked_runway`'in staging-zone-import bağlamında tekrarı) |
| 10 | Frontend hata görünürlüğü ve command eventleri | Frontend | Kısmi başarılı bir batch import sonrası: (a) `useFleetFileIO`'nun hata/uyarı state'i başarısız kayıtları listeler, (b) `ExpanderPanel.jsx`'in ground audit satırı `STAGING_APPLIED` event'ini gösterir (kod değişikliği gerektirmeden — mevcut generic renderer sayesinde, §1.3/agent bulgusu) |
| 11 *(ek, plan-özel)* | Faz 0 köprüsü: `/commands` TAXI komutunun gerçekten `start_taxi`'yi tetiklemesi | Backend (yeni entegrasyon testi) | `POST /commands {type: TAXI, ...}` sonrası `GroundAircraftState.phase` gerçekten `TAXI_OUT`'a geçer (bugün geçmiyor — bu test Faz 0 tamamlanana kadar **kırmızı** kalmalı, tamamlandığında yeşile döner; bu planın "başarı kriteri" testi) |

---

## 8. Uygulama Sırası

### Faz 0 — Komut köprüsü (ÖN KOŞUL, bloklayıcı)
**Kabul kriteri:** `POST /commands {type: "TAXI", ...}` (veya eşdeğer bir tetikleyici) gönderildiğinde, staged bir uçağın `GroundAircraftState.phase`'i gerçekten `TAXI_OUT`'a geçer ve backend zaman ilerledikçe `HOLD_SHORT`'a ulaşır — bunu doğrulayan yeni bir entegrasyon testi (Test #11) yeşil olur.
**Kapsam:** `main.py`'ye `CommandService.process_due()`'yu periyodik çağıran bir arka plan görevi eklemek + `process_due`'nun döndürdüğü "başlatılabilir" komutları `GroundOperationsService.start_taxi/start_takeoff/start_climb`'e yönlendiren bir dispatch fonksiyonu.
**Neden ayrı faz:** Bu, staging-zone-import'tan bağımsız, önceden var olan bir mimari boşluk; olmadan §4'teki TAXI/TAKEOFF adımları test edilemez/çalışmaz. Küçük ve bağımsız — mevcut haritada-elle-çizilen taksi/kalkış (`/plan` tabanlı) yolunu **etkilemez**, yalnızca `/commands` yolunu tamamlar.

### Faz 1 — Backend: tekil staging'i import senaryosuna hazırlama
**Kabul kriteri:** Test #2, #3, #4, #5 yeşil (mevcut `stage_aircraft` üzerinden, batch endpoint'i olmadan).
**Kapsam:** Yeni kod yok — bu faz saf **doğrulama**: mevcut `stage_aircraft`'ın §7'deki senaryoları zaten doğru karşıladığını test yazarak kanıtlamak (bazıları zaten `test_ground_operations.py`'de var, eksik olanlar eklenir).

### Faz 2 — Frontend: şema + tekil-çağrı entegrasyonu
**Kabul kriteri:** Test #1, #6 yeşil; `stagingZoneId` içeren bir dosya import edildiğinde uçaklar backend'de gerçekten staged oluyor (manuel/entegrasyon testiyle doğrulanır).
**Kapsam:** §6'daki `aircraftImport.js` + `useFleetFileIO.js` + `backendMissionClient.js` değişiklikleri, **N-ayrı-sıralı-çağrı** deseniyle (§5.1 "alternatif", henüz batch endpoint'i yok).

### Faz 3 — Backend: gerçek batch endpoint'i
**Kabul kriteri:** `POST /ground/aircraft/stage-batch` çalışıyor, tek kilit altında yarış-güvenli, Test #2-#5 batch varyantlarıyla da yeşil.
**Kapsam:** §5.1/§6'daki `stage_aircraft_batch` + yeni route.

### Faz 4 — Frontend: batch endpoint'ine geçiş
**Kabul kriteri:** Import akışı artık N ayrı istek yerine tek batch isteği kullanıyor; kullanıcı deneyimi (kısmi başarı mesajları) Faz 2 ile birebir aynı.
**Kapsam:** `useFleetFileIO.js`'in Faz 2'deki sıralı-çağrı kodu, tek `stageGroundAircraftBatch` çağrısıyla değiştirilir. Opsiyonel olarak `MapWindow.jsx#applyStagingZoneToSimulation` da aynı endpoint'e taşınabilir (kod tekrarını azaltır, ama zorunlu değil).

### Faz 5 — Test #7-#11 + dokümantasyon düzeltmesi
**Kabul kriteri:** Tüm §7 testleri yeşil; `Code/docs/static-ground-operations.md` satır 22 düzeltilmiş.

---

## Belirsiz noktalar / varsayımlar (açıkça işaretlenmiştir)

1. **`stagingZoneId`'nin backend statik ID'si olduğu varsayımı** (§2) — kullanıcı örneği bunu doğrudan söylemiyor, ama "backend otoriter olmalı" kısıtından ve `stage_aircraft`'ın var olan sözleşmesinden çıkarıldı. Alternatif yorum (frontend çizilen-zon id'si + `staticGroundStagingZoneId` üzerinden dolaylı çözümleme) teknik olarak mümkün ama gereksiz bir dolaylama katmanı ekler; bu plan doğrudan-backend-ID yorumunu önerir.
2. **`stage_aircraft_batch`'in tek kilit altında sıralı mı yoksa iç paralel mi çalışacağı** (§5.1) — bu plan sıralı öneriyor (basitlik + yarış-güvenliği), ama performans kritikse (çok büyük filo importları) backend ekibi farklı karar verebilir.
3. **Faz 0'ın tam kapsamı** — `process_due()`'yu bir arka plan döngüsüne bağlamak, bu commit'in orijinal amacının (staging-zone import) ötesinde bir mimari iş; bu plan bunu **ön koşul olarak işaretliyor** ama kendi tasarımını (döngü aralığı, hata izolasyonu, eşzamanlılık) detaylandırmıyor — ayrı bir tasarım dokümanı gerektirebilir.
4. **`parkingSlotId` çakışma davranışı** — kullanıcı JSON'ında belirli bir slot istenip o slot doluysa: bu plan "o kayıt `REJECTED`" davranışını varsayıyor (mevcut `stage_aircraft`'ın `slot is None or slot.slot_id in occupied` kontrolüyle tutarlı), ama "en yakın boş slota otomatik düş" gibi bir yumuşatma da tercih edilebilir — açıkça karara bağlanmadı.

---

## Özet

Backend'in **"otoriter parking-slot seçimi"** özelliği (`POST /ground/aircraft/stage`) zaten var ve test edilmiş durumda; asıl eksik olan **import akışının bu endpoint'e hiç bağlı olmaması** ve daha kritik olarak **`/commands` üzerinden gönderilen TAXI/TAKEOFF/CLIMB'in `GroundOperationsService`'e hiç ulaşmaması** (bugün ekranda çalışan taksi/kalkış, tamamen ayrı ve staging-zone kavramı olmayan eski `/plan` hattından geçiyor). Bu ikinci bulgu, planın en önemli sürprizi ve Faz 0 olarak en öne alındı.

Rapor: `Code/docs/STAGING_ZONE_IMPORT_PLAN.md`
