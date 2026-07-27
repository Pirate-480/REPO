// backendAdapter/telemetryReconciler.js
// WS wire protokolü [UAV_ID, Swarm_ID, Lat, Lon, Alt, Heading, Speed, Fuel,
// Battery] taşıyor (9 alan), ama uygulamanın uçak şeması ~20 alan bekliyor
// (bkz. TelemetryData.js'in generateInitialAircraftData'sı). Bu modül, gelen
// dar wire satırlarını mevcut geniş
// şemayla birleştirir: bazı alanlar wire'dan her frame'de gelir, bazıları ilk
// görüldüğünde türetilip donar, bazıları (trail, selected) lokal olarak korunur/
// biriktirilir, kalanlar backend henüz göndermediği için sabit placeholder değerler
// alır. Saf fonksiyonlar — React'tan ve WebSocket'ten bağımsız, test edilebilir.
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

import { TRAIL_MAX } from "../engine/telemetryConstants.js";
import { IDLE_TASK, makeAircraftName, makeTailNumber } from "../services/TelemetryData.js";

// Bir UAV art arda kaç ms görünmezse filodan düşürülür — paket kaybı/jitter
// toleransı için kısa süreli yoklukta son bilinen konum korunur.
export const STALE_TIMEOUT_MS = 5000;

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
  return { buffer: Array.from({ length: TRAIL_MAX }), cursor: 0, count: 0, cachedLinear: null };
}

function pushTrailPoint(ring, point) {
  ring.buffer[ring.cursor] = point;
  ring.cursor = (ring.cursor + 1) % TRAIL_MAX;
  if (ring.count < TRAIL_MAX) ring.count++;
  ring.cachedLinear = null; // önbellek geçersizleşti — bir sonraki okuma yeniden hesaplar
}

function materializeTrail(ring) {
  if (ring.cachedLinear) return ring.cachedLinear;
  const { buffer, cursor, count } = ring;
  const start = count < TRAIL_MAX ? 0 : cursor;
  const linear = Array.from({ length: count });
  for (let i = 0; i < count; i++) linear[i] = buffer[(start + i) % TRAIL_MAX];
  ring.cachedLinear = linear;
  return linear;
}

// Reconciler DIŞINDA oluşturulmuş bir uçak (örn. elle kurulmuş bir test
// fixture'ı ya da henüz ring'i olmayan eski bir kayıt) için mevcut düz
// `trail` dizisinden bir halka tampon tohumlar — böylece bir sonraki
// çağrıdan itibaren her zaman hızlı (ring tabanlı) yola geçilir.
function seedTrailRing(existingTrail) {
  const ring = createTrailRing();
  (existingTrail || []).slice(-TRAIL_MAX).forEach(p => pushTrailPoint(ring, p));
  return ring;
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

// Wire satırı [id, swarmId, lat, lon, alt, heading, speed] hiçbir tip/aralık
// garantisi olmayan bir 3. parti kaynaktan (WS sunucusu) geliyor — `id` tanımlı
// ve konum/telemetri alanları sonlu sayı değilse satır sessizce state'e
// basılırdı (NaN koordinatlar haritayı/Cesium render'ını bozabilirdi).
function isValidWireRow(row) {
  if (!Array.isArray(row) || row.length < 7) return false;
  const [id, , lat, lon, alt, heading, speed] = row;
  if (id == null) return false;
  return [lat, lon, alt, heading, speed].every(Number.isFinite);
}

// state: Map<id, aircraft> — KALICI durum, YERİNDE güncellenir (bkz. dosya başı
//   "YERİNDE MUTASYON" notu). Çağıran taraf (useHybridEngine.js) bu AYNI
//   Map'i mesajlar arasında saklar; dönüş değeri sadece zincirleme/okunabilirlik
//   için AYNI referansı verir, YENİ bir Map DEĞİLDİR.
// wireRows: [[id, swarmId, lat, lon, alt, heading, speed, fuel?, battery?], ...]
// lastSeenAt: Map<id, timestamp> — çağıran taraf bu Map'i tick'ler arasında saklar
// Dönüş: `state` (aynı referans, mutasyona uğramış)
//
// riskScore/riskLevel VE batteryMinutesRemaining/fuelRangeKm bu wire-row'da
// YOK — bunlar artık MAVLink'in yüksek frekanslı (50Hz) akışından değil,
// backend'in AYRI ve seyrek (2sn'de bir) hesapladığı bir REST uç noktasından
// (bkz. useHybridEngine.js#fetchMissionTelemetryExtra) gelir; mergeFrame
// SADECE "henüz gelmedi" placeholder'ını kurar, poll sonucu ayrıca üzerine yazar.
export function mergeFrame(state, wireRows, lastSeenAt, now = Date.now()) {
  const seenIds = new Set();

  for (const row of wireRows) {
    if (!isValidWireRow(row)) {
      console.warn("Geçersiz telemetri satırı atlandı:", row);
      continue;
    }
    // fuel (8. alan) VE battery (9. alan) — ikisi de GERÇEK backend verisi
    // (main.py#encode_swarm_mavlink_batch'in BATTERY_STATUS/SYS_STATUS
    // mesajlarından) — eksikse (ör. eski backend) placeholder'a düşülür.
    const [id, swarmId, lat, lon, alt, heading, speed, rawFuel, rawBattery] = row;
    const hasFuel = Number.isFinite(rawFuel);
    const hasBattery = Number.isFinite(rawBattery);
    const fuel = hasFuel ? rawFuel : 100;
    const battery = hasBattery ? rawBattery : 100;
    seenIds.add(id);
    lastSeenAt.set(id, now);
    const currentCoords = [lat, lon];
    const prev = state.get(id);

    if (!prev) {
      // Yeni uçak — nesne (ve iz halka tamponu) BİR KEZ kurulur.
      const ring = createTrailRing();
      pushTrailPoint(ring, currentCoords);
      const ac = {
        id, swarmId, name: makeAircraftName(id - 1), tailNumber: makeTailNumber(id - 1),
        // PLACEHOLDER: bu ANLIK ilk değer — handleMavlinkMessages
        // (useHybridEngine.js), mergeFrame'in HEMEN ardından, SENKRON olarak
        // uçağın GERÇEK (dispatch edilmeden önce roster'dan zaten bilinen)
        // origin'iyle üzerine yazar; bu placeholder hiçbir render'da/kullanıcıya
        // GÖRÜNMEZ.
        origin: "ATATÜRK",
        currentCoords, targetCoords: currentCoords, waypoints: [],
        heading, speed, altitude: alt, fuel, battery,
        // PLACEHOLDER: "henüz gelmedi" — birkaç saniye içinde backend'in
        // /plan/telemetry-extra/{mission_id} anketi (bkz. useHybridEngine.js)
        // bunları GERÇEK değerlerle üzerine yazar; frontend'in kendisi hiçbir
        // oran/eşik/hız VARSAYIMI yapmaz.
        riskScore: 0, riskLevel: "NONE",
        batteryMinutesRemaining: 0, fuelRangeKm: 0,
        // PLACEHOLDER: backend henüz göndermiyor
        pitch: 0, roll: 0, signalStrength: 100,
        moving: true, rtb: false, geofenceAlert: false,
        currentTask: IDLE_TASK, selected: false,
      };
      setTrailRing(ac, ring);
      defineTrailProperty(ac);
      state.set(id, ac);
    } else {
      // Mevcut uçak — nesne YERİNDE güncellenir (spread YOK). origin/name/
      // selected gibi burada YAZILMAYAN alanlar dokunulmadan kalır.
      if (!prev._trailRing) {
        // Reconciler dışında oluşturulmuş (örn. test fixture) bir kayıt —
        // mevcut düz trail dizisinden tohumlanır, bir sonraki çağrıdan
        // itibaren hızlı (ring tabanlı) yola geçilir.
        setTrailRing(prev, seedTrailRing(prev.trail));
      }
      pushTrailPoint(prev._trailRing, currentCoords);
      defineTrailProperty(prev); // idempotent — getter zaten varsa yeniden tanımlamak zararsız

      prev.swarmId = swarmId;
      prev.currentCoords = currentCoords;
      prev.targetCoords = currentCoords; // WS modunda bağımsız bir hedef kavramı yok
      prev.heading = heading;
      prev.speed = speed;
      prev.altitude = alt;
      if (hasFuel) prev.fuel = fuel;
      if (hasBattery) prev.battery = battery;
      prev.moving = true;
    }
  }

  // Bu frame'de görünmeyen ama daha önce bilinen uçaklar: kısa süreli yoklukta
  // HİÇBİR ŞEY yapılmaz (zaten `state`'te duruyorlar, kopyalamaya gerek yok) —
  // SADECE STALE_TIMEOUT_MS aşılırsa filodan (Map'ten) silinir.
  for (const [id] of state) {
    if (seenIds.has(id)) continue;
    const since = lastSeenAt.get(id) ?? now;
    if (now - since > STALE_TIMEOUT_MS) {
      lastSeenAt.delete(id);
      state.delete(id);
    }
  }

  return state;
}
