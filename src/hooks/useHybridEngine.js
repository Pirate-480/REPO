// hooks/useHybridEngine.js
// "Canlı (WS)" veri kaynağının YENİ (gerçek Python backend'ine bağlanan)
// uygulaması — useSimulationEngine/useTelemetrySocket ile AYNI dış yüzeyi
// sunar (bkz. o iki hook'un başlık yorumları), MapWindow.jsx hangisinin aktif
// olduğunu bilmeden tüketir.
//
// HİBRİT MODEL: backend'de "park hâlinde bekleyen filo" kavramı yok (uçaklar
// SADECE bir mission planlandığında var oluyor) — bu yüzden bekleyen filo
// AYNEN yerel useSimulationEngine ile simüle edilir (`sim`). Kullanıcı bir
// hedefe "gönder" dediği anda (sendToTarget/sendRoute → dispatchToBackend):
//   1. Seçili uçaklar `sim.acRef.current`'TA KALIR (haritadan KAYBOLMAZ) —
//      sadece currentTask="GOREV_PLANLANIYOR" olarak işaretlenir. Gerçek
//      terrain/roadmap planlaması saniyeler sürebileceğinden, uçakları bu süre
//      boyunca haritadan tamamen silmek kullanıcının "uçakları izleyememesi"ne
//      yol açıyordu — artık park hâlinde ama GÖRÜNÜR kalıyorlar.
//   2. Gerçek backend'e POST /plan → GET /plan/status/{id} (READY'e kadar
//      poll) → ws://.../ws/telemetry/{id} akışı kurulur (bkz.
//      services/backendMissionClient.js) — GERÇEK MAVLink v2 baytları taşır
//      (backend'in kendi index.html demosunun kullandığı /ws/telemetry-json/{id}
//      JSON uç noktasının AKSİNE).
//   3. İLK telemetri mesajı GERÇEKTEN gelince (handleMavlinkMessages'ın ilk
//      çağrısı) uçaklar `sim.acRef.current`'tan ÇIKARILIR ve mission'ın canlı
//      (backend'den gelen) konumuna devredilir — yani "elden ele geçiş" idle↔
//      mission arasında hiçbir görünmezlik boşluğu OLMADAN olur.
//   4. Gelen MAVLink GLOBAL_POSITION_INT mesajları (mavlinkDecoder.js#decodeMavlinkBatch
//      ile çözülür, mavlinkMessagesToWireRows ile [orijinalId, sayısalSwarmId,
//      lat, lon, alt, heading, speed] wire-row şekline çevrilir) MEVCUT, test
//      edilmiş telemetryReconciler.js#mergeFrame'e verilir — halka-tamponlu iz,
//      yer-değiştirmez nesne, stale-eviction sıfırdan yazılmaz. applyDetection
//      KASITLI OLARAK kullanılmıyor — backend zaten kendi terrain/collision
//      güvenliğini sunucu tarafında yapıyor, yerel ATATÜRK/ADANA geofence
//      kutusu bir backend hedefine dışarıdan bakınca anlamsız kalırdı.
//   5. Planlama/bekleme başarısız olursa (uçaklar zaten idle filodan hiç
//      çıkmadığından "geri ekleme" gerekmez) sadece currentTask eski hâline
//      (BEKLEMEDE) döner.
//
// İLK SÜRÜM KAPSAM DIŞI: aynı anda birden fazla backend mission'ı (ikinci bir
// dispatch, aktif bir mission varken reddedilir); RTB/Sürü Oluştur/Dağıt/
// Değiştir SADECE hâlâ idle olan (mission'a bağlı OLMAYAN) uçaklara uygulanır,
// diğerleri için no-op + console.warn (mevcut warnNoCommandChannel deseniyle
// aynı ruhta).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSimulationEngine } from "./useSimulationEngine.js";
import { WS_STATUS } from "../services/TelemetrySocket.js";
import {
  planMission, waitForMissionReady, createMissionSocket, createMissionSocketJson,
  DEFAULT_API_BASE_URL, DEFAULT_WS_BASE_URL,
} from "../services/backendMissionClient.js";
import { toBackendFormationName } from "../engine/backendFormationMap.js";
import { mergeFrame } from "../services/telemetryReconciler.js";
import { mavlinkMessagesToWireRows } from "../services/mavlinkDecoder.js";
import { IDLE_TASK, degToCompass } from "../services/TelemetryData.js";
import { metersToFeet } from "../engine/units.js";

// GEÇİCİ ANAHTAR — bkz. backendMissionClient.js#createMissionSocketJson dosya
// başı yorumu: main branch'ten çekilen backend /ws/telemetry'de artık gerçek
// MAVLink değil "SWM" binary paketi gönderiyor, mavlinkDecoder.js bunu çözemez.
// Backend MAVLink kodlayıcısı geri gelene kadar false — o zaman true'ya çevrilip
// bu bayrak + createMissionSocketJson + handleJsonRows tamamen silinmeli.
const USE_TEMP_JSON_ADAPTER = true;

const ALERT_LOG_MAX = 50;
// sim'in KENDİ "Sürü Oluştur" swarmId sayacıyla (1,2,3...) ÇAKIŞMAMASI için
// mission swarmId'leri ayrı, yüksek bir aralıktan basılır — aksi halde
// getSwarmColor aynı sayısal id'yi aynı renkle boyar, iki farklı grup
// birbirine karışabilirdi.
const MISSION_SWARM_ID_BASE = 100000;
const MAX_BACKEND_N = 50;
// planMission çağrısında start/goal.alt için gönderilen sabit — bkz.
// dispatchToBackend içindeki ayrıntılı gerekçe: backend'in kendi zemin+güvenlik
// payı clamp'inin HER ZAMAN devreye girmesi için kasıtlı olarak düşük.
const MISSION_REQUEST_ALTITUDE = 0;

export function useHybridEngine(initialCount, drawingsRef, active = false) {
  const sim = useSimulationEngine(initialCount, drawingsRef, active);

  const combinedAcRef = useRef(sim.acRef.current);
  const listenersRef = useRef(new Set());
  const missionByIdRef = useRef(new Map());
  const missionLastSeenAtRef = useRef(new Map());
  const missionMetaRef = useRef(null); // { missionId, originalAircraft, swarmId, socket, abortController } | null
  const missionSwarmCounterRef = useRef(0);
  const [wsStatus, setWsStatus] = useState(WS_STATUS.IDLE);
  // Bekleyen filodayken (henüz mission handoff olmamışken) sim'in kendi
  // (mock) rüzgarını yansıtır; canlı mission telemetrisi geldikten sonra
  // backend'in GERÇEK rüzgarına (main.py#environment_payload) geçilir — bkz.
  // recombine/handleJsonFrame. UnitDetailsPanel'in okuduğu {dir, speed} eski
  // şemasıyla uyumlu, ek olarak hassas `degree` alanı taşır.
  const weatherRef = useRef(sim.weatherRef.current);
  // HA ağırlık merkezi (main.py#environment_payload#center_of_mass) — sadece
  // canlı mission sırasında dolu, aksi halde null.
  const centerOfMassRef = useRef(null);

  const notify = useCallback((event) => {
    listenersRef.current.forEach(fn => fn(event));
  }, []);

  const subscribe = useCallback((fn) => {
    listenersRef.current.add(fn);
    return () => listenersRef.current.delete(fn);
  }, []);

  // useSimulationEngine.js#safeAlert ile AYNI iki hedefe yazar: alertLogRef
  // (SidePanel'in "ALARM" sekmesindeki CANLI liste) VE blackboxRef.current.alerts
  // (Kara Kutu raporunun "İkaz Özeti" bölümü) — sadece alertLogRef'e yazmak
  // mesajı canlı listede gösterirdi ama Kara Kutu raporunda hiç görünmezdi.
  const pushAlert = useCallback((msg, type) => {
    const entry = { msg, type, time: new Date().toLocaleTimeString("en-GB", { hour12: false }) };
    sim.blackboxRef.current.alerts.push(entry);
    sim.alertLogRef.current = [...sim.alertLogRef.current, entry].slice(-ALERT_LOG_MAX);
  }, [sim]);

  const recombine = useCallback(() => {
    const missionAircraft = missionMetaRef.current ? Array.from(missionByIdRef.current.values()) : [];
    combinedAcRef.current = [...sim.acRef.current, ...missionAircraft];
    // Mission handoff olana kadar (gerçek telemetri henüz akmıyorken) rüzgar
    // göstergesi sim'in kendi (mock) rüzgarını izler — handoff sonrası
    // handleJsonFrame gerçek rüzgarı yazar, burada ÜZERİNE YAZILMAZ.
    if (!missionMetaRef.current?.handedOff) {
      weatherRef.current = sim.weatherRef.current;
    }
    notify();
  }, [sim, notify]);

  // sim'in kendi tick'i (idle filo hareketi/batarya tükenmesi) her ilerlediğinde birleştir.
  useEffect(() => sim.subscribe(recombine), [sim, recombine]);

  // Veri kaynağı WS'ten SIM'e geri alınırsa aktif mission'ı (varsa) sonlandır.
  useEffect(() => {
    if (active || !missionMetaRef.current) return;
    missionMetaRef.current.abortController.abort();
    missionMetaRef.current.socket?.close();
    // Henüz handoff olmamışsa (hâlâ "Görev Planlanıyor" etiketiyle idle
    // filoda görünen uçaklar varsa) etiketi geri al — aksi halde artık hiçbir
    // mission tarafından takip edilmeyen uçaklar kalıcı olarak bu etikette takılı kalırdı.
    if (!missionMetaRef.current.handedOff) {
      const pendingIdSet = missionMetaRef.current.dispatchedIdSet;
      sim.acRef.current = sim.acRef.current.map(ac =>
        pendingIdSet.has(ac.id) ? { ...ac, currentTask: IDLE_TASK } : ac);
    }
    missionMetaRef.current = null;
    missionByIdRef.current = new Map();
    missionLastSeenAtRef.current = new Map();
    centerOfMassRef.current = null;
    setWsStatus(WS_STATUS.IDLE);
    recombine();
  }, [active, sim, recombine]);

  // Unmount'ta bekleyen bir mission'ı yarıda bırakma.
  useEffect(() => () => {
    missionMetaRef.current?.abortController.abort();
    missionMetaRef.current?.socket?.close();
  }, []);

  const handleMavlinkMessages = useCallback((messages) => {
    const meta = missionMetaRef.current;
    if (!meta) return; // resetFleet ile bu arada iptal edildi

    // İLK gerçek telemetri mesajı — uçaklar bu ana kadar "Görev Planlanıyor"
    // etiketiyle idle filoda GÖRÜNÜR duruyordu (bkz. dosya başı yorumu);
    // gerçek konum akışı başladığına göre artık idle filodan çıkarılıp
    // mission'ın canlı konumuna devredilirler — hiçbir görünmezlik boşluğu olmadan.
    if (!meta.handedOff) {
      meta.handedOff = true;
      sim.acRef.current = sim.acRef.current.filter(ac => !meta.dispatchedIdSet.has(ac.id));
    }

    // Backend her UAV'a `sysid = i+1` atıyor (bkz. main.py'nin
    // /ws/telemetry/{mission_id} MAVLink kodlayıcısı) — SIRALAMA, eski JSON
    // satırlarındaki 1-tabanlı `i` alanıyla AYNI, yani meta.originalAircraft'ın
    // KENDİ indeksine karşılık geliyor.
    const sysidToAircraftId = new Map(meta.originalAircraft.map((ac, idx) => [idx + 1, ac.id]));
    const wireRows = mavlinkMessagesToWireRows(messages, sysidToAircraftId, meta.swarmId);

    mergeFrame(missionByIdRef.current, wireRows, missionLastSeenAtRef.current);

    // mergeFrame yeni girişler için name/tailNumber/origin'i id'den TÜRETİR —
    // ama bunlar reconciler-dışı, dispatch ÖNCESİ filodan devralınan GERÇEK
    // uçaklar; orijinal değerleriyle üzerine yazılır (ucuz, idempotent).
    meta.originalAircraft.forEach(orig => {
      const ac = missionByIdRef.current.get(orig.id);
      if (!ac) return;
      ac.name = orig.name;
      ac.tailNumber = orig.tailNumber;
      ac.origin = orig.origin;
      ac.moving = true;
      ac.rtb = false;
      ac.currentTask = "HEDEFE_GIT";
    });

    recombine();
  }, [sim, recombine]);

  // GEÇİCİ YEDEK — handleMavlinkMessages'ın JSON-zarflı eşdeğeri (bkz.
  // USE_TEMP_JSON_ADAPTER). Backend'in /ws/telemetry-json'u {rows, wind,
  // center_of_mass} zarfı gönderiyor (main.py#environment_payload); satırlar
  // zaten lat/lon'a çevrilmiş VE fuel/riskScore taşıyor (main.py#telemetry_rows,
  // 9 alan). Satırdaki 2. alan (formation adı, string) mergeFrame'e DEĞİL,
  // handleMavlinkMessages'la AYNI şekilde mission'ın kendi sayısal swarmId'si
  // (meta.swarmId) geçirilir, aksi halde getSwarmColor string bir id alırdı.
  const handleJsonFrame = useCallback((frame) => {
    const meta = missionMetaRef.current;
    if (!meta) return;

    if (!meta.handedOff) {
      meta.handedOff = true;
      sim.acRef.current = sim.acRef.current.filter(ac => !meta.dispatchedIdSet.has(ac.id));
    }

    const sysidToAircraftId = new Map(meta.originalAircraft.map((ac, idx) => [idx + 1, ac.id]));
    const wireRows = frame.rows
      .map(([sysid, , lat, lon, alt, heading, speed, fuel, riskScore]) => {
        const aircraftId = sysidToAircraftId.get(sysid);
        if (aircraftId == null) return null;
        // The JSON endpoint exposes altitude_msl in meters. The aircraft
        // model uses feet as its canonical telemetry unit, matching MAVLink
        // ingestion and the cockpit readouts.
        return [aircraftId, meta.swarmId, lat, lon, metersToFeet(alt), heading, speed, fuel, riskScore];
      })
      .filter(Boolean);

    mergeFrame(missionByIdRef.current, wireRows, missionLastSeenAtRef.current);

    meta.originalAircraft.forEach(orig => {
      const ac = missionByIdRef.current.get(orig.id);
      if (!ac) return;
      ac.name = orig.name;
      ac.tailNumber = orig.tailNumber;
      ac.origin = orig.origin;
      ac.moving = true;
      ac.rtb = false;
      ac.currentTask = "HEDEFE_GIT";
    });

    if (frame.wind) {
      weatherRef.current = {
        dir: degToCompass(frame.wind.direction_deg),
        degree: frame.wind.direction_deg,
        speed: Math.round(frame.wind.speed_mps * 3.6), // m/s → km/h, sim'in birimiyle tutarlı
      };
    }
    if (frame.center_of_mass) {
      centerOfMassRef.current = frame.center_of_mass;
    }

    recombine();
  }, [sim, recombine]);

  const dispatchToBackend = useCallback(async (points, selectedIds, formationMode, _missionTarget) => {
    if (missionMetaRef.current) {
      pushAlert("Cannot start a new mission before the active one finishes — this initial version supports one backend mission at a time.", "warning");
      return;
    }
    const selected = sim.acRef.current.filter(ac => selectedIds.has(ac.id));
    if (selected.length === 0) return;
    const commandGroups = new Set(selected.map(ac => ac.swarmId == null ? "unassigned" : `swarm:${ac.swarmId}`));
    if (commandGroups.size > 1) {
      pushAlert("Live backend accepts one swarm group per mission. Multi-swarm selection is preserved; dispatch each selected group separately.", "warning");
      return;
    }
    if (selected.length > MAX_BACKEND_N) {
      pushAlert(`Backend prototype supports at most ${MAX_BACKEND_N} UAVs — select a smaller group.`, "warning");
      return;
    }

    const leader = selected[0];
    const goal = points[points.length - 1];
    const backendFormation = toBackendFormationName(formationMode);

    // Seçili grup zaten TAMAMEN aynı swarmId'yi paylaşıyorsa (Sürü Oluştur ile
    // önceden kurulmuş) o korunur — dispatchRoute'daki (useSimulationEngine.js)
    // AYNI mantık.
    const sharedSwarmId = selected[0].swarmId;
    const allShareSwarm = selected.length > 1 && sharedSwarmId != null && selected.every(ac => ac.swarmId === sharedSwarmId);
    const missionSwarmId = allShareSwarm ? sharedSwarmId : MISSION_SWARM_ID_BASE + (++missionSwarmCounterRef.current);

    const dispatchedIdSet = new Set(selected.map(ac => ac.id));
    // Uçaklar idle filoDA KALIR (haritadan kaybolmazlar) — sadece "Görev
    // Planlanıyor" olarak işaretlenir. Gerçek idle→mission devri, İLK telemetri
    // satırı gelince handleMissionRows'ta yapılır (bkz. dosya başı yorumu).
    sim.acRef.current = sim.acRef.current.map(ac =>
      dispatchedIdSet.has(ac.id) ? { ...ac, currentTask: "GOREV_PLANLANIYOR" } : ac);

    const abortController = new AbortController();
    missionMetaRef.current = {
      missionId: null, originalAircraft: selected, dispatchedIdSet, swarmId: missionSwarmId,
      socket: null, abortController, handedOff: false,
    };
    setWsStatus(WS_STATUS.CONNECTING);
    recombine();

    try {
      const { missionId } = await planMission({
        // ÖNEMLİ: leader.altitude (bizim SIM'in 1500-5000m rastgele irtifası)
        // GÖNDERİLMEZ. Backend her mission için terrain'e göre dar bir güvenli
        // irtifa bandı hesaplıyor (zemin+güvenlik payı ile sabit bir tavan
        // arasında, bu proje için tipik ~1000-2400m) ve roadmap düğümlerini
        // SADECE bu bant içinde örnekliyor. Backend `payload.alt` ÇOK DÜŞÜKSE
        // otomatik YÜKSELTİYOR (min_allowed_*_z'ye clamp) ama YÜKSEKSE
        // İNDİRMİYOR — bizim rastgele irtifamız çoğunlukla bu tavanın
        // ÜSTÜNDE kalıp "hava şebekesi kopuk / irtifa payı yok" hatasına yol
        // açıyordu. MISSION_REQUEST_ALTITUDE (0) göndererek backend'in kendi
        // otomatik yükseltme mantığının HER ZAMAN devreye girmesi sağlanır.
        start: { lat: leader.currentCoords[0], lon: leader.currentCoords[1], alt: MISSION_REQUEST_ALTITUDE },
        goal: { lat: goal[0], lon: goal[1], alt: MISSION_REQUEST_ALTITUDE },
        formation: backendFormation,
        N: selected.length,
        restricted_areas: null,
      }, DEFAULT_API_BASE_URL);

      if (!missionMetaRef.current) return; // bu arada resetFleet ile iptal edildi
      missionMetaRef.current.missionId = missionId;

      await waitForMissionReady(missionId, DEFAULT_API_BASE_URL, { signal: abortController.signal });
      if (!missionMetaRef.current || missionMetaRef.current.missionId !== missionId) return;

      const socket = USE_TEMP_JSON_ADAPTER
        ? createMissionSocketJson(missionId, DEFAULT_WS_BASE_URL, { onFrame: handleJsonFrame })
        : createMissionSocket(missionId, DEFAULT_WS_BASE_URL, { onMessages: handleMavlinkMessages });
      if (!missionMetaRef.current || missionMetaRef.current.missionId !== missionId) { socket.close(); return; }
      missionMetaRef.current.socket = socket;
      setWsStatus(WS_STATUS.OPEN);
    } catch (err) {
      // Bu dispatch hâlâ "aktif" olarak işaretliyse (resetFleet ile iptal
      // edilmediyse) uçaklar zaten idle filodan hiç ÇIKMAMIŞTI (bkz. yukarısı)
      // — sadece "Görev Planlanıyor" etiketini geri al (BEKLEMEDE'ye dön).
      if (missionMetaRef.current?.originalAircraft === selected) {
        sim.acRef.current = sim.acRef.current.map(ac =>
          dispatchedIdSet.has(ac.id) ? { ...ac, currentTask: IDLE_TASK } : ac);
        missionMetaRef.current = null;
        missionByIdRef.current = new Map();
        missionLastSeenAtRef.current = new Map();
        setWsStatus(WS_STATUS.FAILED);
        recombine();
      }
      pushAlert(`Mission planning failed: ${err.message}`, "danger");
    }
  }, [sim, recombine, pushAlert, handleMavlinkMessages, handleJsonFrame]);

  const sendToTarget = useCallback((latlng, selectedIds, formationMode) => {
    dispatchToBackend([latlng], selectedIds, formationMode, latlng);
  }, [dispatchToBackend]);

  const sendRoute = useCallback((waypoints, selectedIds, formationMode) => {
    if (!waypoints || waypoints.length === 0) return;
    dispatchToBackend(waypoints, selectedIds, formationMode, waypoints[waypoints.length - 1]);
  }, [dispatchToBackend]);

  // selectedIds'i idle (mission'a bağlı olmayan) ve mission'a bağlı diye
  // ikiye ayırır — sadece idle olanlar `fn`'e verilir, geri kalanı için tek
  // bir uyarı basılır. RTB/Sürü Oluştur/Dağıt'ın ORTAK deseni. "GOREV_PLANLANIYOR"
  // etiketiyle idle filoda GÖRÜNEN ama zaten dispatchedIdSet'e bağlı uçaklar da
  // (henüz mission'a devredilmemiş olsalar bile) mission'a AİT sayılır — RTB
  // gibi bir eylemin, arkada devam eden backend planlamasıyla çelişen bir
  // konum/duruma sürüklemesini önler.
  // Dönüş DEĞERİ artık `fn`'in dönüşünü (varsa) yukarı taşır — sim.formSwarm'ın
  // yeni swarmId dönüşü SwarmCreateModal.jsx'e kadar ulaşabilsin diye (bkz.
  // useSimulationEngine.js). sendRTB/disbandSwarm gibi dönüş değerini
  // görmezden gelen çağıranlar için davranış AYNI kalır.
  const delegateToIdle = useCallback((selectedIds, fn, actionLabel) => {
    const pendingIdSet = missionMetaRef.current?.dispatchedIdSet ?? new Set();
    const idleIdSet = new Set(sim.acRef.current.filter(ac => !pendingIdSet.has(ac.id)).map(ac => ac.id));
    const applicable = new Set([...selectedIds].filter(id => idleIdSet.has(id)));
    if (applicable.size < selectedIds.size) {
      console.warn(`${actionLabel}: seçili unsurlardan bazıları aktif bir backend görevine bağlı — bu ilk sürümde desteklenmiyor, atlandı.`);
    }
    if (applicable.size > 0) return fn(applicable);
    return undefined;
  }, [sim]);

  const sendRTB = useCallback((selectedIds) => delegateToIdle(selectedIds, sim.sendRTB, "Üsse Dönüş"), [delegateToIdle, sim]);
  const disbandSwarm = useCallback((selectedIds) => delegateToIdle(selectedIds, sim.disbandSwarm, "Sürüyü Dağıt"), [delegateToIdle, sim]);
  const formSwarm = useCallback((selectedIds) => delegateToIdle(selectedIds, sim.formSwarm, "Sürü Oluştur"), [delegateToIdle, sim]);
  const sendLoiter = useCallback((config, selectedIds, formationMode) => (
    delegateToIdle(selectedIds, ids => sim.sendLoiter(config, ids, formationMode), "Loiter")
  ), [delegateToIdle, sim]);
  const stopLoiter = useCallback((selectedIds) => delegateToIdle(selectedIds, sim.stopLoiter, "Stop Loiter"), [delegateToIdle, sim]);

  const swapSwarmMembership = useCallback((idA, idB) => {
    const pendingIdSet = missionMetaRef.current?.dispatchedIdSet ?? new Set();
    const idleIdSet = new Set(sim.acRef.current.filter(ac => !pendingIdSet.has(ac.id)).map(ac => ac.id));
    if (!idleIdSet.has(idA) || !idleIdSet.has(idB)) {
      console.warn("Sürü Değiştir: seçili uçaklardan biri aktif bir backend görevine bağlı — bu ilk sürümde desteklenmiyor.");
      return;
    }
    sim.swapSwarmMembership(idA, idB);
  }, [sim]);

  const resetFleet = useCallback((count) => {
    if (missionMetaRef.current) {
      missionMetaRef.current.abortController.abort();
      missionMetaRef.current.socket?.close();
      missionMetaRef.current = null;
      missionByIdRef.current = new Map();
      missionLastSeenAtRef.current = new Map();
      setWsStatus(WS_STATUS.IDLE);
    }
    sim.resetFleet(count);
  }, [sim]);

  return useMemo(() => ({
    acRef: combinedAcRef, subscribe,
    blackboxRef: sim.blackboxRef, alertLogRef: sim.alertLogRef, missionsRef: sim.missionsRef,
    weatherRef, centerOfMassRef,
    sendToTarget, sendRoute, sendLoiter, stopLoiter, sendRTB, resetFleet, disbandSwarm, formSwarm, swapSwarmMembership,
    fleetVersion: sim.fleetVersion, wsStatus,
  }), [sim, subscribe, sendToTarget, sendRoute, sendLoiter, stopLoiter, sendRTB, resetFleet, disbandSwarm, formSwarm, swapSwarmMembership, wsStatus]);
}
