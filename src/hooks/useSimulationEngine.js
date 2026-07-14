// hooks/useSimulationEngine.js
// Simülasyonun tek sahibi: uçak filosunu bir ref'te tutar, 33ms'de bir tick atar,
// ve React state'i ZORLAMADAN abone olan taraflara (subscribe/notify) haber verir.
// Böylece "simülasyon ne sıklıkla ilerler" ile "React ne sıklıkla render eder"
// birbirinden ayrılır — 300 uçakta her tick'te tüm ağacı yeniden render etmek yerine
// sadece isteyen taraf (AircraftLayer = 30fps, UI paneller = ~5Hz) abone olur.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { generateInitialAircraftData, makeAdditionalAircraft, getFormationOffsets, ORBIT_TASK, IDLE_TASK } from "../services/TelemetryData.js";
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
  // swarmId -> en son kullanılan formationMode. disbandSwarm bir sürüden
  // alt grup/tekil uçak koparınca KALAN üyeleri BU formasyona göre yeniden
  // dizmek için (bkz. disbandSwarm) — dispatchRoute her dispatch'te günceller.
  const swarmFormationModeRef = useRef(new Map());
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
  const dispatchRoute = useCallback((points, selectedIds, formationMode, missionTarget) => {
    const selected = acRef.current.filter(ac => selectedIds.has(ac.id));
    if (selected.length === 0) return;
    const offsets = getFormationOffsets(selected.length, formationMode);
    // Tek nokta (orta tık/hedefe gönder) → HEDEFE_GIT, çok noktalı çizilmiş rota → ROTA_TAKIP
    const task = points.length > 1 ? "ROTA_TAKIP" : "HEDEFE_GIT";

    // Seçili grup zaten TAMAMEN aynı (null olmayan) swarmId'yi paylaşıyorsa
    // (örn. "Sürü Oluştur" butonuyla önceden kurulmuş) o korunur — aksi halde
    // (2+ uçak, ortak kimlik yok) yeni bir swarmId basılır.
    let dispatchSwarmId = null;
    if (selected.length > 1) {
      const sharedSwarmId = selected[0].swarmId;
      const allShareSwarm = sharedSwarmId != null && selected.every(ac => ac.swarmId === sharedSwarmId);
      dispatchSwarmId = allShareSwarm ? sharedSwarmId : ++swarmIdCounterRef.current;
      swarmFormationModeRef.current.set(dispatchSwarmId, formationMode);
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
          moving: true, rtb: false, geofenceAlert: false,
          currentTask: task, swarmId: dispatchSwarmId ?? ac.swarmId,
          formationLeaderId: null, formationOffset: null, // lider asla takipçi değildir
        };
      }
      if (!selectedIds.has(ac.id)) return ac;
      const idx = selected.findIndex(s => s.id === ac.id);
      const [dLat, dLng] = offsets[idx] ?? [0, 0];
      return {
        ...ac,
        moving: true, rtb: false, geofenceAlert: false,
        currentTask: task, swarmId: dispatchSwarmId ?? ac.swarmId,
        // Liderin KENDİ slotuna göre GÖRELİ ofset — hangi formasyonun "sıfır"
        // indeksi neresi olursa olsun (bkz. TelemetryData.js'in CRESCENT/WALL
        // gibi merkez-ağırlıklı şekilleri) grup içi dizilim her zaman doğru kalır.
        formationLeaderId: leader.id,
        formationOffset: [dLat - leadDLat, dLng - leadDLng],
      };
    });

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

  // "Çember At" komutu — dispatchRoute'un lider-takipçi/kaçınma mantığının
  // AYNISINI kullanır ama tek farkla: lider hedefine (çemberin kenar noktası)
  // vardığında IDLE'a düşmez, ORBIT_TASK dalı (bkz. simulationEngine.js#stepAircraft)
  // onu sürekli daire moduna geçirir — yeni bir komut (Hedefe Git/Rota/Üsse
  // Dönüş/Sürü Dağıt) verilene kadar sonsuza dek döner. edgePoint SADECE
  // yaklaşım hedefidir; gerçek yarıçap/merkez ayrıca (metre cinsinden) geçilir.
  const sendOrbit = useCallback((center, radiusMeters, edgePoint, selectedIds, formationMode) => {
    const selected = acRef.current.filter(ac => selectedIds.has(ac.id));
    if (selected.length === 0) return;
    const offsets = getFormationOffsets(selected.length, formationMode);

    let dispatchSwarmId = null;
    if (selected.length > 1) {
      const sharedSwarmId = selected[0].swarmId;
      const allShareSwarm = sharedSwarmId != null && selected.every(ac => ac.swarmId === sharedSwarmId);
      dispatchSwarmId = allShareSwarm ? sharedSwarmId : ++swarmIdCounterRef.current;
      swarmFormationModeRef.current.set(dispatchSwarmId, formationMode);
    }

    const leader = selected[0];
    const [leadDLat, leadDLng] = offsets[0] ?? [0, 0];
    const leaderEdgePoint = [edgePoint[0] + leadDLat, edgePoint[1] + leadDLng];
    const leaderRoute = buildAvoidingRoute(leader.currentCoords, [leaderEdgePoint], getZones());

    if (!leaderRoute) {
      safeAlert(
        `ROUTE_BLOCKED:${leader.name}`,
        `ORBIT PLANNING FAILED — zone obstruction: ${leader.name}`,
        "warning"
      );
      return;
    }

    acRef.current = acRef.current.map(ac => {
      if (ac.id === leader.id) {
        return {
          ...ac, targetCoords: leaderRoute[0], waypoints: leaderRoute.slice(1),
          moving: true, rtb: false, geofenceAlert: false,
          currentTask: ORBIT_TASK, swarmId: dispatchSwarmId ?? ac.swarmId,
          formationLeaderId: null, formationOffset: null,
          orbitCenter: center, orbitRadiusM: radiusMeters, orbitEngaged: false, orbitAngleDeg: 0,
        };
      }
      if (!selectedIds.has(ac.id)) return ac;
      const idx = selected.findIndex(s => s.id === ac.id);
      const [dLat, dLng] = offsets[idx] ?? [0, 0];
      return {
        ...ac,
        moving: true, rtb: false, geofenceAlert: false,
        currentTask: ORBIT_TASK, swarmId: dispatchSwarmId ?? ac.swarmId,
        formationLeaderId: leader.id,
        formationOffset: [dLat - leadDLat, dLng - leadDLng],
      };
    });

    notify();
  }, [notify, getZones, safeAlert]);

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
        targetCoords: computeRtbTarget(ac.id, ac.origin), waypoints: [],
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

  // Canlı uygulamada filo boyutunu DEĞİŞTİRİR — resetFleet'in AKSİNE hiçbir
  // şeyi (aktif mission'lar, kara kutu, seçim, uyarı geçmişi) silmez, sadece
  // idle havuzu büyütür/küçültür:
  //  - BÜYÜTME: makeAdditionalAircraft ile mevcut en yüksek id'den devam eden
  //    yeni idle uçaklar eklenir (üslerde belirir).
  //  - KÜÇÜLTME: SADECE gerçekten idle (moving=false, currentTask=IDLE_TASK,
  //    hiçbir sürüye bağlı değil) uçaklar çıkarılır, en yüksek id'den başlanır
  //    (en son eklenenler önce gider) — hareket hâlindeki/sürüye bağlı/mission
  //    uçaklarına ASLA dokunulmaz. Yeterli idle uçak yoksa istenen sayıya
  //    tam inilemez, mevcut kadarı çıkarılıp bir uyarı basılır.
  const adjustFleetSize = useCallback((newCount) => {
    const current = acRef.current;
    const diff = newCount - current.length;
    if (diff === 0) return;

    if (diff > 0) {
      const maxId = current.reduce((m, ac) => Math.max(m, ac.id), 0);
      acRef.current = [...current, ...makeAdditionalAircraft(diff, maxId + 1)];
    } else {
      const toRemove = -diff;
      const removableIds = current
        .filter(ac => !ac.moving && ac.currentTask === IDLE_TASK && ac.swarmId == null)
        .sort((a, b) => b.id - a.id)
        .slice(0, toRemove)
        .map(ac => ac.id);
      if (removableIds.length < toRemove) {
        safeAlert(
          "FLEET_RESIZE",
          `Only ${removableIds.length}/${toRemove} aircraft could be removed — the rest are active/dispatched/in a swarm.`,
          "warning"
        );
      }
      const removeSet = new Set(removableIds);
      acRef.current = current.filter(ac => !removeSet.has(ac.id));
    }
    setFleetVersion(v => v + 1);
    notify();
  }, [notify, safeAlert]);

  // Seçili uçakları (hangi sürüde olurlarsa olsunlar) tekrar nötr yapar VE
  // formasyon bağını (varsa) koparır — sürü dağılınca takipçilerin bir
  // lidere kilitli kalması anlamsız olurdu.
  const disbandSwarm = useCallback((selectedIds) => {
    if (!selectedIds || selectedIds.size === 0) return;

    // Eylemden ÖNCEKİ kararlı görüntü — takipçilerin kendi targetCoords/
    // waypoints'i hiçbir zaman güncellenmez (bkz. stepFollowerAircraft),
    // gerçek rota verisi SADECE formationLeaderId==null olan GERÇEK liderde
    // yaşar. Kimin "gerçek lider" olduğunu ayrılan uçakları null'lamadan
    // ÖNCE tespit etmemiz gerekiyor.
    const before = acRef.current;

    // Ayrılan uçakların (eylemden ÖNCEKİ) swarmId'lerini topla — sadece
    // bunlar için KALAN üyeleri yeniden dizmemiz gerekiyor.
    const affectedSwarmIds = new Set(
      before.filter(ac => selectedIds.has(ac.id) && ac.swarmId != null).map(ac => ac.swarmId)
    );

    // Ayrılan bir uçak GERÇEK lider DEĞİLSE (yani bir takipçiyse) kendi
    // targetCoords/waypoints'i bayat/eski kalmıştır (formasyondayken hiç
    // güncellenmedi) — bağımsız olunca o bayat hedefe doğru aniden
    // fırlamasın diye OLDUĞU YERDE dondurulur (targetCoords=currentCoords,
    // moving:false). GERÇEK lider ayrılıyorsa kendi hâlihazırda geçerli
    // rotasını korumaya devam eder (dokunulmaz).
    let next = before.map(ac => {
      if (!selectedIds.has(ac.id)) return ac;
      const wasRealLeader = ac.formationLeaderId == null;
      const base = { ...ac, swarmId: null, formationLeaderId: null, formationOffset: null };
      if (wasRealLeader) return base;
      return { ...base, targetCoords: ac.currentCoords, waypoints: [], moving: false, currentTask: IDLE_TASK };
    });

    // Bir alt grup/tekil uçak ayrılınca KALAN üyeler ESKİ formasyon
    // slotlarında (boşluk bırakarak) kalıyordu — artık swarmFormationModeRef'te
    // saklanan son formasyon moduna göre YENİ (küçülmüş) sayıya uyacak
    // şekilde yeniden diziliyorlar. Sürü hiç dispatch edilmemişse (yalnızca
    // formSwarm ile kurulmuş, hiç uçmamışsa) swarmFormationModeRef'te kayıt
    // yoktur — o durumda yeniden dizecek bir formasyon YOKTUR, atlanır.
    affectedSwarmIds.forEach(swarmId => {
      const formationMode = swarmFormationModeRef.current.get(swarmId);

      // GERÇEK lider (eylemden ÖNCE, tüm grup içinde formationLeaderId==null
      // olan TEK uçak) ayrılan grubun içindeyse KALAN takipçilerin uçacak
      // gerçek bir rotası kalmaz — yeni lider bu gerçek liderin O ANKİ uçuş
      // durumunu (hedef/waypoint/görev) DEVRALMALI, aksi halde hepsi bayat
      // hedeflere doğru dağılır (screenshot'taki kaos budur).
      const realLeaderBefore = before.find(ac => ac.swarmId === swarmId && ac.formationLeaderId == null);
      const leaderRemoved = !!realLeaderBefore && selectedIds.has(realLeaderBefore.id);
      const inheritFromRealLeader = (ac) => leaderRemoved
        ? { ...ac, targetCoords: realLeaderBefore.targetCoords, waypoints: realLeaderBefore.waypoints, moving: realLeaderBefore.moving, currentTask: realLeaderBefore.currentTask, rtb: realLeaderBefore.rtb }
        : ac;

      const remaining = next.filter(ac => ac.swarmId === swarmId);
      if (remaining.length === 0) {
        swarmFormationModeRef.current.delete(swarmId);
        return;
      }
      if (remaining.length === 1) {
        // Tek kalan uçak artık "takipçi" olamaz — bağımsız/lider olur.
        next = next.map(ac => ac.id === remaining[0].id
          ? inheritFromRealLeader({ ...ac, formationLeaderId: null, formationOffset: null })
          : ac);
        return;
      }
      if (!formationMode) return;

      const offsets = getFormationOffsets(remaining.length, formationMode);
      const [leadDLat, leadDLng] = offsets[0] ?? [0, 0];
      // Gerçek lider hâlâ kalan grupta ise o kalır; ayrıldıysa remaining[0]
      // yeni lider olur ve gerçek liderin uçuş durumunu devralır.
      const oldLeader = (!leaderRemoved && realLeaderBefore) ? realLeaderBefore : remaining[0];
      const idxById = new Map(remaining.map((ac, idx) => [ac.id, idx]));

      next = next.map(ac => {
        if (ac.swarmId !== swarmId) return ac;
        if (ac.id === oldLeader.id) {
          return inheritFromRealLeader({ ...ac, formationLeaderId: null, formationOffset: null });
        }
        const [dLat, dLng] = offsets[idxById.get(ac.id)] ?? [0, 0];
        return { ...ac, formationLeaderId: oldLeader.id, formationOffset: [dLat - leadDLat, dLng - leadDLng] };
      });
    });

    acRef.current = next;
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
    swarmIdCounterRef.current += 1;
    const newSwarmId = swarmIdCounterRef.current;
    acRef.current = acRef.current.map(ac => selectedIds.has(ac.id) ? { ...ac, swarmId: newSwarmId } : ac);
    notify();
    return newSwarmId;
  }, [notify]);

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
    sendToTarget, sendRoute, sendOrbit, sendRTB, resetFleet, adjustFleetSize, disbandSwarm, formSwarm, swapSwarmMembership, fleetVersion,
  }), [subscribe, sendToTarget, sendRoute, sendOrbit, sendRTB, resetFleet, adjustFleetSize, disbandSwarm, formSwarm, swapSwarmMembership, fleetVersion]);
}
