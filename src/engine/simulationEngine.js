// engine/simulationEngine.js
// Saf simülasyon adımı — React/Leaflet'ten bağımsız.
// Uçak listesini bir sonraki tick durumuna taşır; yan etkiler (alarm, kara kutu
// kaydı) callback üzerinden dışarı bildirilir.

import { calcNextPosition, detectCollisions, inGeofence, geoDist } from "../services/RouteOptimizer.js";
import { pointInPolygon } from "./geometry.js";
import {
  ATATURK_COORDS,
  ADANA_COORDS,
  RTB_BATTERY_THRESHOLD,
  LOW_SIGNAL_THRESHOLD,
  COLLISION_DIST_DEG,
  IDLE_TASK,
} from "../services/TelemetryData.js";

export const TICK_MS    = 33;
export const MOVE_SPEED = 0.00013;
export const TRAIL_MAX  = 110;
export const BATTERY_DRAIN_PER_TICK = 0.004;

// stepAircraft — kozmetik telemetri gürültüsü (gerçek hareketi YÖNETMEZ, sadece
// gösterge panelindeki speed/altitude/pitch/roll/signal değerlerinin her tick
// hafifçe titremesini sağlar) ve fiziksel/aviyonik sınırları.
const SPEED_MIN_KMH = 60, SPEED_MAX_KMH = 350;
const SPEED_JITTER_KMH = 5;
const SPEED_WIND_JITTER_FACTOR = 6; // rüzgar hızının (%) ek hız gürültüsüne katkı çarpanı
const ALTITUDE_MIN_FT = 300, ALTITUDE_MAX_FT = 15000;
const ALTITUDE_JITTER_FT = 30;
const PITCH_MIN_DEG = -25, PITCH_MAX_DEG = 25;
const PITCH_JITTER_DEG = 2;
const ROLL_MIN_DEG = -45, ROLL_MAX_DEG = 45;
const ROLL_JITTER_DEG = 3;
const SIGNAL_JITTER_PCT = 3;
const BLACKBOX_SAMPLE_RATE = 0.033; // her tick'te kara kutuya örnek yazma olasılığı
// Uçağın hedefe her tick'te kapattığı gerçek mesafe (derece/sn) — ETA hesabı
// bunu kullanır, kozmetik "speed" istatistiğini DEĞİL (o, gerçek hareketi
// yönetmiyor, sadece görüntülenen rastgele-yürüyüş değeri).
const DEG_PER_SECOND = MOVE_SPEED / (TICK_MS / 1000);

const RTB_COLS = 3;
const RTB_SPACING_DEG = 0.0008; // RTB park grid'inde uçaklar arası boşluk

// origin: uçağın kalktığı üs ("ADANA" | "ATATÜRK") — RTB her zaman kalkış
// üssüne döner, sabit İstanbul koordinatına değil.
export function computeRtbTarget(id, origin) {
  const baseCoords = origin === "ADANA" ? ADANA_COORDS : ATATURK_COORDS;
  const rtbRow = Math.floor((id - 1) / RTB_COLS) - 1;
  const rtbCol = ((id - 1) % RTB_COLS) - 1;
  return [baseCoords[0] + rtbRow * RTB_SPACING_DEG, baseCoords[1] + rtbCol * RTB_SPACING_DEG];
}

// Tek uçak için bir tick ilerlet. Dönüş: { aircraft, arrived }
// arrived: SADECE rotanın tamamı bittiğinde true (ara waypoint'lere varış değil)
function stepAircraft(ac, wind, onAlert, onBlackboxSample, zones) {
  const spd = Math.max(SPEED_MIN_KMH, Math.min(SPEED_MAX_KMH,
    ac.speed + (Math.random() - 0.5) * SPEED_JITTER_KMH
      + (wind.speed / 100) * (Math.random() - 0.5) * SPEED_WIND_JITTER_FACTOR));
  const alt = Math.max(ALTITUDE_MIN_FT, Math.min(ALTITUDE_MAX_FT, ac.altitude + (Math.random() - 0.5) * ALTITUDE_JITTER_FT));
  const pitch = Math.max(PITCH_MIN_DEG, Math.min(PITCH_MAX_DEG, (ac.pitch || 0) + (Math.random() - 0.5) * PITCH_JITTER_DEG));
  const roll  = Math.max(ROLL_MIN_DEG, Math.min(ROLL_MAX_DEG, (ac.roll  || 0) + (Math.random() - 0.5) * ROLL_JITTER_DEG));
  const bat = Math.max(0, ac.battery - BATTERY_DRAIN_PER_TICK);
  const sig = Math.max(0, Math.min(100, ac.signalStrength + (Math.random() - 0.5) * SIGNAL_JITTER_PCT));

  let { rtb, moving, targetCoords, currentTask } = ac;
  let waypoints = ac.waypoints || [];
  if (!rtb && bat < RTB_BATTERY_THRESHOLD) {
    rtb = true; moving = true; currentTask = "PISTE_DON";
    targetCoords = computeRtbTarget(ac.id, ac.origin);
    waypoints = []; // düşük batarya — kalan rota iptal, direkt üsse
    onAlert(`RTB:${ac.id}`, `DÜŞÜK BATARYA — ${ac.name}`, "warning");
  }

  let currentCoords = ac.currentCoords;
  let heading = ac.heading;
  let arrived = false;
  let swarmId = ac.swarmId;
  if (moving) {
    const result = calcNextPosition(currentCoords, targetCoords, MOVE_SPEED, wind.speed);
    if (result.arrived) {
      if (waypoints.length > 0) {
        // Rotada sıradaki noktaya geç — durmadan devam et
        targetCoords = waypoints[0];
        waypoints = waypoints.slice(1);
      } else {
        moving = false;
        // Üsse dönüş bacağını tamamlayan bir uçak artık aktif bir sürünün
        // parçası sayılmaz — otomatik olarak nötr renge/duruma döner. Normal
        // bir göreve varış (rtb=false) sürü aidiyetini ETKİLEMEZ, sadece
        // "Üsse Dönüş" ile başlayıp biten yolculuk nötrler.
        if (rtb) { rtb = false; swarmId = null; }
        arrived = true;
        currentTask = IDLE_TASK;
      }
    } else {
      currentCoords = result.coords;
      heading       = result.heading;
    }
  }

  const geoOut = !inGeofence(currentCoords, ac.origin);
  if (geoOut && !ac.geofenceAlert)
    onAlert(`GEO:${ac.id}`, `SINIR İHLALİ — ${ac.name}`, "danger");
  if (sig < LOW_SIGNAL_THRESHOLD)
    onAlert(`SIG:${ac.id}`, `LİNK KESİNTİSİ — ${ac.name}`, "danger");

  // Kaçınma hesaplaması bir şekilde yetersiz kalırsa görünür bir güvenlik ağı
  if (zones && zones.length && zones.some(z => pointInPolygon(currentCoords, z.coordinates)))
    onAlert(`ZONE:${ac.id}`, `YASAK BÖLGE İHLALİ — ${ac.name}`, "danger");

  const trail = [...(ac.trail || []), currentCoords].slice(-TRAIL_MAX);

  if (Math.random() < BLACKBOX_SAMPLE_RATE) {
    onBlackboxSample(ac.id, ac.name, {
      t: Date.now(), id: ac.id,
      lat: currentCoords[0], lng: currentCoords[1],
      spd: Math.round(spd), alt: Math.round(alt),
      bat: parseFloat(bat.toFixed(1)), sig: Math.round(sig),
      rtbJustTriggered: !ac.rtb && rtb,
    });
  }

  const aircraft = {
    ...ac, currentCoords, targetCoords, waypoints, heading,
    speed: Math.round(spd), altitude: Math.round(alt),
    pitch: parseFloat(pitch.toFixed(1)), roll: parseFloat(roll.toFixed(1)),
    battery: parseFloat(bat.toFixed(1)), signalStrength: Math.round(sig),
    moving, rtb, swarmId, geofenceAlert: geoOut, collisionAlert: false,
    trail, currentTask,
  };

  return { aircraft, arrived };
}

export function markCollisions(list, pairs, onAlert) {
  const alarmed = new Set();
  pairs.forEach(([idA, idB]) => { alarmed.add(idA); alarmed.add(idB); });
  const next = list.map(ac => alarmed.has(ac.id) ? { ...ac, collisionAlert: true } : ac);
  pairs.forEach(([idA, idB]) => {
    const a = next.find(x => x.id === idA);
    const b = next.find(x => x.id === idB);
    if (a && b) onAlert(`COL:${idA}-${idB}`, `KRİTİK MESAFE — ${a.name} ↔ ${b.name}`, "danger");
  });
  return next;
}

// Tüm filoyu bir tick ilerlet.
// callbacks: { onAlert(key,msg,type), onBlackboxSample(id,name,sample) }
// zones: [{ id, points }] — kullanıcı tanımlı yasak bölgeler (güvenlik ağı kontrolü için)
// Dönüş: { aircraftList, arrivedIds }
export function stepSimulation(aircraftList, wind, callbacks, zones = []) {
  const arrivedIds = [];
  let next = aircraftList.map(ac => {
    const { aircraft, arrived } = stepAircraft(ac, wind, callbacks.onAlert, callbacks.onBlackboxSample, zones);
    if (arrived) arrivedIds.push(ac.id);
    return aircraft;
  });

  const pairs = detectCollisions(next, COLLISION_DIST_DEG);
  if (pairs.length) next = markCollisions(next, pairs, callbacks.onAlert);

  return { aircraftList: next, arrivedIds };
}

// Görevleri, güncel uçak listesine göre gösterilebilir özet veriye çevirir.
// mission: { id, target, aircraftIds, initialDist:Map<id,deg>, arrivedIds:Set<id>, status, totalWaypoints }
// totalWaypoints=1 olan (tek hedefli) görevlerde bu fonksiyon eski davranışla birebir
// aynı sonucu üretir — çok noktalı rotalarda sadece İLK bacak sürekli/akıcı ilerleme
// payı alır, sonraki bacaklar tamamlandıkça basamak basamak ilerler (kabul edilebilir
// sadeleştirme — her bacak için ayrı başlangıç mesafesi tutmuyoruz).
export function summarizeMissions(missions, aircraftList) {
  return missions.map(m => {
    const members = m.aircraftIds
      .map(id => aircraftList.find(a => a.id === id))
      .filter(Boolean);
    const totalWaypoints = m.totalWaypoints || 1;

    let progressSum = 0;
    let maxEta = 0;
    members.forEach(ac => {
      const arrived = m.arrivedIds.has(ac.id);
      if (arrived) { progressSum += 1; return; }

      const initial = m.initialDist.get(ac.id) || 0;
      const current = geoDist(ac.currentCoords, ac.targetCoords);
      const legsRemaining = 1 + (ac.waypoints?.length || 0);
      const legsDone = totalWaypoints - legsRemaining;
      const currentLegFraction = (legsDone === 0 && initial > 0)
        ? Math.min(1, Math.max(0, 1 - current / initial))
        : 0;
      const p = Math.min(1, Math.max(0, (legsDone + currentLegFraction) / totalWaypoints));
      progressSum += p;

      const eta = current / DEG_PER_SECOND;
      if (eta > maxEta) maxEta = eta;
    });

    const progress = members.length ? progressSum / members.length : 1;
    return {
      id: m.id,
      target: m.target,
      aircraftIds: m.aircraftIds,
      aircraftCount: m.aircraftIds.length,
      progress,
      etaSeconds: m.status === "DONE" ? 0 : maxEta,
      status: m.status,
    };
  });
}
