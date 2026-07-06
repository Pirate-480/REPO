// services/telemetryReconciler.js
// WS wire protokolü sadece [UAV_ID, Swarm_ID, Lat, Lon, Alt, Heading, Speed] taşıyor
// (7 alan), ama uygulamanın uçak şeması ~20 alan bekliyor (bkz. TelemetryData.js'in
// generateInitialAircraftData'sı). Bu modül, gelen dar wire satırlarını mevcut geniş
// şemayla birleştirir: bazı alanlar wire'dan her frame'de gelir, bazıları ilk
// görüldüğünde türetilip donar, bazıları (trail, selected) lokal olarak korunur/
// biriktirilir, kalanlar backend henüz göndermediği için sabit placeholder değerler
// alır. Saf fonksiyonlar — React'tan ve WebSocket'ten bağımsız, test edilebilir.

import { geoDist, inGeofence, detectCollisions } from "./RouteOptimizer.js";
import { markCollisions, TRAIL_MAX } from "../engine/simulationEngine.js";
import { ATATURK_COORDS, ADANA_COORDS, IDLE_TASK, COLLISION_DIST_DEG, makeAircraftName } from "./TelemetryData.js";

// Bir UAV art arda kaç ms görünmezse filodan düşürülür — paket kaybı/jitter
// toleransı için kısa süreli yoklukta son bilinen konum korunur.
export const STALE_TIMEOUT_MS = 5000;

function nearestOrigin(coords) {
  return geoDist(coords, ATATURK_COORDS) <= geoDist(coords, ADANA_COORDS) ? "ATATÜRK" : "ADANA";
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

// previousById: Map<id, aircraft>  — önceki tick'in tam uçak kayıtları
// wireRows: [[id, swarmId, lat, lon, alt, heading, speed], ...]
// lastSeenAt: Map<id, timestamp>   — çağıran taraf bu Map'i tick'ler arasında saklar
// Dönüş: yeni Map<id, aircraft> (previousById'nin yerine geçer)
export function mergeFrame(previousById, wireRows, lastSeenAt, now = Date.now()) {
  const nextById = new Map();
  const seenIds = new Set();

  for (const row of wireRows) {
    if (!isValidWireRow(row)) {
      console.warn("Geçersiz telemetri satırı atlandı:", row);
      continue;
    }
    const [id, swarmId, lat, lon, alt, heading, speed] = row;
    seenIds.add(id);
    lastSeenAt.set(id, now);
    const currentCoords = [lat, lon];
    const prev = previousById.get(id);

    if (!prev) {
      nextById.set(id, {
        id, swarmId, name: makeAircraftName(id - 1),
        origin: nearestOrigin(currentCoords),
        currentCoords, targetCoords: currentCoords, waypoints: [],
        heading, speed, altitude: alt,
        // PLACEHOLDER: backend henüz göndermiyor (wire protokolü v1, 7 alan)
        pitch: 0, roll: 0, battery: 100, signalStrength: 100,
        moving: true, rtb: false, geofenceAlert: false, collisionAlert: false,
        trail: [currentCoords],
        currentTask: IDLE_TASK, selected: false,
      });
    } else {
      nextById.set(id, {
        ...prev, // origin, name, selected, placeholder alanlar aynen taşınır
        swarmId, currentCoords, heading, speed, altitude: alt,
        targetCoords: currentCoords, // WS modunda bağımsız bir hedef kavramı yok
        trail: [...prev.trail, currentCoords].slice(-TRAIL_MAX),
        moving: true,
      });
    }
  }

  // Bu frame'de görünmeyen ama daha önce bilinen uçaklar: kısa süreli yoklukta
  // son konumu koru, STALE_TIMEOUT_MS aşılırsa filodan düşür.
  for (const [id, prev] of previousById) {
    if (seenIds.has(id)) continue;
    const since = lastSeenAt.get(id) ?? now;
    if (now - since > STALE_TIMEOUT_MS) {
      lastSeenAt.delete(id);
      continue;
    }
    nextById.set(id, prev);
  }

  return nextById;
}

// Geofence/çarpışma tespiti — pozisyondan bağımsız saf fonksiyonlar, simülasyon
// motorunun kullandığı algoritmaların aynısı WS'den gelen konumlara da uygulanır.
export function applyDetection(list, onAlert = () => {}) {
  const withGeofence = list.map(ac => ({
    ...ac,
    geofenceAlert: !inGeofence(ac.currentCoords, ac.origin),
    collisionAlert: false, // her frame sıfırlanır, aşağıda sadece güncel çarpışan çiftler yeniden işaretlenir
  }));
  const pairs = detectCollisions(withGeofence, COLLISION_DIST_DEG);
  return pairs.length ? markCollisions(withGeofence, pairs, onAlert) : withGeofence;
}
