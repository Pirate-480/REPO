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

const DEFAULT_WS_URL = import.meta.env.VITE_TELEMETRY_WS_URL || "ws://localhost:8765";

function makeBlackbox() {
  return { startTime: Date.now(), records: [], alerts: [], aircraftStats: {} };
}

function warnNoCommandChannel() {
  console.warn("Canlı (WS) modda komut gönderilemez — wire protokolü sadece UAV→istemci telemetri taşıyor.");
}

// initialCount: WS modunda kullanılmaz (filo boyutunu sunucu belirler), sadece
// useSimulationEngine ile çağrı imzası tutarlılığı için tutuluyor.
export function useTelemetrySocket(initialCount, active = false) {
  const acRef = useRef([]);
  const byIdRef = useRef(new Map());
  const lastSeenAtRef = useRef(new Map());
  const listenersRef = useRef(new Set());
  const blackboxRef = useRef(makeBlackbox());
  const alertLogRef = useRef([]);
  const cooldownsRef = useRef({});
  const missionsRef = useRef([]); // WS modunda komut kanalı yok — hep boş
  const socketRef = useRef(null);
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

  useEffect(() => {
    if (!active) return;
    const socket = createTelemetrySocket(DEFAULT_WS_URL, {
      onFrame: (rows) => {
        // Sunucudan gelen bir frame'in işlenmesi sırasında beklenmeyen bir hata
        // (mergeFrame/applyDetection zaten satır bazlı doğrulama yapıyor, ama
        // güvenlik ağı olarak) tüm soket bağlantısını/hook'u çökertmemeli —
        // sadece bu frame atlanır, acRef bir önceki geçerli durumda kalır.
        try {
          const mergedById = mergeFrame(byIdRef.current, rows, lastSeenAtRef.current);
          const detected = applyDetection(Array.from(mergedById.values()), safeAlert);

          // Kara kutu örneklemesi — batarya/sinyal placeholder olduğu için sadece
          // konum/hız/irtifa örneklemesi anlamlı; simülasyon motoruyla aynı örnekleme
          // oranı (~%3.3/tick) kullanılmıyor, her frame'de hafif örnekleme yeterli.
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
        } catch (err) {
          console.error("Telemetri frame işleme hatası — bu frame atlandı:", err);
        }
      },
      onStatusChange: setWsStatus,
    });
    socketRef.current = socket;
    socket.connect();
    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [active, safeAlert, notify]);

  const sendToTarget = useCallback(warnNoCommandChannel, []);
  const sendRoute = useCallback(warnNoCommandChannel, []);
  const sendRTB = useCallback(warnNoCommandChannel, []);
  // swarmId wire protokolünden geliyor (Swarm_ID alanı) — istemci tarafında
  // yeniden atanamaz, bu yüzden Sürüyü Dağıt/Sürü Oluştur WS modunda no-op.
  const disbandSwarm = useCallback(warnNoCommandChannel, []);
  const formSwarm = useCallback(warnNoCommandChannel, []);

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
    sendToTarget, sendRoute, sendRTB, resetFleet, disbandSwarm, formSwarm, wsStatus, fleetVersion,
  }), [subscribe, sendToTarget, sendRoute, sendRTB, resetFleet, disbandSwarm, formSwarm, wsStatus, fleetVersion]);
}
