// services/telemetryReconciler.js
// WS wire protokolü sadece [UAV_ID, Swarm_ID, Lat, Lon, Alt, Heading, Speed] taşıyor
// (7 alan), ama uygulamanın uçak şeması ~20 alan bekliyor (bkz. TelemetryData.js'in
// generateInitialAircraftData'sı). Bu modül, gelen dar wire satırlarını mevcut geniş
// şemayla birleştirir: bazı alanlar wire'dan her frame'de gelir, bazıları ilk
// görüldüğünde türetilip donar, bazıları (trail, selected) lokal olarak korunur/
// biriktirilir, kalanlar backend henüz göndermediği için sabit placeholder değerler
// alır. Saf fonksiyonlar — React'tan ve WebSocket'ten bağımsız, test edilebilir.
//
// YERİNDE MUTASYON: mergeFrame/applyDetection eskiden HER FRAME'DE tüm filoyu
// `{...prev, ...}` ile yeniden kuruyordu — 250 İHA @ 30Hz'de bu, saniyede
// ~7500 tam-uçak nesnesi tahsisi demekti (ana GC baskısının asıl kaynağı).
// Artık mergeFrame kalıcı bir `state` (Map<id,aircraft>) alır ve kayıtları
// YERİNDE günceller; yeni bir uçağın nesnesi (ve iz halka tamponu) sadece BİR
// KEZ kurulur. Mimari zaten buna hazırdı: tüketiciler ya alanları doğrudan
// engine.acRef üzerinden okuyor (AircraftLayer) ya da 200ms'de bir KENDİ
// (shallow-copy'li) anlık görüntüsünü alıyor (useThrottledSnapshot#mergeSelected
// — `{...ac, selected}` render'a giden veriyi canlı mutasyondan ZATEN
// yalıtıyor, bu dosyada ekstra bir şey yapmaya gerek yok).

import { geoDist, inGeofence, detectCollisions } from "./RouteOptimizer.js";
import { TRAIL_MAX } from "../engine/simulationEngine.js";
import {
  ATATURK_COORDS, ADANA_COORDS, IDLE_TASK, COLLISION_DIST_DEG, makeAircraftName, makeTailNumber,
  riskLevelFromScore,
} from "./TelemetryData.js";

// Bir UAV art arda kaç ms görünmezse filodan düşürülür — paket kaybı/jitter
// toleransı için kısa süreli yoklukta son bilinen konum korunur.
export const STALE_TIMEOUT_MS = 5000;

function nearestOrigin(coords) {
  return geoDist(coords, ATATURK_COORDS) <= geoDist(coords, ADANA_COORDS) ? "ATATÜRK" : "ADANA";
}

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
//   "YERİNDE MUTASYON" notu). Çağıran taraf (useTelemetrySocket.js) bu AYNI
//   Map'i tick'ler arasında saklar; dönüş değeri sadece zincirleme/okunabilirlik
//   için AYNI referansı verir, YENİ bir Map DEĞİLDİR.
// wireRows: [[id, swarmId, lat, lon, alt, heading, speed], ...]
// lastSeenAt: Map<id, timestamp> — çağıran taraf bu Map'i tick'ler arasında saklar
// Dönüş: `state` (aynı referans, mutasyona uğramış)
export function mergeFrame(state, wireRows, lastSeenAt, now = Date.now()) {
  const seenIds = new Set();

  for (const row of wireRows) {
    if (!isValidWireRow(row)) {
      console.warn("Geçersiz telemetri satırı atlandı:", row);
      continue;
    }
    // fuel/riskScore (8./9. alan) wire v2 ile eklendi — eksikse (v1 kaynak)
    // placeholder değerlere düşülür, geriye dönük uyumluluk korunur.
    const [id, swarmId, lat, lon, alt, heading, speed, rawFuel, rawRiskScore] = row;
    const hasFuel = Number.isFinite(rawFuel);
    const hasRisk = Number.isFinite(rawRiskScore);
    const fuel = hasFuel ? rawFuel : 100;
    const riskScore = hasRisk ? rawRiskScore : 0;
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
        origin: nearestOrigin(currentCoords),
        currentCoords, targetCoords: currentCoords, waypoints: [],
        heading, speed, altitude: alt, fuel, riskScore, riskLevel: riskLevelFromScore(riskScore),
        // PLACEHOLDER: backend henüz göndermiyor
        pitch: 0, roll: 0, battery: 100, signalStrength: 100,
        moving: true, rtb: false, geofenceAlert: false, collisionAlert: false,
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
      if (hasRisk) { prev.riskScore = riskScore; prev.riskLevel = riskLevelFromScore(riskScore); }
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

// Geofence/çarpışma tespiti — pozisyondan bağımsız fonksiyonlar, simülasyon
// motorunun kullandığı algoritmaların aynısı WS'den gelen konumlara da uygulanır.
// YERİNDE MUTASYON: eskiden `{...ac, geofenceAlert, collisionAlert}` ile tüm
// filo her frame'de yeniden kuruluyordu — artık mevcut nesnelerin SADECE bu
// iki alanı yazılır. NOT: engine/simulationEngine.js'in KENDİ markCollisions'ı
// (SIM motoru tarafından, immutable-list mimarisiyle kullanılıyor) kasıtlı
// olarak BURADA yeniden kullanılmıyor — o fonksiyon yeni nesneler DÖNDÜRÜR,
// bu dosyanın "yerinde mutasyon" hedefiyle çelişir; bu yüzden küçük, yerel bir
// eşdeğeri (markCollisionsInPlace) tanımlanıyor.
function markCollisionsInPlace(list, pairs, onAlert) {
  const byId = new Map(list.map(ac => [ac.id, ac]));
  pairs.forEach(([idA, idB]) => {
    const a = byId.get(idA);
    const b = byId.get(idB);
    if (a) a.collisionAlert = true;
    if (b) b.collisionAlert = true;
    if (a && b) onAlert(`COL:${idA}-${idB}`, `CRITICAL DISTANCE — ${a.name} ↔ ${b.name}`, "danger");
  });
}

export function applyDetection(list, onAlert = () => {}) {
  list.forEach(ac => {
    ac.geofenceAlert = !inGeofence(ac.currentCoords, ac.origin);
    ac.collisionAlert = false; // her frame sıfırlanır, aşağıda sadece güncel çarpışan çiftler yeniden işaretlenir
  });
  const pairs = detectCollisions(list, COLLISION_DIST_DEG);
  if (pairs.length) markCollisionsInPlace(list, pairs, onAlert);
  return list;
}
