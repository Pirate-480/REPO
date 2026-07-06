// hooks/useSimulationEngine.js
// Simülasyonun tek sahibi: uçak filosunu bir ref'te tutar, 33ms'de bir tick atar,
// ve React state'i ZORLAMADAN abone olan taraflara (subscribe/notify) haber verir.
// Böylece "simülasyon ne sıklıkla ilerler" ile "React ne sıklıkla render eder"
// birbirinden ayrılır — 300 uçakta her tick'te tüm ağacı yeniden render etmek yerine
// sadece isteyen taraf (AircraftLayer = 30fps, UI paneller = ~5Hz) abone olur.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { generateInitialAircraftData, getFormationOffsets } from "../services/TelemetryData.js";
import { randomWind, geoDist } from "../services/RouteOptimizer.js";
import { stepSimulation, computeRtbTarget, TICK_MS } from "../engine/simulationEngine.js";
import { buildAvoidingRoute } from "../engine/geometry.js";

const ALERT_COOLDOWN_MS = 8000;
const ALERT_LOG_MAX      = 50;
const BLACKBOX_RECORD_MAX = 5000;
const MISSION_HISTORY_MAX = 20;

function makeBlackbox() {
  return { startTime: Date.now(), records: [], alerts: [], aircraftStats: {} };
}

// drawingsRef: DrawingStore'un senkron ref'i (bkz. hooks/useDrawingStore.js) —
// motor buradan SADECE type==="zone" olan çizimleri okur (geofence/kaçınma
// kontrolü için). Bölge oluşturma/silme artık motorun değil, DrawingStore'un
// sorumluluğu — motor yalnızca tüketici.
export function useSimulationEngine(initialCount, drawingsRef, active = true) {
  const acRef         = useRef(generateInitialAircraftData(initialCount));
  const listenersRef  = useRef(new Set());
  const blackboxRef   = useRef(makeBlackbox());
  const alertLogRef    = useRef([]);
  const cooldownsRef  = useRef({});
  const weatherRef    = useRef(randomWind());
  const missionsRef   = useRef([]);
  const missionIdRef  = useRef(0);
  const swarmIdCounterRef = useRef(0); // "Sürü Oluştur" ile atanan sıradaki sürü numarası
  // AircraftLayer'ın billboard koleksiyonunu ne zaman yeniden kuracağını bilmesi
  // için filo kompozisyonu değiştiğinde (resetFleet) artan sayaç — WS motoruyla
  // ortak bir sözleşme (bkz. useTelemetrySocket.js'in fleetVersion'ı).
  const [fleetVersion, setFleetVersion] = useState(0);

  const getZones = useCallback(
    () => (drawingsRef?.current ?? []).filter(d => d.type === "zone"),
    [drawingsRef]
  );

  // event: opsiyonel — örn. { arrivedIds } — ilgilenmeyen abone yok sayar
  const notify = useCallback((event) => {
    listenersRef.current.forEach(fn => fn(event));
  }, []);

  const subscribe = useCallback((fn) => {
    listenersRef.current.add(fn);
    return () => listenersRef.current.delete(fn);
  }, []);

  const safeAlert = useCallback((key, msg, type) => {
    const now = Date.now();
    if (cooldownsRef.current[key] && now - cooldownsRef.current[key] < ALERT_COOLDOWN_MS) return;
    cooldownsRef.current[key] = now;
    const entry = { msg, type, time: new Date().toLocaleTimeString("tr-TR") };
    blackboxRef.current.alerts.push(entry);
    alertLogRef.current = [...alertLogRef.current, entry].slice(-ALERT_LOG_MAX);
  }, []);

  const onBlackboxSample = useCallback((id, name, sample) => {
    if (!blackboxRef.current.aircraftStats[id])
      blackboxRef.current.aircraftStats[id] = { name, speedSum: 0, ticks: 0, rtbCount: 0, finalBattery: sample.bat };
    const st = blackboxRef.current.aircraftStats[id];
    st.speedSum += sample.spd; st.ticks++;
    if (sample.rtbJustTriggered) st.rtbCount++;
    st.finalBattery = sample.bat;

    const records = blackboxRef.current.records;
    records.push(sample);
    if (records.length > BLACKBOX_RECORD_MAX) records.splice(0, records.length - BLACKBOX_RECORD_MAX);
  }, []);

  // ── Ana tick döngüsü ─────────────────────────────────────────
  // active=false (örn. veri kaynağı WS'e çevrildiğinde) iken setInterval hiç
  // kurulmaz — pasif motor CPU/zamanlayıcı maliyeti üretmez.
  useEffect(() => {
    if (!active) return;
    const tick = () => {
      const { aircraftList, arrivedIds } = stepSimulation(acRef.current, weatherRef.current, {
        onAlert: safeAlert,
        onBlackboxSample,
      }, getZones());
      acRef.current = aircraftList;

      // Görev varış takibi — bu tick'te varan uçaklar hangi göreve aitse işaretle
      if (arrivedIds.length && missionsRef.current.some(m => m.status === "ACTIVE")) {
        const arrivedSet = new Set(arrivedIds);
        missionsRef.current = missionsRef.current.map(m => {
          if (m.status !== "ACTIVE") return m;
          const newlyArrived = m.aircraftIds.filter(id => arrivedSet.has(id) && !m.arrivedIds.has(id));
          if (!newlyArrived.length) return m;
          const nextArrived = new Set(m.arrivedIds);
          newlyArrived.forEach(id => nextArrived.add(id));
          const status = nextArrived.size >= m.aircraftIds.length ? "DONE" : "ACTIVE";
          return { ...m, arrivedIds: nextArrived, status };
        });
      }

      notify({ arrivedIds });
    };
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [active, safeAlert, onBlackboxSample, notify, getZones]);

  // ── Rüzgar — 60sn'de bir ──────────────────────────────────────
  useEffect(() => {
    const t = setInterval(() => { weatherRef.current = randomWind(); }, 60000);
    return () => clearInterval(t);
  }, []);

  // Ortak dispatch mantığı — tek hedef (points=[latlng]) ve çok noktalı serbest
  // rota (points=[wp1,wp2,...]) aynı yolu izler: her uçak için formasyon ofseti
  // uygulanır, sonra rota yasak bölgelere karşı kontrol edilip gerekirse
  // etrafından dolanacak şekilde genişletilir (buildAvoidingRoute).
  const dispatchRoute = useCallback((points, selectedIds, formationMode, missionTarget) => {
    const selected = acRef.current.filter(ac => selectedIds.has(ac.id));
    if (selected.length === 0) return;
    const offsets = getFormationOffsets(selected.length, formationMode);
    const initialDist = new Map();
    let maxTotalWaypoints = 1;
    // Tek nokta (orta tık/hedefe gönder) → HEDEFE_GIT, çok noktalı çizilmiş rota → ROTA_TAKIP
    const task = points.length > 1 ? "ROTA_TAKIP" : "HEDEFE_GIT";

    // Seçilip birlikte uçan HA'lar tanım gereği bir sürüdür — ayrı bir "Sürü
    // Oluştur" eylemine gerek yok: 2+ uçak birlikte gönderildiğinde o anki
    // sürü olarak renklendirilir (bkz. engine/swarmColors.js).
    let dispatchSwarmId = null;
    if (selected.length > 1) {
      swarmIdCounterRef.current += 1;
      dispatchSwarmId = swarmIdCounterRef.current;
    }

    // Bölge engeli nedeniyle rota kurulamayan uçaklar dispatch dışı bırakılır —
    // buildAvoidingRoute null dönerse o uçak eski görevinde/durumunda kalır ve
    // kullanıcı aşağıda tek bir uyarıyla bilgilendirilir (bkz. routeAroundZones).
    const dispatchedIds = [];
    const blockedNames = [];

    acRef.current = acRef.current.map(ac => {
      if (!selectedIds.has(ac.id)) return ac;
      const idx = selected.findIndex(s => s.id === ac.id);
      const [dLat, dLng] = offsets[idx] ?? [0, 0];
      const offsetPoints = points.map(([lat, lng]) => [lat + dLat, lng + dLng]);
      const route = buildAvoidingRoute(ac.currentCoords, offsetPoints, getZones());

      if (!route) {
        blockedNames.push(ac.name);
        return ac;
      }

      initialDist.set(ac.id, geoDist(ac.currentCoords, route[0]));
      maxTotalWaypoints = Math.max(maxTotalWaypoints, route.length);
      dispatchedIds.push(ac.id);

      return {
        ...ac, targetCoords: route[0], waypoints: route.slice(1),
        moving: true, rtb: false, collisionAlert: false, geofenceAlert: false,
        currentTask: task,
        swarmId: dispatchSwarmId ?? ac.swarmId,
      };
    });

    if (blockedNames.length) {
      safeAlert(
        `ROUTE_BLOCKED:${blockedNames.join(",")}`,
        `ROTA PLANLANAMADI — bölge engeli: ${blockedNames.join(", ")}`,
        "warning"
      );
    }
    if (dispatchedIds.length === 0) return; // hiçbir uçak için görev oluşturulamadı

    missionIdRef.current += 1;
    missionsRef.current = [
      ...missionsRef.current,
      {
        id: missionIdRef.current,
        target: missionTarget,
        aircraftIds: dispatchedIds,
        initialDist,
        totalWaypoints: maxTotalWaypoints,
        arrivedIds: new Set(),
        status: "ACTIVE",
        createdAt: Date.now(),
      },
    ].slice(-MISSION_HISTORY_MAX);

    notify();
  }, [notify, getZones, safeAlert]);

  const sendToTarget = useCallback((latlng, selectedIds, formationMode) => {
    dispatchRoute([latlng], selectedIds, formationMode, latlng);
  }, [dispatchRoute]);

  // Serbest çizimle oluşturulan çok noktalı rota — waypoints: [[lat,lng], ...]
  const sendRoute = useCallback((waypoints, selectedIds, formationMode) => {
    if (!waypoints || waypoints.length === 0) return;
    dispatchRoute(waypoints, selectedIds, formationMode, waypoints[waypoints.length - 1]);
  }, [dispatchRoute]);

  const sendRTB = useCallback((selectedIds) => {
    acRef.current = acRef.current.map(ac => {
      if (!selectedIds.has(ac.id)) return ac;
      // waypoints temizlenmezse üsse varınca stepAircraft eski rotanın kalan
      // noktalarına devam eder (rtb=true kalırken uçak fiilen üsten uzaklaşır) —
      // bkz. otomatik düşük-batarya RTB yolu (simulationEngine.js), aynı temizliği yapar.
      return {
        ...ac, rtb: true, moving: true, currentTask: "PISTE_DON",
        targetCoords: computeRtbTarget(ac.id, ac.origin), waypoints: [],
      };
    });
    notify();
  }, [notify]);

  const resetFleet = useCallback((count) => {
    acRef.current = generateInitialAircraftData(count);
    blackboxRef.current = makeBlackbox();
    alertLogRef.current = [];
    cooldownsRef.current = {};
    missionsRef.current = [];
    missionIdRef.current = 0;
    swarmIdCounterRef.current = 0;
    setFleetVersion(v => v + 1);
    notify();
  }, [notify]);

  // Seçili uçakları (hangi sürüde olurlarsa olsunlar) tekrar nötr yapar. Sürü
  // OLUŞTURMA için ayrı bir eylem yok — 2+ HA birlikte gönderildiğinde
  // dispatchRoute onları otomatik olarak sürü sayar (bkz. yukarısı).
  const disbandSwarm = useCallback((selectedIds) => {
    if (!selectedIds || selectedIds.size === 0) return;
    acRef.current = acRef.current.map(ac => selectedIds.has(ac.id) ? { ...ac, swarmId: null } : ac);
    notify();
  }, [notify]);

  // Sabit kimlikli dönüş — acRef/subscribe/blackboxRef/alertLogRef/missionsRef
  // refs, geri kalanı useCallback ile zaten stabil. Bu memo olmadan
  // AircraftLayer/useThrottledSnapshot her ~200ms'lik throttled render'da
  // gereksiz yere abonelikten çıkıp yeniden abone olurdu.
  return useMemo(() => ({
    acRef, subscribe, blackboxRef, alertLogRef, missionsRef,
    sendToTarget, sendRoute, sendRTB, resetFleet, disbandSwarm, fleetVersion,
  }), [subscribe, sendToTarget, sendRoute, sendRTB, resetFleet, disbandSwarm, fleetVersion]);
}
