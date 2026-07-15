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
import { buildCircularLoiter, normalizeFreeformLoop } from "../engine/loiter.js";

const ALERT_COOLDOWN_MS = 8000;
const ALERT_LOG_MAX      = 50;
const BLACKBOX_RECORD_MAX = 5000;
const COMPLETED_MISSION_HISTORY_MAX = 20;

function makeBlackbox() {
  return { startTime: Date.now(), records: [], alerts: [], aircraftStats: {} };
}

function commandGroupsFor(selectedAircraft) {
  const groups = new Map();
  selectedAircraft.forEach(aircraft => {
    const key = aircraft.swarmId == null ? "unassigned" : `swarm:${aircraft.swarmId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(aircraft);
  });
  return [...groups.values()];
}

function retainMissionHistory(missions) {
  let completedToDrop = Math.max(0, missions.filter(mission => mission.status !== "ACTIVE").length - COMPLETED_MISSION_HISTORY_MAX);
  return missions.filter(mission => {
    if (mission.status === "ACTIVE" || completedToDrop === 0) return true;
    completedToDrop -= 1;
    return false;
  });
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

  const nextSwarmId = useCallback(() => {
    const highestExistingId = acRef.current.reduce((highest, aircraft) => {
      const swarmId = Number(aircraft.swarmId);
      return Number.isSafeInteger(swarmId) && swarmId > highest ? swarmId : highest;
    }, 0);
    const nextId = Math.max(swarmIdCounterRef.current, highestExistingId) + 1;
    swarmIdCounterRef.current = nextId;
    return nextId;
  }, []);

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
    const entry = { msg, type, time: new Date().toLocaleTimeString("en-GB", { hour12: false }) };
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
      // Bir tick'te fırlatılan beklenmeyen bir hata (bozuk bir bölge/uçak
      // şekli vb.) tüm interval'i sessizce durdurmamalı — acRef bir önceki
      // geçerli durumda kalır, bir sonraki tick normal şekilde denenir.
      try {
        const { aircraftList, arrivedIds } = stepSimulation(acRef.current, weatherRef.current, {
          onAlert: safeAlert,
          onBlackboxSample,
        }, getZones());
        acRef.current = aircraftList;

        // Görev varış takibi — bu tick'te varan uçaklar hangi göreve aitse işaretle
        if (arrivedIds.length && missionsRef.current.some(m => m.status === "ACTIVE")) {
          const arrivedSet = new Set(arrivedIds);
          missionsRef.current = retainMissionHistory(missionsRef.current.map(m => {
            if (m.status !== "ACTIVE") return m;
            const newlyArrived = m.aircraftIds.filter(id => arrivedSet.has(id) && !m.arrivedIds.has(id));
            if (!newlyArrived.length) return m;
            const nextArrived = new Set(m.arrivedIds);
            newlyArrived.forEach(id => nextArrived.add(id));
            const status = nextArrived.size >= m.aircraftIds.length ? "DONE" : "ACTIVE";
            return { ...m, arrivedIds: nextArrived, status };
          }));
        }

        notify({ arrivedIds });
      } catch (err) {
        console.error("Simülasyon tick hatası — bu tick atlandı:", err);
      }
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
  // rota (points=[wp1,wp2,...]) aynı yolu izler. LİDER-TAKİPÇİ modeli:
  // "formasyon havada uçar, yere o şekilde konmaz" — sadece LİDER (selected[0])
  // buildAvoidingRoute ile gerçek bir rota hesaplar; takipçiler kendi rotalarını
  // HESAPLAMAZ, her tick liderin o anki konumuna göreli formasyon ofsetiyle
  // kilitlenir (bkz. engine/simulationEngine.js'in lider-takipçi iki-pasolu
  // mekaniği). Böylece grup sadece VARIŞTA değil, UÇUŞ BOYUNCA şeklini korur.
  const dispatchRoute = useCallback((points, selectedIds, formationMode, missionTarget, options = {}) => {
    const selected = acRef.current.filter(ac => selectedIds.has(ac.id));
    if (selected.length === 0) return;
    const offsets = getFormationOffsets(selected.length, formationMode);
    // Tek nokta (orta tık/hedefe gönder) → HEDEFE_GIT, çok noktalı çizilmiş rota → ROTA_TAKIP
    const task = options.loop ? "LOITER" : points.length > 1 ? "ROTA_TAKIP" : "HEDEFE_GIT";

    // Seçili grup zaten TAMAMEN aynı (null olmayan) swarmId'yi paylaşıyorsa
    // (örn. "Sürü Oluştur" butonuyla önceden kurulmuş) o korunur — aksi halde
    // (2+ uçak, ortak kimlik yok) yeni bir swarmId basılır.
    let dispatchSwarmId = null;
    if (selected.length > 1) {
      const sharedSwarmId = selected[0].swarmId;
      const allShareSwarm = sharedSwarmId != null && selected.every(ac => ac.swarmId === sharedSwarmId);
      dispatchSwarmId = allShareSwarm ? sharedSwarmId : nextSwarmId();
    }

    // Lider HER ZAMAN selected[0] — kendi formasyon slotuna (offsets[0]) göre
    // gerçek rotasını alır. Lider bloklanırsa (bölge engeli) grubun TAMAMI
    // (takipçiler dahil) dispatch dışı kalır — mirror edilecek bir lider
    // hareketi olmadan takipçilerin gidecek bir yeri yoktur.
    const leader = selected[0];
    const [leadDLat, leadDLng] = offsets[0] ?? [0, 0];
    const leaderOffsetPoints = points.map(([lat, lng]) => [lat + leadDLat, lng + leadDLng]);
    const leaderRoute = buildAvoidingRoute(leader.currentCoords, leaderOffsetPoints, getZones());

    if (!leaderRoute) {
      safeAlert(
        `ROUTE_BLOCKED:${leader.name}`,
        `ROUTE PLANNING FAILED — zone obstruction: ${leader.name}`,
        "warning"
      );
      return;
    }

    const initialDist = new Map([[leader.id, geoDist(leader.currentCoords, leaderRoute[0])]]);
    const maxTotalWaypoints = leaderRoute.length;
    const dispatchedIds = selected.map(s => s.id);

    acRef.current = acRef.current.map(ac => {
      if (ac.id === leader.id) {
        return {
          ...ac, targetCoords: leaderRoute[0], waypoints: leaderRoute.slice(1),
          loopWaypoints: options.loop ? leaderRoute : [],
          moving: true, rtb: false, collisionAlert: false, geofenceAlert: false,
          currentTask: task, swarmId: dispatchSwarmId ?? ac.swarmId,
          formationLeaderId: null, formationOffset: null, // lider asla takipçi değildir
        };
      }
      if (!selectedIds.has(ac.id)) {
        if (!selectedIds.has(ac.formationLeaderId)) return ac;
        return {
          ...ac,
          moving: false,
          targetCoords: [...ac.currentCoords],
          waypoints: [],
          loopWaypoints: [],
          currentTask: "IDLE",
          formationLeaderId: null,
          formationOffset: null,
        };
      }
      const idx = selected.findIndex(s => s.id === ac.id);
      const [dLat, dLng] = offsets[idx] ?? [0, 0];
      return {
        ...ac,
        moving: true, rtb: false, collisionAlert: false, geofenceAlert: false,
        currentTask: task, swarmId: dispatchSwarmId ?? ac.swarmId,
        loopWaypoints: [],
        // Liderin KENDİ slotuna göre GÖRELİ ofset — hangi formasyonun "sıfır"
        // indeksi neresi olursa olsun (bkz. TelemetryData.js'in CRESCENT/WALL
        // gibi merkez-ağırlıklı şekilleri) grup içi dizilim her zaman doğru kalır.
        formationLeaderId: leader.id,
        formationOffset: [dLat - leadDLat, dLng - leadDLng],
      };
    });

    missionIdRef.current += 1;
    missionsRef.current = retainMissionHistory([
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
        loop: Boolean(options.loop),
        loiterMode: options.loiterMode ?? null,
      },
    ]);

    if (!options.deferNotify) notify();
  }, [notify, getZones, safeAlert, nextSwarmId]);

  const dispatchSelection = useCallback(({ points, selectedIds, formationMode, missionTarget, options = {} }) => {
    const selected = acRef.current.filter(aircraft => selectedIds.has(aircraft.id));
    const groups = commandGroupsFor(selected);
    groups.forEach(group => {
      dispatchRoute(points, new Set(group.map(aircraft => aircraft.id)), formationMode, missionTarget, {
        ...options,
        deferNotify: true,
      });
    });
    if (groups.length > 0) notify();
  }, [dispatchRoute, notify]);

  const sendToTarget = useCallback((latlng, selectedIds, formationMode) => {
    dispatchSelection({ points: [latlng], selectedIds, formationMode, missionTarget: latlng });
  }, [dispatchSelection]);

  // Serbest çizimle oluşturulan çok noktalı rota — waypoints: [[lat,lng], ...]
  const sendRoute = useCallback((waypoints, selectedIds, formationMode) => {
    if (!waypoints || waypoints.length === 0) return;
    dispatchSelection({
      points: waypoints,
      selectedIds,
      formationMode,
      missionTarget: waypoints[waypoints.length - 1],
    });
  }, [dispatchSelection]);

  const sendLoiter = useCallback((config, selectedIds, formationMode) => {
    const selected = acRef.current.filter(ac => selectedIds.has(ac.id));
    if (selected.length === 0) return;

    if (config?.mode === "CIRCULAR") {
      const groups = commandGroupsFor(selected);
      groups.forEach(group => {
        const center = group.reduce((sum, aircraft) => [
          sum[0] + aircraft.currentCoords[0] / group.length,
          sum[1] + aircraft.currentCoords[1] / group.length,
        ], [0, 0]);
        const points = buildCircularLoiter(center, config.radiusMeters, group[0].currentCoords);
        dispatchRoute(points, new Set(group.map(aircraft => aircraft.id)), formationMode, points[0], {
          loop: true,
          loiterMode: "CIRCULAR",
          deferNotify: true,
        });
      });
      if (groups.length > 0) notify();
      return;
    }

    const points = normalizeFreeformLoop(config?.waypoints);
    if (points.length < 3) return;
    dispatchSelection({
      points,
      selectedIds,
      formationMode,
      missionTarget: points[0],
      options: { loop: true, loiterMode: "FREEFORM" },
    });
  }, [dispatchRoute, dispatchSelection, notify]);

  const stopLoiter = useCallback((selectedIds) => {
    acRef.current = acRef.current.map(ac => selectedIds.has(ac.id) ? {
      ...ac,
      moving: false,
      targetCoords: [...ac.currentCoords],
      waypoints: [],
      loopWaypoints: [],
      currentTask: "IDLE",
      formationLeaderId: null,
      formationOffset: null,
    } : ac);
    const stoppedAt = Date.now();
    missionsRef.current = retainMissionHistory(missionsRef.current.map(mission => {
      if (!mission.loop || mission.status !== "ACTIVE") return mission;
      const remainingIds = mission.aircraftIds.filter(id => !selectedIds.has(id));
      if (remainingIds.length === mission.aircraftIds.length) return mission;
      if (remainingIds.length > 0) return { ...mission, aircraftIds: remainingIds };
      return { ...mission, status: "STOPPED", completedAt: stoppedAt };
    }));
    notify();
  }, [notify]);

  const sendRTB = useCallback((selectedIds) => {
    acRef.current = acRef.current.map(ac => {
      if (!selectedIds.has(ac.id)) return ac;
      // waypoints temizlenmezse üsse varınca stepAircraft eski rotanın kalan
      // noktalarına devam eder (rtb=true kalırken uçak fiilen üsten uzaklaşır) —
      // bkz. otomatik düşük-batarya RTB yolu (simulationEngine.js), aynı temizliği yapar.
      // formationLeaderId de temizlenir — computeRtbTarget her uçağı KENDİ üs
      // grid slotuna göndermek üzere kişiye özel, bu doğal olarak formasyonu dağıtır.
      return {
        ...ac, rtb: true, moving: true, currentTask: "PISTE_DON",
        targetCoords: computeRtbTarget(ac.id, ac.origin), waypoints: [], loopWaypoints: [],
        formationLeaderId: null, formationOffset: null,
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

  // Seçili uçakları (hangi sürüde olurlarsa olsunlar) tekrar nötr yapar VE
  // formasyon bağını (varsa) koparır — sürü dağılınca takipçilerin bir
  // lidere kilitli kalması anlamsız olurdu.
  const disbandSwarm = useCallback((selectedIds) => {
    if (!selectedIds || selectedIds.size === 0) return;
    acRef.current = acRef.current.map(ac => selectedIds.has(ac.id)
      ? { ...ac, swarmId: null, formationLeaderId: null, formationOffset: null }
      : ac);
    notify();
  }, [notify]);

  // Kullanıcının açık "Sürü Oluştur" eylemi — seçili 2+ uçağa yeni bir
  // swarmId atar (renk/kimlik), hiçbir hareket/dispatch GEREKTİRMEZ. Bunun
  // dispatchRoute'un otomatik sürü oluşturma davranışından farkı: uçaklar
  // park hâlindeyken bile önceden sürü kurulabilir; dispatchRoute daha sonra
  // bu paylaşılan swarmId'yi KORUR (yeniden basmaz, bkz. yukarısı).
  // Dönüş DEĞERİ (yeni swarmId) — SwarmCreateModal.jsx'in girilen (varsa)
  // ismi hangi swarmId'ye bağlayacağını bilmesi için (bkz. MapWindow.jsx).
  // Eskiden hiçbir şey döndürmüyordu; bu değişiklik GERİYE DÖNÜK UYUMLU —
  // dönüş değerini görmezden gelen çağıranlar etkilenmez.
  const formSwarm = useCallback((selectedIds) => {
    if (!selectedIds || selectedIds.size < 2) return undefined;
    const newSwarmId = nextSwarmId();
    acRef.current = acRef.current.map(ac => selectedIds.has(ac.id) ? { ...ac, swarmId: newSwarmId } : ac);
    notify();
    return newSwarmId;
  }, [notify, nextSwarmId]);

  // Sürüler arası HA yer değiştirme — iki uçağın swarmId'sini takas eder
  // (SwarmSwapModal.jsx'in onay akışının sonucu). formationLeaderId/Offset
  // her ikisinde de temizlenir — disbandSwarm'daki AYNI gerekçe: sürü
  // üyeliği değişince yarım kalmış bir formasyon bağı anlamsız kalırdı.
  const swapSwarmMembership = useCallback((idA, idB) => {
    const a = acRef.current.find(ac => ac.id === idA);
    const b = acRef.current.find(ac => ac.id === idB);
    if (!a || !b) return;
    acRef.current = acRef.current.map(ac => {
      if (ac.id === idA) return { ...ac, swarmId: b.swarmId, formationLeaderId: null, formationOffset: null };
      if (ac.id === idB) return { ...ac, swarmId: a.swarmId, formationLeaderId: null, formationOffset: null };
      return ac;
    });
    notify();
  }, [notify]);

  // Sabit kimlikli dönüş — acRef/subscribe/blackboxRef/alertLogRef/missionsRef
  // refs, geri kalanı useCallback ile zaten stabil. Bu memo olmadan
  // AircraftLayer/useThrottledSnapshot her ~200ms'lik throttled render'da
  // gereksiz yere abonelikten çıkıp yeniden abone olurdu.
  return useMemo(() => ({
    acRef, subscribe, blackboxRef, alertLogRef, missionsRef, weatherRef,
    sendToTarget, sendRoute, sendLoiter, stopLoiter, sendRTB, resetFleet, disbandSwarm, formSwarm, swapSwarmMembership, fleetVersion,
  }), [subscribe, sendToTarget, sendRoute, sendLoiter, stopLoiter, sendRTB, resetFleet, disbandSwarm, formSwarm, swapSwarmMembership, fleetVersion]);
}
