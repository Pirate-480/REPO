// hooks/useTelemetrySocket.js
// useSimulationEngine.js ile AYNI kamu yüzeyini sunan kardeş kanca — MapWindow,
// AircraftLayer, SidePanel, useThrottledSnapshot, useSelection, MapLasso bu iki
// motordan hangisi aktifse onu hiç değişmeden tüketir (bkz. useDrawingStore.js'in
// store/drawingStore.js'i React'a bağlama deseni; burada aynısı TelemetrySocket.js
// için yapılıyor).
//
// Wire protokolü sadece 7 alan taşıdığından (bkz. telemetryReconciler.js), komut
// kanalı (sendToTarget/sendRoute/sendRTB) ve görev takibi (missionsRef) bu sürümde
// desteklenmiyor — no-op/boş kalırlar. Gerçek backend'in komut kanalı netleştiğinde
// bu kanca genişletilecek.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createTelemetrySocket, WS_STATUS } from "../services/TelemetrySocket.js";
import { mergeFrame, applyDetection } from "../services/telemetryReconciler.js";

const ALERT_COOLDOWN_MS = 8000;
const ALERT_LOG_MAX = 50;
const BLACKBOX_RECORD_MAX = 5000;

const DEFAULT_API_URL = import.meta.env.VITE_BACKEND_API_URL || "http://127.0.0.1:8000";
const DEFAULT_WS_BASE_URL = import.meta.env.VITE_TELEMETRY_WS_BASE_URL || "ws://127.0.0.1:8000";
const DEFAULT_MISSION = {
  start: { lat: 39.08, lon: 32.58, alt: 1800 },
  goal: { lat: 39.42, lon: 32.90, alt: 1850 },
  formation: "V",
  N: 5,
  restricted_areas: null,
};

function makeBlackbox() {
  return { startTime: Date.now(), records: [], alerts: [], aircraftStats: {} };
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function backendFormation(mode) {
  if (mode === "DENSE") return "WALL";
  if (mode === "FREE") return "LINE";
  return ["V", "LINE", "WALL", "RIGHT_ECHELON", "TURAN"].includes(mode) ? mode : "V";
}

function restrictedFeaturesFromDrawings(drawingsRef) {
  const drawings = drawingsRef?.current || [];
  return drawings
    .filter(d => d.type === "zone" && Array.isArray(d.coordinates) && d.coordinates.length >= 3)
    .map((zone, idx) => {
      const ring = zone.coordinates.map(([lat, lng]) => [lng, lat]);
      const first = ring[0];
      const last = ring[ring.length - 1];
      const closed = first && last && first[0] === last[0] && first[1] === last[1]
        ? ring
        : [...ring, first];
      return {
        type: "Feature",
        properties: {
          id: zone.id || `zone-${idx + 1}`,
          name: zone.properties?.name || "",
        },
        geometry: { type: "Polygon", coordinates: [closed] },
      };
    });
}

function warnNoCommandChannel() {
  console.warn("Canlı (WS) modda komut gönderilemez — wire protokolü sadece UAV→istemci telemetri taşıyor.");
}

// initialCount: WS modunda kullanılmaz (filo boyutunu sunucu belirler), sadece
// useSimulationEngine ile çağrı imzası tutarlılığı için tutuluyor.
export function useTelemetrySocket(initialCount, active = false, drawingsRef = null) {
  const acRef = useRef([]);
  const byIdRef = useRef(new Map());
  const lastSeenAtRef = useRef(new Map());
  const listenersRef = useRef(new Set());
  const blackboxRef = useRef(makeBlackbox());
  const alertLogRef = useRef([]);
  const cooldownsRef = useRef({});
  const missionsRef = useRef([]); // WS modunda komut kanalı yok — hep boş
  const socketRef = useRef(null);
  const missionTokenRef = useRef(0);
  const [wsStatus, setWsStatus] = useState(WS_STATUS.IDLE);
  // AircraftLayer'ın billboard koleksiyonunu yeniden kurması için filo BÜYÜKLÜĞÜ
  // değiştiğinde artan sayaç — WS verisi asenkron geldiğinden (ilk mount'ta acRef
  // boş), sadece aircraftCount prop'una bakmak yetmez: bağlantı açılıp ilk frame
  // geldiğinde (0 → N) de bir yeniden kurulum tetiklenmeli.
  const [fleetVersion, setFleetVersion] = useState(0);
  const fleetSizeRef = useRef(0);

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

  const connectTelemetry = useCallback((missionId, token) => {
    if (token !== missionTokenRef.current) return;
    socketRef.current?.disconnect();
    const socket = createTelemetrySocket(`${DEFAULT_WS_BASE_URL}/ws/telemetry-json/${missionId}`, {
      onFrame: (rows) => {
        const mergedById = mergeFrame(byIdRef.current, rows, lastSeenAtRef.current);
        const detected = applyDetection(Array.from(mergedById.values()), safeAlert);

        const records = blackboxRef.current.records;
        detected.forEach(ac => {
          if (Math.random() < 0.01) {
            records.push({
              t: Date.now(), id: ac.id,
              lat: ac.currentCoords[0], lng: ac.currentCoords[1],
              spd: ac.speed, alt: ac.altitude,
              bat: ac.battery, sig: ac.signalStrength,
              rtbJustTriggered: false,
            });
            if (records.length > BLACKBOX_RECORD_MAX) records.splice(0, records.length - BLACKBOX_RECORD_MAX);
          }
        });

        byIdRef.current = new Map(detected.map(ac => [ac.id, ac]));
        acRef.current = detected;
        if (detected.length !== fleetSizeRef.current) {
          fleetSizeRef.current = detected.length;
          setFleetVersion(v => v + 1);
        }
        notify();
      },
      onStatusChange: setWsStatus,
    });
    socketRef.current = socket;
    socket.connect();
  }, [notify, safeAlert]);

  const startBackendMission = useCallback(async (payload) => {
    const token = missionTokenRef.current + 1;
    missionTokenRef.current = token;
    socketRef.current?.disconnect();
    setWsStatus(WS_STATUS.CONNECTING);
    try {
      const planRes = await fetch(`${DEFAULT_API_URL}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!planRes.ok) throw new Error(await planRes.text());
      const { mission_id } = await planRes.json();

      for (;;) {
        if (token !== missionTokenRef.current) return;
        await delay(1200);
        const statusRes = await fetch(`${DEFAULT_API_URL}/plan/status/${mission_id}`);
        const { status } = await statusRes.json();
        if (status === "READY") {
          connectTelemetry(mission_id, token);
          return;
        }
        if (typeof status === "string" && status.startsWith("FAILED")) {
          throw new Error(status);
        }
      }
    } catch (err) {
      if (token === missionTokenRef.current) {
        console.error("Backend gorevi baslatilamadi:", err);
        setWsStatus(WS_STATUS.CLOSED);
      }
    }
  }, [connectTelemetry]);

  useEffect(() => {
    if (!active) return;
    startBackendMission(DEFAULT_MISSION);
    return () => {
      missionTokenRef.current += 1;
      socketRef.current?.disconnect();
      socketRef.current = null;
    };
  }, [active, startBackendMission]);

  const sendToTarget = useCallback((latlng, selectedIds, formationMode) => {
    const selected = acRef.current.filter(ac => selectedIds?.has(ac.id));
    if (selected.length === 0) return;
    const avg = selected.reduce((acc, ac) => {
      acc.lat += ac.currentCoords[0];
      acc.lon += ac.currentCoords[1];
      acc.alt += ac.altitude || DEFAULT_MISSION.start.alt;
      return acc;
    }, { lat: 0, lon: 0, alt: 0 });
    const count = selected.length;
    const cruiseAlt = avg.alt / count;
    startBackendMission({
      start: { lat: avg.lat / count, lon: avg.lon / count, alt: cruiseAlt },
      goal: { lat: latlng[0], lon: latlng[1], alt: cruiseAlt },
      formation: backendFormation(formationMode),
      N: count,
      restricted_areas: restrictedFeaturesFromDrawings(drawingsRef),
    });
  }, [startBackendMission, drawingsRef]);

  const sendRoute = useCallback((waypoints, selectedIds, formationMode) => {
    if (!waypoints?.length) return;
    sendToTarget(waypoints[waypoints.length - 1], selectedIds, formationMode);
  }, [sendToTarget]);
  const sendRTB = useCallback(warnNoCommandChannel, []);
  // swarmId wire protokolünden geliyor (Swarm_ID alanı) — istemci tarafında
  // yeniden atanamaz, bu yüzden Sürüyü Dağıt WS modunda no-op.
  const disbandSwarm = useCallback(warnNoCommandChannel, []);

  // WS modunda "resetFleet" filo üretmez (filo sunucudan gelir) — sadece lokal
  // uzlaştırma durumunu temizler ve bağlantıyı tazeler.
  const resetFleet = useCallback(() => {
    byIdRef.current = new Map();
    lastSeenAtRef.current = new Map();
    acRef.current = [];
    blackboxRef.current = makeBlackbox();
    alertLogRef.current = [];
    cooldownsRef.current = {};
    fleetSizeRef.current = 0;
    setFleetVersion(v => v + 1);
    notify();
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current.connect();
    }
  }, [notify]);

  return useMemo(() => ({
    acRef, subscribe, blackboxRef, alertLogRef, missionsRef,
    sendToTarget, sendRoute, sendRTB, resetFleet, disbandSwarm, wsStatus, fleetVersion,
  }), [subscribe, sendToTarget, sendRoute, sendRTB, resetFleet, disbandSwarm, wsStatus, fleetVersion]);
}
