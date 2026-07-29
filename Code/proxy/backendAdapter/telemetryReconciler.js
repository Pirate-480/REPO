// backendAdapter/telemetryReconciler.js
// DroneStateManager'ın ürettiği dar `DroneState` nesnelerini (bkz.
// telemetryTypes.js — sysid, aircraftId, missionSwarmId, latitude, longitude,
// altitude, heading, speed, roll, pitch, yaw, battery, fuel, lastSeen) alır,
// uygulamanın geniş uçak şemasıyla (~20 alan, bkz. TelemetryData.js'in
// generateInitialAircraftData'sı) birleştirir: bazı alanlar her frame'de
// gelir, bazıları ilk görüldüğünde türetilip donar, bazıları (trail,
// selected) lokal olarak korunur/biriktirilir, kalanlar backend henüz
// göndermediği için sabit placeholder değerler alır. DroneStateManager'ın
// KENDİSİ hiçbir eşik/alarm hesabı yapmadığından (bkz. CHANGELOG.md), bu
// katman da öyle — sadece veri şekli dönüşümü. Saf fonksiyonlar — React'tan
// ve WebSocket'ten bağımsız, test edilebilir.
//
// YERİNDE MUTASYON: mergeFrame eskiden HER FRAME'DE tüm filoyu
// `{...prev, ...}` ile yeniden kuruyordu — 250 İHA @ 30Hz'de bu, saniyede
// ~7500 tam-uçak nesnesi tahsisi demekti (ana GC baskısının asıl kaynağı).
// Artık mergeFrame kalıcı bir `state` (Map<id,aircraft>) alır ve kayıtları
// YERİNDE günceller; yeni bir uçağın nesnesi (ve iz halka tamponu) sadece BİR
// KEZ kurulur. Mimari zaten buna hazırdı: tüketiciler ya alanları doğrudan
// engine.acRef üzerinden okuyor (AircraftLayer) ya da 200ms'de bir KENDİ
// (shallow-copy'li) anlık görüntüsünü alıyor (useThrottledSnapshot#mergeSelected
// — `{...ac, selected}` render'a giden veriyi canlı mutasyondan ZATEN
// yalıtıyor, bu dosyada ekstra bir şey yapmaya gerek yok).

import { TRAIL_CAPACITY, TRAIL_MAX_AGE_MS, TRAIL_MAX_DISTANCE_M } from "../engine/telemetryConstants.js";
import { IDLE_TASK, makeAircraftName, makeTailNumber } from "../services/TelemetryData.js";
import { STALE_TIMEOUT_MS } from "./telemetryTypes.js";
import { TRAIL_RESET_JUMP_METERS } from "./proxyConfig.js";
import { createConsoleLogger } from "./consoleLogger.js";

// DroneStateManager.js writes drone.altitude in METERS (message.alt / 1000) —
// the frontend's own meters->feet conversion (useBackendTelemetryEngine.js)
// runs AFTER mergeFrame returns, so trail points (pushed here, INSIDE
// mergeFrame) must convert locally rather than assume ac.altitude is already
// in feet. Duplicated rather than imported since this is a standalone
// package (see Code/proxy's own package.json) with no reach into the
// frontend's engine/units.js.
const FEET_PER_METER = 3.280839895;
const logger = createConsoleLogger("proxy", "telemetry_reconciliation");

// Geriye dönük uyumluluk için burada da yeniden dışa aktarılır (mevcut
// testler/tüketiciler `telemetryReconciler.js`'den import ediyor) — tek
// gerçek kaynak telemetryTypes.js (DroneStateManager de AYNI sabiti oradan
// alır, iki katman arasında eşik tekrarı/sapması olmasın diye).
export { STALE_TIMEOUT_MS };

// ── İz halka tamponu ─────────────────────────────────────────────────────
// Eskiden her tick'te `[...prev.trail, coords].slice(-TRAIL_MAX)` ile TÜM iz
// (110 noktaya kadar) yeniden tahsis ediliyordu — 250 İHA @ 30Hz'de saniyede
// ~825.000 nokta kopyalama demekti. Şimdi sabit boyutlu bir dairesel dizi +
// yazma imleci kullanılıyor: her tick'te tek bir O(1) yazma. Dışa (AircraftLayer,
// UnitDetailsPanel, testler) hâlâ SIRALI (en eski→en yeni) düz bir `ac.trail`
// dizisi görünür — bu dönüşüm SADECE gerçekten okunduğunda (ve son push'tan beri
// değişmişse) yapılır (bkz. defineTrailProperty'nin getter'ı), yazma sıklığından
// (30Hz) çok daha seyrek bir okuma sıklığında (AircraftLayer'ın kendi throttle'ı,
// useThrottledSnapshot'ın 5Hz'i) çalışır.
function createTrailRing() {
  return { buffer: Array.from({ length: TRAIL_CAPACITY }), cursor: 0, count: 0, cachedLinear: null };
}

// point: [lat, lon, ...] — t: bu noktanin push edildigi an (Date.now()
// birimi, bkz. mergeFrame'in kendi `now` parametresi). Yas/mesafe penceresi
// ikisine de ihtiyac duyar (bkz. materializeTrail).
function pushTrailPoint(ring, point, t) {
  ring.buffer[ring.cursor] = { point, t };
  ring.cursor = (ring.cursor + 1) % TRAIL_CAPACITY;
  if (ring.count < TRAIL_CAPACITY) ring.count++;
  ring.cachedLinear = null; // önbellek geçersizleşti — bir sonraki okuma yeniden hesaplar
}

// En YENİ noktadan geriye dogru yururup YAS (TRAIL_MAX_AGE_MS) veya BIRIKMIS
// gercek mesafe (TRAIL_MAX_DISTANCE_M, ardisik noktalar arasi haversine
// toplami — kus-ucusu en-yeniden-en-eskiye DEGIL, gercek ucuIan yolun
// uzunlugu) sinirindan HANGISI once asilirsa orada durur. Bu pencere sabit
// bir NOKTA SAYISI degil — yavas bir ucak (az mesafe, cok tick) yas
// sinirina, hizli bir ucak (cok mesafe, az tick) mesafe sinirina takilir;
// ikisi de "son birkac saniyelik/kilometrelik ucus" gibi gorunen bir iz
// uretir, eskisi gibi ikisi icin de FARKLI gercek-dunya uzunlugunda bir iz
// degil.
function materializeTrail(ring) {
  if (ring.cachedLinear) return ring.cachedLinear;
  const { buffer, cursor, count } = ring;
  if (count === 0) {
    ring.cachedLinear = [];
    return ring.cachedLinear;
  }
  const newestIdx = (cursor - 1 + TRAIL_CAPACITY) % TRAIL_CAPACITY;
  const newest = buffer[newestIdx];
  let windowCount = 1;
  let cumulativeDistanceM = 0;
  let prevPoint = newest.point;
  for (let i = 1; i < count; i++) {
    const idx = (newestIdx - i + TRAIL_CAPACITY * 2) % TRAIL_CAPACITY;
    const entry = buffer[idx];
    if (newest.t - entry.t > TRAIL_MAX_AGE_MS) break;
    cumulativeDistanceM += haversineMeters(prevPoint, entry.point);
    if (cumulativeDistanceM > TRAIL_MAX_DISTANCE_M) break;
    windowCount++;
    prevPoint = entry.point;
  }
  const startIdx = (newestIdx - windowCount + 1 + TRAIL_CAPACITY * 2) % TRAIL_CAPACITY;
  const linear = Array.from({ length: windowCount });
  for (let i = 0; i < windowCount; i++) linear[i] = buffer[(startIdx + i) % TRAIL_CAPACITY].point;
  ring.cachedLinear = linear;
  return linear;
}

// Reconciler DIŞINDA oluşturulmuş bir uçak (örn. elle kurulmuş bir test
// fixture'ı ya da henüz ring'i olmayan eski bir kayıt) için mevcut düz
// `trail` dizisinden bir halka tampon tohumlar — böylece bir sonraki
// çağrıdan itibaren her zaman hızlı (ring tabanlı) yola geçilir. Seed edilen
// noktaların GERÇEK yaşı bilinmediğinden (dışarıdan gelen düz bir dizi zaman
// damgası taşımıyor) hepsi AYNI `now` ile damgalanır — "bu geçmiş ne kadar
// eski, bilinmiyor, şimdilik taze say" güvenli varsayımı; bir sonraki gerçek
// push'tan itibaren yaş/mesafe penceresi normal şekilde işlemeye başlar.
function seedTrailRing(existingTrail, now) {
  const ring = createTrailRing();
  (existingTrail || []).slice(-TRAIL_CAPACITY).forEach(p => pushTrailPoint(ring, p, now));
  return ring;
}

// Bu aircraft id daha ONCE (uzakta) bir mission'da uctuysa ve simdi TAMAMEN
// FARKLI/uzak bir noktadan yeni bir mission'la yeniden BASLADIYSA (aynı fleet
// aircraft'i staging/idle konumundan yeniden dispatch etmek gibi — canlı bir
// yeniden-yonlendirmede yeni mission'in "start"i zaten aracin O ANKİ gerçek
// konumudur, bu yuzden boyle bir sicrama hic olmaz), eski ring bu YENİ
// konuma sessizce UZATILIRDI: iki uctan biri gercekte hic ucmamis, tek bir
// duz cizgi olarak render edilen "izler haritaya bagli degil / kopuk"
// sikayetinin dogrudan nedeni buydu. Gercek bir sinyal kaybi/telemetri
// gecikmesi bu kadar buyuk BIR TICK'lik bir sicramaya asla yol acmaz (STALE_
// TIMEOUT_MS zaten 15sn'lik bir kopuklugu ayri ele aliyor) — bu yuzden esik
// yalnizca "bu ayni ucus degil" durumunda tetiklenecek kadar yuksek secildi.
// Value now owned by proxyConfig.js (imported above) — kept as a local name
// here since the rest of this file already refers to it by this name.

function haversineMeters(a, b) {
  const lat1 = a[0] * Math.PI / 180;
  const lat2 = b[0] * Math.PI / 180;
  const dLat = lat2 - lat1;
  const dLon = (b[1] - a[1]) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6_371_008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

// `ac.trail`'i, AŞAĞIDA anlatılan yardımcı üzerinden lazy/memoized bir
// getter'a bağlar — AircraftLayer/UnitDetailsPanel/testler bunun ring
// tabanlı olduğunu hiç bilmeden `ac.trail` okumaya devam eder. configurable:true
// sayesinde hem YENİ nesnelerde hem de düz bir `trail` alanına sahip mevcut
// (reconciler-dışı) nesnelerde güvenle (yeniden) tanımlanabilir.
function defineTrailProperty(ac) {
  Object.defineProperty(ac, "trail", {
    enumerable: true,
    configurable: true,
    get() { return materializeTrail(ac._trailRing); },
  });
}

// `_trailRing` bilerek enumerable:false — sadece bu dosyanın bildiği bir iç
// uygulama detayı. useThrottledSnapshot#mergeSelected'in `{...ac, selected}`
// shallow-copy'si (render'a giden anlık görüntü) bu sayede `_trailRing`'i
// TAŞIMAZ, sadece (getter üzerinden zaten materialize edilmiş) düz `trail`
// dizisini taşır — iç ring nesnesinin canlı/mutasyona açık referansı asla
// UI'ya sızmaz.
function setTrailRing(ac, ring) {
  Object.defineProperty(ac, "_trailRing", { value: ring, writable: true, enumerable: false, configurable: true });
}

// DroneState, hiçbir tip/aralık garantisi olmayan bir 3. parti kaynaktan
// (WS sunucusu → MavlinkStreamParser → DroneStateManager) geliyor —
// `aircraftId` tanımlı ve konum/telemetri alanları sonlu sayı değilse kayıt
// sessizce state'e basılırdı (NaN koordinatlar haritayı/Cesium render'ını
// bozabilirdi).
function isValidDroneState(drone) {
  if (!drone || drone.aircraftId == null) return false;
  return [drone.latitude, drone.longitude, drone.altitude, drone.heading, drone.speed].every(Number.isFinite);
}

// state: Map<id, aircraft> — KALICI durum, YERİNDE güncellenir (bkz. dosya başı
//   "YERİNDE MUTASYON" notu). Çağıran taraf (useHybridEngine.js) bu AYNI
//   Map'i mesajlar arasında saklar; dönüş değeri sadece zincirleme/okunabilirlik
//   için AYNI referansı verir, YENİ bir Map DEĞİLDİR. DroneStateManager'ın
//   KENDİ Map'inden AYRI bir Map'tir (bkz. CHANGELOG.md'deki entegrasyon
//   kararı — iki katman kendi kalıcı state'ini bağımsız tutar).
// droneStates: Iterable<DroneState> (bkz. telemetryTypes.js) — DroneStateManager#ingest'in
//   döndürdüğü, bu tick'te GERÇEKTEN güncellenmiş DroneState'ler.
// Dönüş: `state` (aynı referans, mutasyona uğramış)
//
// riskScore/riskLevel VE batteryMinutesRemaining/fuelRangeKm bu DroneState'te
// YOK — bunlar artık MAVLink'in yüksek frekanslı (50Hz) akışından değil,
// backend'in AYRI ve seyrek (2sn'de bir) hesapladığı bir REST uç noktasından
// (bkz. useHybridEngine.js#fetchMissionTelemetryExtra) gelir; mergeFrame
// SADECE "henüz gelmedi" placeholder'ını kurar, poll sonucu ayrıca üzerine yazar.
export function mergeFrame(state, droneStates, now = Date.now()) {
  const seenIds = new Set();

  for (const drone of droneStates) {
    if (!isValidDroneState(drone)) {
      logger.warning(
        "record.invalid",
        "An invalid telemetry record was skipped.",
        {
          aircraftId: drone?.aircraftId ?? null,
          record: drone,
        },
      );
      continue;
    }
    // fuel/battery — ikisi de GERÇEK backend verisi (kinematik/mavlink_codec.py#
    // encode_swarm_mavlink_batch'in BATTERY_STATUS/SYS_STATUS mesajlarından,
    // DroneStateManager üzerinden) — eksikse (henüz hiç mesaj gelmediyse)
    // placeholder'a düşülür. roll/pitch — ATTITUDE'tan (YENİ, bkz. CHANGELOG.md),
    // hiç gelmediyse 0 placeholder.
    const id = drone.aircraftId;
    const hasFuel = Number.isFinite(drone.fuel);
    const hasBattery = Number.isFinite(drone.battery);
    const fuel = hasFuel ? drone.fuel : 100;
    const battery = hasBattery ? drone.battery : 100;
    const hasRoll = Number.isFinite(drone.roll);
    const hasPitch = Number.isFinite(drone.pitch);
    seenIds.add(id);
    const currentCoords = [drone.latitude, drone.longitude];
    // BUG FIX: trail points used to be pushed as bare `currentCoords` ([lat,
    // lon] only) — AircraftLayer.jsx's trailPositions() reads a 3rd element
    // (point[2]) as the point's OWN altitudeMslFt, and falls back to
    // GROUND/terrain height (groundRenderHeightMeters) whenever that's
    // missing, since aircraftDisplayHeight() only returns null (letting the
    // "?? displayHeight(aircraft, viewer)" fallback take over) when NO
    // altitude field is even present at all — a ground-height number isn't
    // null, so that fallback never fired. Every trail point was rendering at
    // terrain height while the aircraft itself flew at its real altitude —
    // "trail not connected to the aircraft body", most visible at an oblique
    // camera angle. drone.altitude is in METERS here (DroneStateManager.js
    // writes message.alt/1000, BEFORE useBackendTelemetryEngine.js's own
    // once-per-tick meters->feet conversion, which runs AFTER mergeFrame
    // returns) — converted locally since this module is a standalone
    // package (Code/proxy) and can't reach into the frontend's own unit
    // helpers.
    const trailPoint = [drone.latitude, drone.longitude, drone.altitude * FEET_PER_METER];
    const prev = state.get(id);

    if (!prev) {
      // Yeni uçak — nesne (ve iz halka tamponu) BİR KEZ kurulur.
      const ring = createTrailRing();
      pushTrailPoint(ring, trailPoint, now);
      const ac = {
        // swarmId: KASITLI OLARAK drone.missionSwarmId'den DEĞİL, sabit null'dan
        // kuruluyor. missionSwarmId bu mission DISPATCH'inin kendi bookkeeping
        // id'sidir (MISSION_SWARM_ID_BASE tabanlı, her yeni komutta değişir) —
        // operatörün Fleet'te kurduğu GERÇEK sürü (ac.swarmId) İLE AYNI ŞEY
        // DEĞİLDİR. ac.swarmId'nin TEK meşru yazarı engine/fleetReconciliation.js
        // #applyFleetOverlay'dir (Fleet-configured properties.swarmId'den). Bu
        // ikisi eskiden AYNI alana yazıyordu — iki bağımsız yazar aynı alanı
        // her telemetri tick'inde birbirinin üzerine yazınca, sürü grubu sağ
        // panelde (ve önceden atanmamış uçaklar dispatch edilince fantom bir
        // sürüye "otomatik atanmış" gibi) sürekli açılıp kapanıyordu. null
        // burada sadece geçici bir ilk değer — fleetReconciliation her zaman
        // bir sonraki merge'de GERÇEK değerle (veya hâlâ null'la) üzerine yazar.
        id, swarmId: null, name: makeAircraftName(id - 1), tailNumber: makeTailNumber(id - 1),
        // PLACEHOLDER: bu ANLIK ilk değer — handleMavlinkMessages
        // (useHybridEngine.js), mergeFrame'in HEMEN ardından, SENKRON olarak
        // uçağın GERÇEK (dispatch edilmeden önce roster'dan zaten bilinen)
        // origin'iyle üzerine yazar; bu placeholder hiçbir render'da/kullanıcıya
        // GÖRÜNMEZ.
        origin: "ATATÜRK",
        currentCoords, targetCoords: currentCoords, waypoints: [],
        heading: drone.heading, speed: drone.speed, altitude: drone.altitude, fuel, battery,
        // PLACEHOLDER: "henüz gelmedi" — birkaç saniye içinde backend'in
        // /plan/telemetry-extra/{mission_id} anketi (bkz. useHybridEngine.js)
        // bunları GERÇEK değerlerle üzerine yazar; frontend'in kendisi hiçbir
        // oran/eşik/hız VARSAYIMI yapmaz.
        riskScore: 0, riskLevel: "NONE",
        batteryMinutesRemaining: 0, fuelRangeKm: 0,
        pitch: hasPitch ? drone.pitch : 0, roll: hasRoll ? drone.roll : 0, signalStrength: 100,
        moving: true, rtb: false, geofenceAlert: false,
        currentTask: IDLE_TASK, selected: false,
        // Sadece bu dosyanın KENDİ stale-eviction'ı için — kullanıcıya
        // gösterilen bir alan DEĞİL.
        lastSeen: drone.lastSeen ?? now,
      };
      setTrailRing(ac, ring);
      defineTrailProperty(ac);
      state.set(id, ac);
    } else {
      // Mevcut uçak — nesne YERİNDE güncellenir (spread YOK). origin/name/
      // selected/swarmId gibi burada YAZILMAYAN alanlar dokunulmadan kalır.
      // swarmId ÖZELLİKLE buraya EKLENMEMELİ — bkz. yukarıdaki "yeni uçak"
      // dalının swarmId yorumu; bu alanın TEK sahibi Fleet konfigürasyonudur.
      if (!prev._trailRing) {
        // Reconciler dışında oluşturulmuş (örn. test fixture) bir kayıt —
        // mevcut düz trail dizisinden tohumlanır, bir sonraki çağrıdan
        // itibaren hızlı (ring tabanlı) yola geçilir. Getter da SADECE
        // burada (ring'in İLK kurulduğu an) tanımlanır — bkz. aşağıdaki not.
        setTrailRing(prev, seedTrailRing(prev.trail, now));
        defineTrailProperty(prev);
      } else if (prev.currentCoords && haversineMeters(prev.currentCoords, currentCoords) > TRAIL_RESET_JUMP_METERS) {
        // Bkz. TRAIL_RESET_JUMP_METERS'in yorumu — bu, AYNI ucusun devami
        // DEGIL, bu aircraft id'nin YENI/kopuk bir mission'la yeniden
        // basladigi sinyali. Eski ring'i bu noktaya UZATMAK yerine sifirdan
        // baslatilir; ilk nokta bu YENİ baslangic olur, gecmis (alakasiz)
        // konuma giden sahte "iz" cizgisi hic olusmaz.
        setTrailRing(prev, createTrailRing());
      }
      // NOT (ROADMAP.md A5): defineTrailProperty(prev) ARTIK HER frame'de
      // (yukarıdaki if bloğunun DIŞINDA, koşulsuz) ÇAĞRILMIYOR — getter,
      // ac nesnesi kurulurken (satır ~176, yeni-uçak dalı) YA DA yukarıdaki
      // seed dalında BİR KEZ tanımlanıyor ve _trailRing'in KİMLİĞİ
      // (referansı) hiç değişmediğinden yeniden tanımlamaya gerek yok.
      // Object.defineProperty'yi HER frame'de (zaten tanımlı property'yi)
      // tekrar çağırmak ölçülü, gereksiz bir V8 maliyetiydi (heap sampling:
      // örneklenen tahsisin %7.5'i, bkz. PERFORMANCE_EVIDENCE.md §5).
      pushTrailPoint(prev._trailRing, trailPoint, now);

      prev.currentCoords = currentCoords;
      prev.targetCoords = currentCoords; // WS modunda bağımsız bir hedef kavramı yok
      prev.heading = drone.heading;
      prev.speed = drone.speed;
      prev.altitude = drone.altitude;
      if (hasRoll) prev.roll = drone.roll;
      if (hasPitch) prev.pitch = drone.pitch;
      if (hasFuel) prev.fuel = fuel;
      if (hasBattery) prev.battery = battery;
      prev.moving = true;
      prev.lastSeen = drone.lastSeen ?? now;
    }
  }

  // Bu frame'de görünmeyen ama daha önce bilinen uçaklar: kısa süreli yoklukta
  // HİÇBİR ŞEY yapılmaz (zaten `state`'te duruyorlar, kopyalamaya gerek yok) —
  // SADECE STALE_TIMEOUT_MS aşılırsa filodan (Map'ten) silinir.
  for (const [id, ac] of state) {
    if (seenIds.has(id)) continue;
    const since = ac.lastSeen ?? now;
    if (now - since > STALE_TIMEOUT_MS) {
      state.delete(id);
    }
  }

  return state;
}
