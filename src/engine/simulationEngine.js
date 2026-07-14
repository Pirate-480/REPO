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
  LOW_FUEL_THRESHOLD,
  LOW_BATTERY_RISK_THRESHOLD,
  RISK_ALARM_SCORE,
  riskLevelFromScore,
} from "../services/TelemetryData.js";

export const TICK_MS    = 33;
const MOVE_SPEED = 0.00013; // sadece bu modül içinde kullanılıyor
export const TRAIL_MAX  = 110;
export const BATTERY_DRAIN_PER_TICK = 0.004;
// Batarya (sistem/elektronik gücü) ile TAMAMEN bağımsız izlenen ayrı bir
// kaynak — RTB TETİKLEMEZ (sadece batarya eşiği tetikler), sadece menzil
// hesabı için (bkz. UnitDetailsPanel.jsx#estimateFuelRangeKm) canlı tutulur.
export const FUEL_DRAIN_PER_TICK = 0.004;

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

// Backend'deki SwarmEngine._compute_risk'in basitleştirilmiş istemci-tarafı
// eşleniği — burada arazi/mesafe verisi olmadığından sadece yakıt+batarya
// oranını kullanır; çarpışma yakınlığı (collisionAlert) markCollisions'ta ayrıca
// skoru RISK_ALARM_SCORE'a yükseltir (bkz. main.py'nin separation_ratio'su).
function computeFuelBatteryRisk(fuel, battery) {
  const fuelRatio = Math.max(0, (LOW_FUEL_THRESHOLD - fuel) / LOW_FUEL_THRESHOLD);
  const batteryRatio = Math.max(0, (LOW_BATTERY_RISK_THRESHOLD - battery) / LOW_BATTERY_RISK_THRESHOLD);
  return Math.round(Math.min(100, Math.max(fuelRatio, batteryRatio) * 100) * 10) / 10;
}

// origin: uçağın kalktığı üs ("ADANA" | "ATATÜRK") — RTB her zaman kalkış
// üssüne döner, tek/sabit bir koordinata değil.
export function computeRtbTarget(id, origin) {
  const baseCoords = origin === "ADANA" ? ADANA_COORDS : ATATURK_COORDS;
  const rtbRow = Math.floor((id - 1) / RTB_COLS) - 1;
  const rtbCol = ((id - 1) % RTB_COLS) - 1;
  return [baseCoords[0] + rtbRow * RTB_SPACING_DEG, baseCoords[1] + rtbCol * RTB_SPACING_DEG];
}

// Kozmetik telemetri jitter'ı (hız/irtifa/pitch/roll/sinyal) + düşük batarya
// RTB tetikleyicisi — hem bağımsız (stepAircraft) hem takipçi
// (stepFollowerAircraft) uçaklar için ORTAK, TEK bir yerde hesaplanır. Böylece
// batarya iki kez boşalmaz ve "düşük batarya formasyonu KIRAR" kuralı tek
// yerden uygulanır (formationLeaderId burada null'lanır).
function applyTelemetryJitterAndBatteryCheck(ac, wind, onAlert) {
  const spd = Math.max(SPEED_MIN_KMH, Math.min(SPEED_MAX_KMH,
    ac.speed + (Math.random() - 0.5) * SPEED_JITTER_KMH
      + (wind.speed / 100) * (Math.random() - 0.5) * SPEED_WIND_JITTER_FACTOR));
  const alt = Math.max(ALTITUDE_MIN_FT, Math.min(ALTITUDE_MAX_FT, ac.altitude + (Math.random() - 0.5) * ALTITUDE_JITTER_FT));
  const pitch = Math.max(PITCH_MIN_DEG, Math.min(PITCH_MAX_DEG, (ac.pitch || 0) + (Math.random() - 0.5) * PITCH_JITTER_DEG));
  const roll  = Math.max(ROLL_MIN_DEG, Math.min(ROLL_MAX_DEG, (ac.roll  || 0) + (Math.random() - 0.5) * ROLL_JITTER_DEG));
  const bat = Math.max(0, ac.battery - BATTERY_DRAIN_PER_TICK);
  const fuel = Math.max(0, (ac.fuel ?? 100) - FUEL_DRAIN_PER_TICK);
  const riskScore = computeFuelBatteryRisk(fuel, bat);
  const sig = Math.max(0, Math.min(100, ac.signalStrength + (Math.random() - 0.5) * SIGNAL_JITTER_PCT));

  let { rtb, moving, targetCoords, currentTask, formationLeaderId, formationOffset } = ac;
  let waypoints = ac.waypoints || [];
  let loopWaypoints = ac.loopWaypoints || [];
  if (!rtb && bat < RTB_BATTERY_THRESHOLD) {
    rtb = true; moving = true; currentTask = "PISTE_DON";
    targetCoords = computeRtbTarget(ac.id, ac.origin);
    waypoints = []; // düşük batarya — kalan rota iptal, direkt üsse
    loopWaypoints = [];
    // Bir takipçi bile olsa düşük batarya formasyonu kırar — uçak bağımsız
    // üsse döner (bir sonraki tick'te normal rota fiziğiyle, bkz. stepSimulation'ın 1. pasosu).
    formationLeaderId = null; formationOffset = null;
    onAlert(`RTB:${ac.id}`, `LOW BATTERY — ${ac.name}`, "warning");
  }

  return { spd, alt, pitch, roll, bat, fuel, riskScore, sig, rtb, moving, targetCoords, waypoints, loopWaypoints, currentTask, formationLeaderId, formationOffset };
}

// Geofence/yasak bölge alarmlarını ve kara kutu örneklemesini uygular —
// bağımsız ve takipçi uçaklar için ORTAK (konum farklı hesaplanmış olsa da
// uyarı/loglama mantığı aynı).
function applyAlertsAndTelemetryLog(ac, currentCoords, sig, spd, alt, bat, rtb, zones, onAlert, onBlackboxSample) {
  const geoOut = !inGeofence(currentCoords, ac.origin);
  if (geoOut && !ac.geofenceAlert)
    onAlert(`GEO:${ac.id}`, `GEOFENCE BREACH — ${ac.name}`, "danger");
  if (sig < LOW_SIGNAL_THRESHOLD)
    onAlert(`SIG:${ac.id}`, `LINK LOSS — ${ac.name}`, "danger");

  // Kaçınma hesaplaması bir şekilde yetersiz kalırsa görünür bir güvenlik ağı
  if (zones && zones.length && zones.some(z => pointInPolygon(currentCoords, z.coordinates)))
    onAlert(`ZONE:${ac.id}`, `NO-FLY ZONE BREACH — ${ac.name}`, "danger");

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

  return { geoOut, trail };
}

// Bağımsız (takipçi OLMAYAN) uçak için bir tick ilerlet. Dönüş: { aircraft, arrived }
// arrived: SADECE rotanın tamamı bittiğinde true (ara waypoint'lere varış değil)
function stepAircraft(ac, wind, onAlert, onBlackboxSample, zones) {
  const j = applyTelemetryJitterAndBatteryCheck(ac, wind, onAlert);
  const { spd, alt, pitch, roll, bat, fuel, riskScore, sig, formationLeaderId, formationOffset } = j;
  let { rtb, moving, targetCoords, waypoints, loopWaypoints, currentTask } = j;

  let currentCoords = ac.currentCoords;
  let heading = ac.heading;
  let arrived = false;
  let swarmId = ac.swarmId;
  if (moving) {
    const result = calcNextPosition(currentCoords, targetCoords, MOVE_SPEED);
    currentCoords = result.coords;
    heading = result.heading;
    if (result.arrived) {
      if (waypoints.length > 0) {
        // Rotada sıradaki noktaya geç — durmadan devam et
        targetCoords = waypoints[0];
        waypoints = waypoints.slice(1);
      } else if (loopWaypoints.length > 0) {
        targetCoords = loopWaypoints[0];
        waypoints = loopWaypoints.slice(1);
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
    }
  }

  const { geoOut, trail } = applyAlertsAndTelemetryLog(ac, currentCoords, sig, spd, alt, bat, rtb, zones, onAlert, onBlackboxSample);

  const aircraft = {
    ...ac, currentCoords, targetCoords, waypoints, loopWaypoints, heading,
    speed: Math.round(spd), altitude: Math.round(alt),
    pitch: parseFloat(pitch.toFixed(1)), roll: parseFloat(roll.toFixed(1)),
    // ÖNEMLİ: bat/fuel tam hassasiyetiyle (yuvarlanmadan) saklanır — her tick
    // 1 ondalığa yuvarlayıp GERİ YAZMAK, tekli tick düşüşü (0.004) yuvarlama
    // eşiğinin (0.05) altında kaldığından değeri SONSUZA DEK aynı sayıda
    // takılı bırakırdı (79.996 her seferinde 80.0'a geri yuvarlanır, bir
    // sonraki tick yine 80'den başlar — asla azalmaz, düşük-batarya RTB'si de
    // asla tetiklenmezdi). Yuvarlama SADECE gösterimde yapılır (bkz.
    // UnitDetailsPanel.jsx/FormationBar.jsx'in `.toFixed(0)` çağrıları).
    battery: bat, fuel, signalStrength: Math.round(sig),
    riskScore, riskLevel: riskLevelFromScore(riskScore),
    moving, rtb, swarmId, geofenceAlert: geoOut, collisionAlert: false,
    trail, currentTask, formationLeaderId, formationOffset,
  };

  return { aircraft, arrived };
}

// Takipçi uçak — kendi kozmetik jitter'ı ve düşük batarya kontrolü BAĞIMSIZ
// çalışır (her uçağın kendi bataryası kendi tükenir), ama GERÇEK KONUMU rota
// fiziğiyle değil, liderin BU TICK'teki (stepSimulation'ın 1. pasosunda zaten
// güncellenmiş) konumu + göreli formasyon ofseti ile belirlenir. "Formasyon
// havada uçar, yere o şekilde konmaz" ilkesinin uygulaması budur.
function stepFollowerAircraft(ac, leader, wind, onAlert, onBlackboxSample, zones) {
  const j = applyTelemetryJitterAndBatteryCheck(ac, wind, onAlert);
  const { spd, alt, pitch, roll, bat, fuel, riskScore, sig } = j;

  // Düşük batarya bu tick'te formasyonu kırdıysa (j.formationLeaderId artık
  // null) — uçak bağımsız oldu, hedefi/waypoint'leri kuruldu, hareketi bir
  // sonraki tick'te 1. pasoya devrolur (bu tick'te henüz yer değiştirmez —
  // 33ms'lik ihmal edilebilir bir gecikme, kabul edilebilir sadeleştirme).
  if (j.formationLeaderId == null) {
    const { geoOut, trail } = applyAlertsAndTelemetryLog(ac, ac.currentCoords, sig, spd, alt, bat, j.rtb, zones, onAlert, onBlackboxSample);
    return {
      aircraft: {
        ...ac, targetCoords: j.targetCoords, waypoints: j.waypoints, loopWaypoints: j.loopWaypoints,
        speed: Math.round(spd), altitude: Math.round(alt),
        pitch: parseFloat(pitch.toFixed(1)), roll: parseFloat(roll.toFixed(1)),
        battery: bat, fuel, signalStrength: Math.round(sig), // tam hassasiyetle — bkz. stepAircraft'taki not
        riskScore, riskLevel: riskLevelFromScore(riskScore),
        moving: j.moving, rtb: j.rtb, geofenceAlert: geoOut, collisionAlert: false,
        trail, currentTask: j.currentTask, formationLeaderId: null, formationOffset: null,
      },
      arrived: false,
    };
  }

  // Lider bulunamıyorsa (örn. ayrıca RTB'lenip filodan farklı bir yola girdi)
  // savunmacı davranış: uçak olduğu yerde kalır, çökme olmaz.
  if (!leader) {
    const { geoOut, trail } = applyAlertsAndTelemetryLog(ac, ac.currentCoords, sig, spd, alt, bat, j.rtb, zones, onAlert, onBlackboxSample);
    return {
      aircraft: {
        ...ac, speed: Math.round(spd), altitude: Math.round(alt),
        pitch: parseFloat(pitch.toFixed(1)), roll: parseFloat(roll.toFixed(1)),
        battery: bat, fuel, signalStrength: Math.round(sig), // tam hassasiyetle — bkz. stepAircraft'taki not
        riskScore, riskLevel: riskLevelFromScore(riskScore),
        geofenceAlert: geoOut, collisionAlert: false, trail,
      },
      arrived: false,
    };
  }

  const [dLat, dLng] = ac.formationOffset ?? [0, 0];
  const currentCoords = [leader.currentCoords[0] + dLat, leader.currentCoords[1] + dLng];
  const targetCoords = Array.isArray(leader.targetCoords)
    ? [leader.targetCoords[0] + dLat, leader.targetCoords[1] + dLng]
    : currentCoords;
  const heading = leader.heading;
  const moving = leader.moving;
  let rtb = j.rtb;
  let swarmId = ac.swarmId;
  let arrived = false;
  let currentTask = leader.currentTask;

  if (!moving) {
    // Lider vardı (üsse döndü ya da göreve ulaştı) — takipçi de AYNI ANDA "varır".
    // formationLeaderId/formationOffset BİLEREK temizlenmiyor — uçak parkta
    // bile liderinin yanındaki göreli konumunda kalmaya devam eder (yeniden
    // dispatch/RTB/sürü dağıtma formasyonu açıkça kırana kadar).
    if (rtb) { rtb = false; swarmId = null; }
    arrived = true;
    currentTask = IDLE_TASK;
  }

  const { geoOut, trail } = applyAlertsAndTelemetryLog(ac, currentCoords, sig, spd, alt, bat, rtb, zones, onAlert, onBlackboxSample);

  const aircraft = {
    ...ac, currentCoords, targetCoords, heading,
    speed: Math.round(spd), altitude: Math.round(alt),
    pitch: parseFloat(pitch.toFixed(1)), roll: parseFloat(roll.toFixed(1)),
    battery: bat, fuel, signalStrength: Math.round(sig), // tam hassasiyetle — bkz. stepAircraft'taki not
    riskScore, riskLevel: riskLevelFromScore(riskScore),
    moving, rtb, swarmId, geofenceAlert: geoOut, collisionAlert: false,
    trail, currentTask,
  };

  return { aircraft, arrived };
}

export function markCollisions(list, pairs, onAlert) {
  const alarmed = new Set();
  pairs.forEach(([idA, idB]) => { alarmed.add(idA); alarmed.add(idB); });
  const next = list.map(ac => {
    if (!alarmed.has(ac.id)) return ac;
    const riskScore = Math.max(ac.riskScore ?? 0, RISK_ALARM_SCORE);
    return { ...ac, collisionAlert: true, riskScore, riskLevel: riskLevelFromScore(riskScore) };
  });
  // Çift başına .find() ile O(çift×n) yerine BİR KEZ kurulan Map ile O(1)
  // arama — O(n+çift) toplar. 250 uçak @ 30Hz'de çarpışan çift sayısı
  // arttıkça (yoğun formasyon/kesişme anları) eski maliyet ikinci dereceden
  // büyüyordu.
  const byId = new Map(next.map(ac => [ac.id, ac]));
  pairs.forEach(([idA, idB]) => {
    const a = byId.get(idA);
    const b = byId.get(idB);
    if (a && b) onAlert(`COL:${idA}-${idB}`, `CRITICAL DISTANCE — ${a.name} ↔ ${b.name}`, "danger");
  });
  return next;
}

// Tüm filoyu bir tick ilerlet. İKİ PASO: (1) takipçi olmayan (formationLeaderId
// yok) uçaklar normal rota fiziğiyle ilerler — mevcut davranış birebir aynı;
// (2) takipçiler, kendi liderinin BU TICK'te (1. pasoda) güncellenmiş
// konumuna + göreli formasyon ofsetine kilitlenir. Formasyonun havada
// korunması (yere konarken değil) bu iki-pasolu sıralamayla sağlanır — 1.
// paso liderleri hareket ettirmeden 2. paso çalışsaydı takipçiler bir tick
// GERİDE kalırdı.
// callbacks: { onAlert(key,msg,type), onBlackboxSample(id,name,sample) }
// zones: [{ id, points }] — kullanıcı tanımlı yasak bölgeler (güvenlik ağı kontrolü için)
// Dönüş: { aircraftList, arrivedIds }
export function stepSimulation(aircraftList, wind, callbacks, zones = []) {
  const arrivedIds = [];
  const byId = new Map();

  let next = aircraftList.map(ac => {
    if (ac.formationLeaderId != null) return ac; // 2. pasoda işlenecek
    const { aircraft, arrived } = stepAircraft(ac, wind, callbacks.onAlert, callbacks.onBlackboxSample, zones);
    if (arrived) arrivedIds.push(ac.id);
    byId.set(aircraft.id, aircraft);
    return aircraft;
  });

  next = next.map(ac => {
    if (ac.formationLeaderId == null) return ac; // 1. pasoda zaten işlendi
    const leader = byId.get(ac.formationLeaderId) ?? null;
    const { aircraft, arrived } = stepFollowerAircraft(ac, leader, wind, callbacks.onAlert, callbacks.onBlackboxSample, zones);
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
  // Called every throttled tick (~5Hz) for the life of any active mission —
  // a per-mission/per-member .find() over the whole fleet was O(missions ×
  // members × fleetSize). One Map built up front makes every lookup O(1).
  const aircraftById = new Map(aircraftList.map(a => [a.id, a]));

  return missions.map(m => {
    const members = m.aircraftIds
      .map(id => aircraftById.get(id))
      .filter(Boolean);
    const totalWaypoints = m.totalWaypoints || 1;

    let progressSum = 0;
    let maxEta = 0;
    members.forEach(ac => {
      const arrived = m.arrivedIds.has(ac.id);
      if (arrived) { progressSum += 1; return; }

      // Takipçi uçaklar kendi rotalarını hesaplamaz (bkz. dispatchRoute'un
      // lider-takipçi modeli, useSimulationEngine.js) — targetCoords/waypoints
      // alanları anlamsız/statiktir. İlerleme ve ETA, HER ZAMAN aynı göreli
      // konumda oldukları LİDERİN güncel rota verisinden okunur.
      const progressSource = ac.formationLeaderId != null
        ? (aircraftById.get(ac.formationLeaderId) ?? ac)
        : ac;

      const initial = m.initialDist.get(progressSource.id) || 0;
      const current = geoDist(progressSource.currentCoords, progressSource.targetCoords);
      const legsRemaining = 1 + (progressSource.waypoints?.length || 0);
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
