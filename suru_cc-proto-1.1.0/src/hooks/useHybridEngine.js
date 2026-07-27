// hooks/useHybridEngine.js
// Tek veri kaynağı: gerçek Python backend'i (kinematik + planning). Artık
// istemci tarafında hiçbir sahte fizik/pil/yakıt/rüzgar üretilmiyor — henüz
// bir backend mission'ına dispatch edilmemiş ("bekleyen/idle") uçaklar STATİK
// bir roster'dır: üslerinde sabit duran, hiç tick atmayan bir kayıt listesi
// (bkz. services/TelemetryData.js#generateInitialAircraftData'nın artık sabit
// "parkta" değerleri). Kullanıcı bir hedefe "gönder" dediği anda
// (sendToTarget/sendRoute → dispatchToBackend):
//   1. Seçili uçaklar `acRef.current`'TA KALIR (haritadan KAYBOLMAZ) — sadece
//      currentTask="GOREV_PLANLANIYOR" olarak işaretlenir. Gerçek
//      terrain/roadmap planlaması saniyeler sürebileceğinden, uçakları bu süre
//      boyunca haritadan tamamen silmek kullanıcının "uçakları izleyememesi"ne
//      yol açıyordu — artık park hâlinde ama GÖRÜNÜR kalıyorlar.
//   2. Gerçek backend'e POST /plan → GET /plan/status/{id} (READY'e kadar
//      poll) → ws://.../ws/telemetry/{id} akışı kurulur (bkz.
//      backendAdapter/backendMissionClient.js) — GERÇEK MAVLink v2 baytları taşır.
//   3. İLK telemetri mesajı GERÇEKTEN gelince (handleMavlinkMessages'ın ilk
//      çağrısı) uçaklar `acRef.current`'tan ÇIKARILIR ve mission'ın canlı
//      (backend'den gelen) konumuna devredilir — yani "elden ele geçiş" idle↔
//      mission arasında hiçbir görünmezlik boşluğu OLMADAN olur.
//   4. Gelen MAVLink GLOBAL_POSITION_INT mesajları (mavlinkDecoder.js#decodeMavlinkBatch
//      ile çözülür, mavlinkMessagesToWireRows ile [orijinalId, sayısalSwarmId,
//      lat, lon, alt, heading, speed] wire-row şekline çevrilir) MEVCUT, test
//      edilmiş telemetryReconciler.js#mergeFrame'e verilir — halka-tamponlu iz,
//      yer-değiştirmez nesne, stale-eviction sıfırdan yazılmaz. Yerel ATATÜRK/
//      ADANA geofence/çarpışma kontrolü BURADA kasıtlı olarak uygulanmıyor —
//      backend zaten kendi terrain güvenliğini sunucu tarafında yapıyor.
//   5. Planlama/bekleme başarısız olursa (uçaklar zaten idle rosterdan hiç
//      çıkmadığından "geri ekleme" gerekmez) sadece currentTask eski hâline
//      (BEKLEMEDE) döner.
//
// ÇOKLU MISSION: aynı anda birden fazla backend mission'ı desteklenir — her
// dispatch kendi lokal anahtarı (localKey) altında bağımsız bir meta kaydı
// (missionId, soket, abortController, handedOff, dispatchedIdSet) tutar
// (missionsRef: Map<localKey, meta>). Uçak DURUMU (missionByIdRef/
// missionLastSeenAtRef) ise TÜM mission'lar arasında TEK bir paylaşılan Map —
// bu güvenli, çünkü bir uçak aynı anda sadece bir mission'a atanabilir (idle
// rosterdan çıkarıldığı için çakışma imkansız) ve mergeFrame'in stale-eviction
// penceresi (STALE_TIMEOUT_MS) her mission kendi uçaklarını sık sık (~50Hz)
// güncellediği sürece diğer mission'ların kayıtlarını YANLIŞLIKLA silmez.
// wsStatus tek bir toplam durumdur (en "iyi" durum önceliklidir: herhangi bir
// mission OPEN ise OPEN, yoksa CONNECTING, yoksa FAILED, yoksa IDLE) — UI'da
// tek bir bağlantı noktası göstergesi var, mission başına ayrı gösterge yok.
//
// RTB/Sürü Oluştur/Dağıt/Değiştir SADECE hâlâ idle olan (HİÇBİR mission'a
// bağlı OLMAYAN) uçaklara uygulanır, diğerleri için no-op + console.warn
// (mevcut warnNoCommandChannel deseniyle aynı ruhta).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WS_STATUS } from "../backendAdapter/wsStatus.js";
import {
  planMission, reformMission, waitForMissionReady, createMissionSocket, fetchMissionRoute, fetchMissionFollowedRoute,
  fetchMissionAlarms, fetchMissionTelemetryExtra, DEFAULT_API_BASE_URL, DEFAULT_WS_BASE_URL,
} from "../backendAdapter/backendMissionClient.js";
import { toBackendFormationName } from "../backendAdapter/backendFormationMap.js";
import { mergeFrame } from "../backendAdapter/telemetryReconciler.js";
import { mavlinkMessagesToWireRows } from "../backendAdapter/mavlinkDecoder.js";
import {
  generateInitialAircraftData, makeAdditionalAircraft,
  IDLE_TASK, ATATURK_COORDS, ADANA_COORDS, riskLevelFromScore,
} from "../services/TelemetryData.js";

const ALERT_LOG_MAX = 50;
// Rosterin KENDİ "Sürü Oluştur" swarmId sayacıyla (1,2,3...) ÇAKIŞMAMASI için
// mission swarmId'leri ayrı, yüksek bir aralıktan basılır — aksi halde
// getSwarmColor aynı sayısal id'yi aynı renkle boyar, iki farklı grup
// birbirine karışabilirdi.
const MISSION_SWARM_ID_BASE = 100000;
const MAX_BACKEND_N = 50;
// planMission çağrısında start/goal.alt için gönderilen sabit — bkz.
// dispatchToBackend içindeki ayrıntılı gerekçe: backend'in kendi zemin+güvenlik
// payı clamp'inin HER ZAMAN devreye girmesi için kasıtlı olarak düşük.
const MISSION_REQUEST_ALTITUDE = 0;
// /alarms/{mission_id} sorgu sıklığı — backend'in ConnectionLostRule'unun
// (kinematik/alarms/config.py#CONNECTION_LOST_TIMEOUT_S, 3sn) fark
// edebileceği bir gecikmeyle orantılı, gereksiz istek trafiği üretmeyecek
// kadar seyrek.
const ALARM_POLL_INTERVAL_MS = 2000;
// Kara kutu "records" listesi HER telemetri karesini değil, bunların küçük
// bir yüzdesini örnekler — 250 İHA @ ~50Hz'de her karayi kaydetmek saniyede
// on binlerce nesne biriktirirdi. BLACKBOX_RECORD_MAX bu listenin (en eski
// kayıtlar atılarak) büyüyebileceği üst sınır.
const BLACKBOX_SAMPLE_RATE = 0.033;
const BLACKBOX_RECORD_MAX = 5000;

function makeBlackbox() {
  return { startTime: Date.now(), records: [], alerts: [], aircraftStats: {} };
}

// Backend'den GERÇEKTEN gelen wire-row'ları (bkz. mavlinkDecoder.js#
// mavlinkMessagesToWireRows — [id, swarmId, lat, lon, alt, heading, speed])
// kara kutuya işler: her uçağın "aircraftStats" toplamını (ortalama hız için
// speedSum/ticks) HER karede günceller (ucuz, sadece iki sayı toplamı), ama
// "records" (konum/hız/irtifa anlık görüntüsü) listesine SADECE düşük bir
// olasılıkla örnek ekler — eski SIM motorunun (artık kaldırılmış) kendi
// tick'lerinde yaptığı AYNI örnekleme deseni, ama artık gerçek backend
// telemetrisi üzerinden. rtb sayacı burada DEĞİL, sendRTB'nin gerçek
// dispatch anında artırılır (bkz. o fonksiyonun yorumu) — o, "kaç kez RTB
// KOMUTU verildi" sorusunun cevabıdır, telemetriden çıkarılamaz.
function recordBlackboxSamples(blackboxRef, missionByIdRef, wireRows) {
  const bb = blackboxRef.current;
  for (const row of wireRows) {
    const [id, , lat, lon, alt, , speed] = row;
    let stats = bb.aircraftStats[id];
    if (!stats) {
      stats = { name: missionByIdRef.current.get(id)?.name ?? `UNIT-${String(id).padStart(3, "0")}`, speedSum: 0, ticks: 0, rtbCount: 0 };
      bb.aircraftStats[id] = stats;
    }
    stats.speedSum += speed;
    stats.ticks += 1;

    if (Math.random() < BLACKBOX_SAMPLE_RATE) {
      bb.records.push({ t: Date.now(), id, lat, lng: lon, spd: Math.round(speed), alt: Math.round(alt) });
      if (bb.records.length > BLACKBOX_RECORD_MAX) {
        bb.records.splice(0, bb.records.length - BLACKBOX_RECORD_MAX);
      }
    }
  }
}

// drawingStore'daki bir "zone" çizimini ([[lat,lng],...], bkz. drawingStore.js
// dosya başı yorumu) main.py'nin beklediği GeoJSON Feature'a çevirir — GeoJSON
// [lng,lat] sırası kullanır (drawingStore'un [lat,lng] sırasının TERSİ) ve
// Polygon halkasının kapalı olmasını (ilk nokta == son nokta) ister.
function zoneToRestrictedFeature(zone) {
  const ring = zone.coordinates.map(([lat, lng]) => [lng, lat]);
  const [firstLat, firstLng] = zone.coordinates[0];
  const [lastLat, lastLng] = zone.coordinates[zone.coordinates.length - 1];
  if (firstLat !== lastLat || firstLng !== lastLng) ring.push([firstLng, firstLat]);
  return {
    type: "Feature",
    properties: { name: zone.properties?.name || "" },
    geometry: { type: "Polygon", coordinates: [ring] },
  };
}

// --- Rota × yasak bölge kesişim testi (bkz. checkZoneConflicts) ---
// Düz (lat/lon'u düzlem kabul eden) klasik hesaplama-geometrisi testleri —
// /debug/missions'ın kendi SVG önizlemesindeki AYNI kasıtlı sadeleştirme
// ("gerçek bir harita altlığı YOK... küçük alanlarda bozulma ihmal edilebilir").
// Coğrafi hassasiyet GEREKMİYOR: sadece "yeniden planlamayı TETİKLEMELİ miyim?"
// sorusuna bir evet/hayır üretiyor — asıl güvenli rotayı SkyPath (gerçek
// projeksiyonla) hesaplayacak.
function orientation([px, py], [qx, qy], [rx, ry]) {
  const val = (qy - py) * (rx - qx) - (qx - px) * (ry - qy);
  if (Math.abs(val) < 1e-12) return 0;
  return val > 0 ? 1 : 2;
}
function onSegment([px, py], [qx, qy], [rx, ry]) {
  return Math.min(px, rx) <= qx && qx <= Math.max(px, rx) && Math.min(py, ry) <= qy && qy <= Math.max(py, ry);
}
function segmentsIntersect(p1, p2, p3, p4) {
  const o1 = orientation(p1, p2, p3);
  const o2 = orientation(p1, p2, p4);
  const o3 = orientation(p3, p4, p1);
  const o4 = orientation(p3, p4, p2);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p3, p2)) return true;
  if (o2 === 0 && onSegment(p1, p4, p2)) return true;
  if (o3 === 0 && onSegment(p3, p1, p4)) return true;
  if (o4 === 0 && onSegment(p3, p2, p4)) return true;
  return false;
}
function pointInPolygon([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// routePoints: [[lat,lon(,alt)], ...] — meta.routeWaypoints ile AYNI şekil.
// zoneRing: [[lat,lon], ...] — drawingStore "zone" çiziminin coordinates'i.
// export EDİLİR — SADECE testler doğrudan çağırabilsin diye (checkZoneConflicts
// dışında hook'un kendi kullanımı için başka bir tüketici yok).
export function routeIntersectsZone(routePoints, zoneRing) {
  if (!routePoints?.length || !zoneRing || zoneRing.length < 3) return false;
  const [firstLat, firstLon] = zoneRing[0];
  const [lastLat, lastLon] = zoneRing[zoneRing.length - 1];
  const ring = firstLat === lastLat && firstLon === lastLon ? zoneRing : [...zoneRing, zoneRing[0]];
  for (const pt of routePoints) {
    if (pointInPolygon(pt, ring)) return true;
  }
  for (let i = 0; i < routePoints.length - 1; i++) {
    for (let j = 0; j < ring.length - 1; j++) {
      if (segmentsIntersect(routePoints[i], routePoints[i + 1], ring[j], ring[j + 1])) return true;
    }
  }
  return false;
}

// WS_STATUS öncelik sırası — recomputeWsStatus'un "en iyi durumu göster"
// kuralı bu sırayı kullanır (OPEN en yüksek öncelik).
const STATUS_PRIORITY = [WS_STATUS.OPEN, WS_STATUS.CONNECTING, WS_STATUS.FAILED];

export function useHybridEngine(initialCount, drawingsRef) {
  // ── Statik roster (bekleyen/park hâlindeki filo) ────────────────────────
  // Tick YOK, fizik YOK — sadece dizi üzerinde doğrudan alan güncellemesi.
  const acRef = useRef(generateInitialAircraftData(initialCount));
  const blackboxRef = useRef(makeBlackbox());
  const alertLogRef = useRef([]);
  // Sağ paneldeki "Missions" listesinin gösterdiği ilerleme yüzdesi/ETA —
  // TAMAMEN backend'de hesaplanır (bkz. kinematik/main.py#SwarmEngine.
  // get_derived_metrics), buraya periyodik ankette (bkz. aşağısı)
  // doldurulur. [{ id, target, aircraftCount, progress, etaSeconds, status }, ...]
  const derivedMissionsRef = useRef([]);
  const swarmIdCounterRef = useRef(0); // "Sürü Oluştur" ile atanan sıradaki sürü numarası
  const [fleetVersion, setFleetVersion] = useState(0);

  const combinedAcRef = useRef(acRef.current);
  const listenersRef = useRef(new Set());
  const missionByIdRef = useRef(new Map());
  const missionLastSeenAtRef = useRef(new Map());
  const missionsRef = useRef(new Map()); // localKey -> meta
  // KISMİ YENİDEN YÖNLENDİRME: bir uçağın konumunu şu an HANGİ mission'ın
  // telemetrisinin güncellediğini (aircraftId -> localKey) tutar. Normalde
  // bir uçak tüm mission ömrü boyunca kendi mission'ına aittir, ama
  // dispatchToBackend artık HALİHAZIRDA uçan (başka bir mission'a bağlı)
  // uçakları da seçip yeni bir hedefe/rotaya yönlendirebiliyor — bu durumda
  // eski mission'ın backend'i o uçak(lar) için telemetri YAYINLAMAYA DEVAM
  // EDER (backend'in bir mission'dan tekil uçak "çıkarma" API'si yok) ama
  // sahiplik burada YENİ mission'a devredilince handleMavlinkMessages eski
  // mission'ın bu id'ler için gelen satırlarını SESSİZCE ELER — iki
  // mission'ın aynı uçak id'si üzerinde çakışmasını (konumun iki ayrı
  // simülasyon arasında "titreşmesini") önler. Devir, YENİ mission'ın İLK
  // gerçek telemetri karesinde olur (bkz. handleMavlinkMessages) — o ana
  // kadar uçak GÖRSEL OLARAK eski mission'ın rotasında akmaya devam eder,
  // idle→mission geçişindeki "görünmezlik boşluğu yok" ilkesiyle birebir
  // aynı ruhta.
  const missionOwnerRef = useRef(new Map());
  const missionKeyCounterRef = useRef(0);
  const missionSwarmCounterRef = useRef(0);
  const [wsStatus, setWsStatus] = useState(WS_STATUS.IDLE);
  // GLOBAL_POSITION_INT rüzgar/ağırlık-merkezi taşımıyor ve statik roster hiç
  // rüzgar üretmiyor — weatherRef kalıcı olarak null (UnitDetailsPanel.jsx
  // zaten null-güvenli, "No wind data" gösterir).
  const weatherRef = useRef(null);
  const centerOfMassRef = useRef(null);
  // Backend'in mission planlarken hesapladığı TAM rota (start→goal) — canlı
  // uçuş izinden (ac.trail) FARKLI, bir kez /plan/path-bytes'tan alınıp sabit
  // çizilir (bkz. dispatchToBackend, MissionRouteLayer.jsx). [{ key, swarmId,
  // waypoints:[[lat,lon,alt],...] }, ...] — recombine() içinde missionsRef'ten yeniden kurulur.
  const missionRoutesRef = useRef([]);
  // Backend'in ÜRETTİĞİ (bkz. kinematik/alarms/ paketi) aktif alarmların düz
  // listesi — frontend burada HİÇBİR eşik/kural hesaplamaz, sadece
  // /alarms/{mission_id}'i periyodik olarak çekip aircraftId'yi (backend'in
  // mission-içi 1-tabanlı sırası) gerçek frontend uçak id'sine çevirir (bkz.
  // pollMissionAlarms). [{ id, code, message, severity, timestamp, active,
  // aircraftId }, ...]
  const alarmsRef = useRef([]);
  // DEBUG: backend'den gelen HAM veriyi (çözülmüş MAVLink mesajları + wire-row'a
  // çevrilmiş hâli + planlanan rota waypoint'leri) yakalar — "frontend backend
  // verisini doğru işliyor mu" sorusunu dosyaya bakarak doğrulamak için.
  // Kalıcı bir UI özelliği DEĞİL; tarayıcı konsolundan
  // `window.__downloadMissionDebugLog()` ile indirilir (bkz. downloadMissionDebugLog).
  const missionDebugLogRef = useRef([]);
  const MISSION_DEBUG_LOG_MAX = 20000;

  const notify = useCallback((event) => {
    listenersRef.current.forEach(fn => fn(event));
  }, []);

  const subscribe = useCallback((fn) => {
    listenersRef.current.add(fn);
    return () => listenersRef.current.delete(fn);
  }, []);

  // alertLogRef (SidePanel'in "ALARM" sekmesindeki CANLI liste) VE
  // blackboxRef.current.alerts (Kara Kutu raporunun "İkaz Özeti" bölümü) —
  // sadece alertLogRef'e yazmak mesajı canlı listede gösterirdi ama Kara Kutu
  // raporunda hiç görünmezdi.
  const pushAlert = useCallback((msg, type) => {
    const entry = { msg, type, time: new Date().toLocaleTimeString("en-GB", { hour12: false }) };
    blackboxRef.current.alerts.push(entry);
    alertLogRef.current = [...alertLogRef.current, entry].slice(-ALERT_LOG_MAX);
  }, []);

  // DEBUG: missionDebugLogRef'i JSON olarak indirir — bkz. dosya başı yorumu.
  // window'a bağlanır (aşağıdaki useEffect) ki tarayıcı konsolundan
  // `window.__downloadMissionDebugLog()` ile tetiklenebilsin — kalıcı bir UI
  // butonu GEREKMEZ, bu sadece "backend verisi doğru işleniyor mu" sorusunu
  // dosyaya bakarak yanıtlamak için geçici bir araç.
  const downloadMissionDebugLog = useCallback(() => {
    const entries = missionDebugLogRef.current;
    const payload = { exportedAt: new Date().toISOString(), entryCount: entries.length, entries };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `mission-debug-log-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  useEffect(() => {
    window.__downloadMissionDebugLog = downloadMissionDebugLog;
    return () => { delete window.__downloadMissionDebugLog; };
  }, [downloadMissionDebugLog]);

  // Tüm aktif mission'ların durumlarından TEK bir toplam wsStatus türetir —
  // bkz. dosya başı "ÇOKLU MISSION" notu.
  const recomputeWsStatus = useCallback(() => {
    const statuses = new Set(Array.from(missionsRef.current.values(), m => m.status));
    const best = STATUS_PRIORITY.find(s => statuses.has(s));
    setWsStatus(best ?? WS_STATUS.IDLE);
  }, []);

  // Tüm mission'ların dispatchedIdSet birleşimi — hem "bu uçak zaten bir
  // mission'a bağlı, yeniden dispatch edilemez" kontrolü hem de RTB/Sürü
  // Oluştur/Dağıt/Değiştir'in idle/mission-bağlı ayrımı için ortak yardımcı.
  const allPendingIds = useCallback(() => {
    const set = new Set();
    for (const meta of missionsRef.current.values()) {
      for (const id of meta.dispatchedIdSet) set.add(id);
    }
    return set;
  }, []);

  const recombine = useCallback(() => {
    const missionAircraft = missionsRef.current.size > 0 ? Array.from(missionByIdRef.current.values()) : [];
    combinedAcRef.current = [...acRef.current, ...missionAircraft];
    missionRoutesRef.current = Array.from(missionsRef.current.values())
      .filter(m => m.routeWaypoints)
      .map(m => ({
        key: m.localKey,
        swarmId: m.swarmId,
        waypoints: m.routeWaypoints,
        version: m.routeVersion ?? 0,
      }));
    notify();
  }, [notify]);

  // The visual follower trace is optional and can arrive after the mission is
  // READY. Poll already-running missions as well, so a late packet is never
  // missed after the initial dispatch attempt.
  useEffect(() => {
    let cancelled = false;
    const refreshFollowedRoutes = async () => {
      for (const meta of missionsRef.current.values()) {
        if (!meta.missionId || !meta.routeWaypoints || meta.followedRouteLoaded
            || meta.followedRouteFetchInProgress || (meta.followedRoutePollAttempts || 0) >= 90) continue;
        meta.followedRouteFetchInProgress = true;
        try {
          const waypoints = await fetchMissionFollowedRoute(meta.missionId, DEFAULT_API_BASE_URL);
          if (!cancelled && missionsRef.current.has(meta.localKey)) {
            meta.routeWaypoints = waypoints;
            meta.followedRouteLoaded = true;
            meta.routeVersion = (meta.routeVersion ?? 0) + 1;
            missionDebugLogRef.current.push({ t: Date.now(), missionId: meta.missionId, localKey: meta.localKey, type: "followed-route", waypoints });
            recombine();
          }
        } catch {
          meta.followedRoutePollAttempts = (meta.followedRoutePollAttempts || 0) + 1;
        } finally {
          meta.followedRouteFetchInProgress = false;
        }
      }
    };
    void refreshFollowedRoutes();
    const timer = window.setInterval(() => { void refreshFollowedRoutes(); }, 2_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [recombine]);

  // Unmount'ta bekleyen TÜM mission'ları yarıda bırakma.
  useEffect(() => () => {
    for (const meta of missionsRef.current.values()) {
      meta.abortController.abort();
      meta.socket?.close();
    }
  }, []);

  // Alarm üretimi VE risk skoru/battery-fuel ETA'sı/mission ilerleme-ETA'sı
  // TAMAMEN backend'de hesaplanır (bkz. kinematik/alarms/ paketi ve
  // kinematik/main.py#SwarmEngine.get_derived_metrics) — burada SADECE
  // periyodik olarak /alarms/{mission_id} VE /plan/telemetry-extra/{mission_id}
  // çekilir, hiçbir eşik/kural/oran hesabı istemci tarafında YAPILMAZ. Handoff
  // olmuş (missionId atanmış) her mission için ayrı ayrı sorgulanır; backend'in
  // mission-içi 1-tabanlı aircraftId'si meta.originalAircraft üzerinden GERÇEK
  // frontend uçak id'sine çevrilir (handleMavlinkMessages'ın
  // sysidToAircraftId'iyle AYNI eşleme deseni).
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      const metasWithMission = Array.from(missionsRef.current.values())
        .filter(m => m.missionId != null);
      if (metasWithMission.length === 0) {
        let changed = false;
        if (alarmsRef.current.length > 0) { alarmsRef.current = []; changed = true; }
        if (derivedMissionsRef.current.length > 0) { derivedMissionsRef.current = []; changed = true; }
        if (changed) notify();
        return;
      }

      const alarmResults = await Promise.all(metasWithMission.map(async (meta) => {
        try {
          const alarms = await fetchMissionAlarms(meta.missionId, DEFAULT_API_BASE_URL);
          return alarms.map(a => ({
            ...a,
            aircraftId: meta.originalAircraft[a.aircraftId - 1]?.id ?? a.aircraftId,
          }));
        } catch {
          return []; // mission bu arada bitmiş/silinmiş olabilir — sessizce atla
        }
      }));

      const missionSummaries = await Promise.all(metasWithMission.map(async (meta) => {
        try {
          const extra = await fetchMissionTelemetryExtra(meta.missionId, DEFAULT_API_BASE_URL);
          // Her uçağın risk skoru/battery-fuel ETA'sını GERÇEK backend'den
          // gelen değerlerle YERİNDE günceller — mergeFrame'in "henüz gelmedi"
          // placeholder'ı (bkz. telemetryReconciler.js) burada üzerine yazılır.
          for (const a of extra.aircraft ?? []) {
            const realId = meta.originalAircraft[a.aircraftId - 1]?.id;
            const ac = realId != null ? missionByIdRef.current.get(realId) : null;
            if (!ac) continue;
            ac.riskScore = a.riskScore;
            ac.riskLevel = riskLevelFromScore(a.riskScore);
            ac.batteryMinutesRemaining = a.batteryMinutesRemaining;
            ac.fuelRangeKm = a.fuelRangeKm;
          }
          return {
            id: meta.localKey,
            target: meta.goal,
            aircraftIds: [...meta.dispatchedIdSet],
            aircraftCount: meta.dispatchedIdSet.size,
            progress: extra.mission?.progress ?? 0,
            etaSeconds: extra.mission?.etaSeconds ?? null,
            status: extra.mission?.status ?? "ACTIVE",
          };
        } catch {
          return null; // mission bu arada bitmiş/silinmiş olabilir — sessizce atla
        }
      }));

      if (cancelled) return;
      alarmsRef.current = alarmResults.flat();
      derivedMissionsRef.current = missionSummaries.filter(Boolean);
      notify();
    };

    poll();
    const t = setInterval(poll, ALARM_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(t); };
  }, [notify]);

  // localKey: bu mission'ın missionsRef'teki anahtarı — her soketin kendi
  // onMessages closure'ı bunu zaten bildiği için mesajın HANGİ mission'a ait
  // olduğunu aramaya gerek yok (bkz. dispatchToBackend'in createMissionSocket çağrısı).
  const handleMavlinkMessages = useCallback((localKey, messages) => {
    const meta = missionsRef.current.get(localKey);
    if (!meta) return; // resetFleet'le bu arada iptal edildi

    // İLK gerçek telemetri mesajı — uçaklar bu ana kadar "Görev Planlanıyor"
    // etiketiyle idle rosterda GÖRÜNÜR duruyordu (bkz. dosya başı yorumu);
    // gerçek konum akışı başladığına göre artık idle rosterdan çıkarılıp
    // mission'ın canlı konumuna devredilirler — hiçbir görünmezlik boşluğu olmadan.
    if (!meta.handedOff) {
      meta.handedOff = true;
      acRef.current = acRef.current.filter(ac => !meta.dispatchedIdSet.has(ac.id));
      // Sahiplik burada (bu mission'ın İLK gerçek karesinde) devralınır —
      // hem taze idle dispatch'lerde (ilk kez sahiplenilir) hem de bir
      // önceki mission'dan koparılıp buraya yönlendirilmiş uçaklarda (bkz.
      // missionOwnerRef'in dosya başı yorumu, dispatchToBackend#liveRedirectSources).
      meta.dispatchedIdSet.forEach(id => missionOwnerRef.current.set(id, localKey));
    }

    // Backend her UAV'a `sysid = i+1` atıyor (bkz. main.py'nin
    // /ws/telemetry/{mission_id} MAVLink kodlayıcısı) — SIRALAMA, eski JSON
    // satırlarındaki 1-tabanlı `i` alanıyla AYNI, yani meta.originalAircraft'ın
    // KENDİ indeksine karşılık geliyor.
    const sysidToAircraftId = new Map(meta.originalAircraft.map((ac, idx) => [idx + 1, ac.id]));
    // Sahipliği başka bir mission'a devretmiş (redirect edilmiş) id'lerin bu
    // ESKİ mission'dan gelen satırları ELENİR — bkz. missionOwnerRef'in
    // dosya başı yorumu.
    const wireRows = mavlinkMessagesToWireRows(messages, sysidToAircraftId, meta.swarmId)
      .filter(row => missionOwnerRef.current.get(row[0]) === localKey);

    // DEBUG capture — bkz. missionDebugLogRef'in dosya başı yorumu. Her frame
    // için: backend'den GERÇEKTEN gelen çözülmüş MAVLink alanları (ham) +
    // bunlardan türetilen wire-row (işlenmiş) yan yana — ikisi arasındaki
    // dönüşümün doğru olup olmadığı doğrudan karşılaştırılabilsin diye.
    missionDebugLogRef.current.push({
      t: Date.now(), missionId: meta.missionId, localKey,
      raw: messages.map(m => ({
        sysid: m.sysid, lat: m.message.lat, lon: m.message.lon, alt: m.message.alt,
        relativeAlt: m.message.relativeAlt, hdg: m.message.hdg,
        vx: m.message.vx, vy: m.message.vy, vz: m.message.vz,
        timeBootMs: m.message.timeBootMs,
      })),
      wireRows,
    });
    if (missionDebugLogRef.current.length > MISSION_DEBUG_LOG_MAX) {
      missionDebugLogRef.current.splice(0, missionDebugLogRef.current.length - MISSION_DEBUG_LOG_MAX);
    }

    mergeFrame(missionByIdRef.current, wireRows, missionLastSeenAtRef.current);

    // mergeFrame yeni girişler için name/tailNumber/origin'i id'den TÜRETİR —
    // ama bunlar reconciler-dışı, dispatch ÖNCESİ filodan devralınan GERÇEK
    // uçaklar; orijinal değerleriyle üzerine yazılır (ucuz, idempotent).
    meta.originalAircraft.forEach(orig => {
      // Sahipliği başka bir mission'a devretmiş (redirect edilmiş) bir id'yi
      // bu ESKİ mission bir daha "dokunmasın" — bkz. missionOwnerRef notu.
      if (missionOwnerRef.current.get(orig.id) !== localKey) return;
      const ac = missionByIdRef.current.get(orig.id);
      if (!ac) return;
      ac.name = orig.name;
      ac.tailNumber = orig.tailNumber;
      ac.origin = orig.origin;
      ac.moving = true;
      ac.rtb = false;
      ac.currentTask = "HEDEFE_GIT";
    });

    // Kara kutu — bkz. dosya başı recordBlackboxSamples yorumu. originalAircraft
    // döngüsünden SONRA çağrılır ki aircraftStats'a yazılan isim (varsa) zaten
    // güncel/gerçek ismi yansıtsın.
    recordBlackboxSamples(blackboxRef, missionByIdRef, wireRows);

    recombine();
  }, [recombine]);

  // orbitSpec: { center:[lat,lon], radiusMeters } | null — verilirse `goal`
  // (points'in son noktası) çemberin KENAR noktası sayılır; backend oraya
  // vardıktan sonra yeni bir komut verilene kadar sonsuza dek bu merkez
  // etrafında döner (bkz. main.py'nin orbit_center/orbit_radius_m desteği).
  const dispatchToBackend = useCallback(async (
    points, selectedIds, formationMode, _missionTarget, orbitSpec = null, routeOptions = {},
  ) => {
    // "pendingIds" burada SADECE henüz handoff OLMAMIŞ (hâlâ idle rosterda
    // "Görev Planlanıyor" etiketiyle görünen, ama zaten bir POST /plan'a
    // bağlanmış) uçakları idleSelected'tan dışlamak için kullanılır — bunlar
    // ne gerçekten idle'dır (yeniden dispatch edilmemeli) ne de henüz canlı
    // mission verisine sahiptir (missionByIdRef'te YOK), bu yüzden aşağıdaki
    // liveSelected döngüsü de onları bulamaz — doğru sonuç: hiçbir yere
    // eklenmezler, "zaten bir mission'a bağlı" olarak sessizce atlanırlar.
    const pendingIds = allPendingIds();
    const idleSelected = acRef.current.filter(ac => selectedIds.has(ac.id) && !pendingIds.has(ac.id));
    const idleIds = new Set(idleSelected.map(ac => ac.id));

    // Seçimdeki, HALİHAZIRDA bir mission'a bağlı (idle roster'da OLMAYAN)
    // uçaklar da artık dispatch edilebilir — bunlar eski mission'larından
    // SADECE bu alt grup olarak koparılıp yeni hedefe yönlendirilir; eski
    // mission'ın kalan uçakları etkilenmez (bkz. missionOwnerRef'in dosya
    // başı yorumu). liveRedirectSources: aircraftId -> o anki (eski) meta —
    // hem dispatchedIdSet'ten çıkarmak hem de (başarısızlık durumunda) geri
    // eklemek için saklanır.
    const liveRedirectSources = new Map();
    const liveSelected = [];
    for (const id of selectedIds) {
      if (idleIds.has(id)) continue;
      const ownerKey = missionOwnerRef.current.get(id);
      const ownerMeta = ownerKey != null ? missionsRef.current.get(ownerKey) : null;
      const liveAc = missionByIdRef.current.get(id);
      if (!ownerMeta || !liveAc) continue; // idle de değil, bilinen bir mission'a da ait değil — atla
      liveSelected.push(liveAc);
      liveRedirectSources.set(id, ownerMeta);
    }

    const selected = [...idleSelected, ...liveSelected];
    if (selected.length === 0) {
      if (selectedIds.size > 0) pushAlert("Selected aircraft already belong to an active mission.", "warning");
      return;
    }
    if (selected.length > MAX_BACKEND_N) {
      pushAlert(`Backend prototype supports at most ${MAX_BACKEND_N} UAVs — select a smaller group.`, "warning");
      return;
    }

    const leader = selected[0];
    const leaderIsLiveRedirect = liveRedirectSources.has(leader.id);
    const redirectAltitude = leaderIsLiveRedirect && Number.isFinite(leader.altitude)
      ? leader.altitude
      : MISSION_REQUEST_ALTITUDE;
    const goal = points[points.length - 1];
    // Tek hedefe gönderimde (sendToTarget) points=[hedef] — ara nokta yok.
    // Çok noktalı çizilmiş rotada (sendRoute) points=[wp1,...,wpN, hedef] —
    // son nokta HARİÇ hepsi backend'e "ara nokta" (waypoints) olarak gider,
    // main.py#_plan_chained_path bunları sırayla ayrı bacaklar hâlinde
    // planlayıp tek rotada birleştirir (bkz. main.py'deki via-point desteği).
    const viaPoints = points.slice(0, -1);
    // Split grubunda da kullanicinin sectigi formasyon korunur. Backend'e
    // ayri iletilen center_formation_on_route bayragi, bu geometrinin ortak
    // merkezini cizilen rota uzerinde tutar.
    const backendFormation = toBackendFormationName(formationMode);
    // Kullanıcının haritada çizdiği yasak bölgeler (bkz. drawingStore.js) —
    // backend bunları terrain/roadmap planlamasında engel olarak kullanıyor
    // (main.py#_run_global_planner_in_process, restricted_geojson_path).
    const zones = (drawingsRef?.current ?? []).filter(d => d.type === "zone");
    const restrictedAreas = zones.length > 0 ? zones.map(zoneToRestrictedFeature) : null;

    // Seçili grup zaten TAMAMEN aynı swarmId'yi paylaşıyorsa (Sürü Oluştur ile
    // önceden kurulmuş) o korunur.
    const sharedSwarmId = selected[0].swarmId;
    const allShareSwarm = selected.length > 1 && sharedSwarmId != null && selected.every(ac => ac.swarmId === sharedSwarmId);
    const missionSwarmId = allShareSwarm ? sharedSwarmId : MISSION_SWARM_ID_BASE + (++missionSwarmCounterRef.current);

    const dispatchedIdSet = new Set(selected.map(ac => ac.id));

    // Redirect edilen uçakları eski mission'larından SADECE bu alt grup
    // olarak kopar — o mission'ın kalan uçakları kendi rotasına aynen devam
    // eder. Sahiplik (missionOwnerRef) burada DEĞİL, bu YENİ mission'ın ilk
    // gerçek telemetri karesinde devrolur (bkz. handleMavlinkMessages) — o
    // ana kadar uçak GÖRSEL OLARAK eski rotasında akmaya devam eder.
    liveRedirectSources.forEach((ownerMeta, id) => {
      ownerMeta.dispatchedIdSet.delete(id);
    });

    // Kaynak mission'da kalanlarin backend'deki gercek formasyon slotlarini
    // yenile. Meta.originalAircraft sirasi backend sysid (1-tabanli) sirasiyla
    // aynidir; bu nedenle eski WS telemetri eslemesi degismez. Promise'i
    // bilerek beklemiyoruz: yeni hedefin SkyPath planlamasini geciktirmez, ama
    // kaynak suru ilk uygun karede yumusakca toparlanmaya baslar.
    const reformRequests = new Map();
    liveRedirectSources.forEach((ownerMeta) => {
      if (!ownerMeta.missionId || ownerMeta.dispatchedIdSet.size === 0 || reformRequests.has(ownerMeta.localKey)) return;
      const aircraftIds = ownerMeta.originalAircraft
        .map((aircraft, index) => ownerMeta.dispatchedIdSet.has(aircraft.id) ? index + 1 : null)
        .filter(Number.isInteger);
      if (aircraftIds.length > 0) {
        reformRequests.set(ownerMeta.localKey, { ownerMeta, aircraftIds });
      }
    });
    reformRequests.forEach(({ ownerMeta, aircraftIds }) => {
      reformMission(ownerMeta.missionId, {
        aircraft_ids: aircraftIds,
        formation: ownerMeta.backendFormation ?? toBackendFormationName(ownerMeta.formationMode),
      }, DEFAULT_API_BASE_URL).catch(err => {
        pushAlert(`Remaining swarm could not reform: ${err.message}`, "warning");
      });
    });

    // Idle uçaklar haritada GÖRÜNÜR kalıp "Görev Planlanıyor" etiketlenir.
    // Gerçek idle→mission devri, İLK telemetri satırı gelince
    // handleMavlinkMessages'ta yapılır (bkz. dosya başı yorumu). Zaten canlı
    // (redirect edilen) uçaklar için burada yapılacak bir şey yok — eski
    // mission'ın telemetrisi devir anına kadar zaten akmaya devam ediyor.
    acRef.current = acRef.current.map(ac =>
      dispatchedIdSet.has(ac.id) ? { ...ac, currentTask: "GOREV_PLANLANIYOR" } : ac);

    const localKey = ++missionKeyCounterRef.current;
    const abortController = new AbortController();
    const meta = {
      localKey, missionId: null, originalAircraft: selected, dispatchedIdSet, swarmId: missionSwarmId,
      socket: null, abortController, handedOff: false, status: WS_STATUS.CONNECTING,
      // goal/formationMode — bu mission'ın canlı bir alt grubunu daha sonra
      // BAŞKA bir hedefe değil, AYNI hedefe (küçülmüş bir N ve yeniden
      // hesaplanmış formasyon offsetleriyle) devam ettirmek için saklanır
      // (bkz. disbandSwarm'ın "kalan sürüyü yeniden diz" mantığı).
      goal, formationMode, backendFormation,
    };
    missionsRef.current.set(localKey, meta);
    recomputeWsStatus();
    recombine();

    try {
      const { missionId } = await planMission({
        // ÖNEMLİ: Ilk dispatch'te leader.altitude (idle rosterin sabit 0 değeri) GÖNDERİLMEZ.
        // Backend her mission için terrain'e göre dar bir güvenli irtifa bandı
        // hesaplıyor (zemin+güvenlik payı ile sabit bir tavan arasında, bu
        // proje için tipik ~1000-2400m) ve roadmap düğümlerini SADECE bu bant
        // içinde örnekliyor. Backend `payload.alt` ÇOK DÜŞÜKSE otomatik
        // YÜKSELTİYOR (min_allowed_*_z'ye clamp) ama YÜKSEKSE İNDİRMİYOR —
        // MISSION_REQUEST_ALTITUDE (0) göndererek backend'in kendi otomatik
        // yükseltme mantığının HER ZAMAN devreye girmesi sağlanır. Ancak
        // canli redirect'te anlik MSL irtifasi tercih edilir; koridor boyunca
        // emniyetli degilse backend bu noktadan guvenli rota irtifasina fiziksel
        // tirmanis gecisi ekler.
        start: { lat: leader.currentCoords[0], lon: leader.currentCoords[1], alt: redirectAltitude },
        goal: { lat: goal[0], lon: goal[1], alt: redirectAltitude },
        waypoints: viaPoints.length > 0
          ? viaPoints.map(([lat, lon]) => ({ lat, lon, alt: redirectAltitude }))
          : null,
        checkpoint_mode: routeOptions.checkpointMode || "PASS_THROUGH",
        checkpoint_capture_radius_m: Number.isFinite(Number(routeOptions.checkpointCaptureRadiusM))
          ? Number(routeOptions.checkpointCaptureRadiusM)
          : 250,
        formation: backendFormation,
        N: selected.length,
        // Havadaki bir grubun yeniden hedeflenmesinde bunlar, GERCEK MAVLink
        // telemetrisinden gelir. Backend ilk SkyPath bacagini bu bas vektorune gore
        // baglar ve kinematik motoru ayni hizla baslatir. Ilk dispatch'te
        // alanlar null kalir; eski kalkis davranisi degismez.
        initial_heading_deg: leaderIsLiveRedirect && Number.isFinite(leader.heading) ? leader.heading : null,
        initial_speed_mps: leaderIsLiveRedirect && Number.isFinite(leader.speed) ? Math.max(0, leader.speed / 3.6) : null,
        hold_altitude_msl: leaderIsLiveRedirect ? redirectAltitude : null,
        center_formation_on_route: liveRedirectSources.size > 0,
        restricted_areas: restrictedAreas,
        orbit_center: orbitSpec ? { lat: orbitSpec.center[0], lon: orbitSpec.center[1], alt: redirectAltitude } : null,
        orbit_radius_m: orbitSpec ? orbitSpec.radiusMeters : null,
      }, DEFAULT_API_BASE_URL);

      if (!missionsRef.current.has(localKey)) return; // bu arada resetFleet'le iptal edildi
      meta.missionId = missionId;

      await waitForMissionReady(missionId, DEFAULT_API_BASE_URL, { signal: abortController.signal });
      if (!missionsRef.current.has(localKey)) return;

      const socket = createMissionSocket(missionId, DEFAULT_WS_BASE_URL, {
        onMessages: (messages) => handleMavlinkMessages(localKey, messages),
      });
      if (!missionsRef.current.has(localKey)) { socket.close(); return; }
      meta.socket = socket;
      meta.status = WS_STATUS.OPEN;

      // Redirect kaynağı mission'lardan TAMAMEN boşalanları (tüm uçakları bu
      // YENİ mission'a taşındı — bkz. yukarısındaki dispatchedIdSet.delete)
      // burada, YENİ mission'ın bağlantısı KESİN olarak kurulduktan SONRA
      // kapat. Daha erken (başarı garantisiz) kapatmak, aşağıdaki catch
      // bloğunun başarısızlıkta ownerMeta'ya aircraft id'lerini GERİ vermesi
      // gereken durumda onu zaten ölü bir mission'a yazardı. Bu temizlik
      // olmadan boşalan mission'ın eski rota çizgisi (meta.routeWaypoints,
      // bkz. recombine#missionRoutesRef) ve WS bağlantısı haritada/backend'de
      // SONSUZA DEK kalır (kullanıcı raporu: "eski rota silinmiyor, ekranda kalıyor").
      liveRedirectSources.forEach((ownerMeta) => {
        if (ownerMeta.dispatchedIdSet.size > 0 || !missionsRef.current.has(ownerMeta.localKey)) return;
        ownerMeta.abortController.abort();
        ownerMeta.socket?.close();
        missionsRef.current.delete(ownerMeta.localKey);
      });
      recomputeWsStatus();
      recombine();

      // Planlanan TAM rotayı (start→goal) bir kez çek — telemetri akışını
      // BEKLEMEZ (fire-and-forget), rota çizimi gecikse/başarısız olsa bile
      // canlı konum takibi etkilenmez. Mission bu arada iptal edildiyse
      // (resetFleet) sessizce atlanır.
      const applyRouteWaypoints = (waypoints, type) => {
        if (!missionsRef.current.has(localKey)) return;
        meta.routeWaypoints = waypoints;
        meta.followedRouteLoaded = type === "followed-route";
        meta.routeVersion = (meta.routeVersion ?? 0) + 1;
        missionDebugLogRef.current.push({ t: Date.now(), missionId, localKey, type, waypoints });
        recombine();
      };
      void (async () => {
        try {
          applyRouteWaypoints(await fetchMissionFollowedRoute(missionId, DEFAULT_API_BASE_URL), "followed-route");
          return;
        } catch {
          // The optional preview is built after READY so it can never delay pathfinding.
        }
        try {
          applyRouteWaypoints(await fetchMissionRoute(missionId, DEFAULT_API_BASE_URL), "route");
        } catch {
          return;
        }
        // Draw the planned line now, then replace it when the background preview arrives.
        for (let attempt = 0; attempt < 90; attempt += 1) {
          // Long country-scale paths can take longer than the first few seconds
          // to preview. Keep this polling lightweight and entirely off the
          // planning/telemetry paths.
          await new Promise(resolve => window.setTimeout(resolve, attempt < 5 ? 400 : 2_000));
          if (!missionsRef.current.has(localKey)) return;
          try {
            applyRouteWaypoints(await fetchMissionFollowedRoute(missionId, DEFAULT_API_BASE_URL), "followed-route");
            return;
          } catch {
            // The preview is still being calculated; retain the planned line.
          }
        }
      })();
    } catch (err) {
      // Bu dispatch hâlâ aktif olarak işaretliyse (resetFleet'le iptal
      // edilmediyse) uçaklar zaten idle rosterdan hiç ÇIKMAMIŞTI (bkz.
      // yukarısı) — sadece "Görev Planlanıyor" etiketini geri al
      // (BEKLEMEDE'ye dön). Meta KAYDI silinmez, sadece dispatchedIdSet
      // boşaltılır (uçaklar artık serbest — allPendingIds bunları bloklamamalı)
      // — status=FAILED olarak kalır ki recomputeWsStatus (başka aktif bir
      // mission yoksa) kullanıcıya "az önce bir hata oldu" sinyalini
      // kaybolmadan gösterebilsin (tek-mission sürümündeki davranışla aynı).
      if (missionsRef.current.get(localKey) === meta) {
        acRef.current = acRef.current.map(ac =>
          dispatchedIdSet.has(ac.id) ? { ...ac, currentTask: IDLE_TASK } : ac);
        // Redirect edilmiş ama BAŞARISIZ olan uçakları eski mission'larına
        // GERİ ver — aksi halde hiçbir mission onları claim etmemiş olur
        // (allPendingIds/ownership tutarsızlaşır). Sahiplik zaten hiç bu
        // mission'a devrolmamıştı (handoff hiç gerçekleşmedi), o yüzden
        // sadece dispatchedIdSet'i eski hâline döndürmek yeterli.
        liveRedirectSources.forEach((ownerMeta, id) => {
          if (missionsRef.current.get(ownerMeta.localKey) === ownerMeta) {
            ownerMeta.dispatchedIdSet.add(id);
          }
        });
        // Yeni mission planlanamazsa kaynakta tekrar tum eski uyeler kalir;
        // kaynak backend'ini de ayni formation boyutuna geri al.
        reformRequests.forEach(({ ownerMeta }) => {
          if (!ownerMeta.missionId || missionsRef.current.get(ownerMeta.localKey) !== ownerMeta) return;
          const aircraftIds = ownerMeta.originalAircraft
            .map((aircraft, index) => ownerMeta.dispatchedIdSet.has(aircraft.id) ? index + 1 : null)
            .filter(Number.isInteger);
          if (aircraftIds.length > 0) {
            reformMission(ownerMeta.missionId, {
              aircraft_ids: aircraftIds,
              formation: ownerMeta.backendFormation ?? toBackendFormationName(ownerMeta.formationMode),
            }, DEFAULT_API_BASE_URL).catch(() => {});
          }
        });
        meta.dispatchedIdSet = new Set();
        meta.status = WS_STATUS.FAILED;
        recomputeWsStatus();
        recombine();
      }
      pushAlert(`Mission planning failed: ${err.message}`, "danger");
    }
  }, [recombine, pushAlert, handleMavlinkMessages, allPendingIds, recomputeWsStatus, drawingsRef]);

  const sendToTarget = useCallback((latlng, selectedIds, formationMode) => {
    dispatchToBackend([latlng], selectedIds, formationMode, latlng);
  }, [dispatchToBackend]);

  const sendRoute = useCallback((waypoints, selectedIds, formationMode, routeOptions = {}) => {
    if (!waypoints || waypoints.length === 0) return;
    dispatchToBackend(waypoints, selectedIds, formationMode, waypoints[waypoints.length - 1], null, routeOptions);
  }, [dispatchToBackend]);

  // "Çember At" — center, radiusMeters, edgePoint, selectedIds, formationMode.
  // edgePoint normal bir "hedef" gibi (zaten çemberin kenarındaki nokta)
  // dispatch edilir, orbitSpec ile backend'e ayrıca merkez/yarıçap bildirilir.
  const sendOrbit = useCallback((center, radiusMeters, edgePoint, selectedIds, formationMode) => {
    dispatchToBackend([edgePoint], selectedIds, formationMode, edgePoint, { center, radiusMeters });
  }, [dispatchToBackend]);

  // ── Roster'ın kendi (fiziksiz) eylemleri ────────────────────────────────

  // Canlı uygulamada filo boyutunu DEĞİŞTİRİR — resetFleet'in AKSİNE hiçbir
  // şeyi (aktif mission'lar, kara kutu, seçim, uyarı geçmişi) silmez, sadece
  // idle roster'ı büyütür/küçültür:
  //  - BÜYÜTME: makeAdditionalAircraft ile mevcut en yüksek id'den devam eden
  //    yeni idle uçaklar eklenir (üslerde belirir).
  //  - KÜÇÜLTME: SADECE gerçekten idle (moving=false, currentTask=IDLE_TASK,
  //    hiçbir sürüye bağlı değil) uçaklar çıkarılır, en yüksek id'den başlanır
  //    (en son eklenenler önce gider) — hareket hâlindeki/sürüye bağlı/mission
  //    uçaklarına ASLA dokunulmaz. Yeterli idle uçak yoksa istenen sayıya
  //    tam inilemez, mevcut kadarı çıkarılıp bir uyarı basılır.
  const adjustFleetSizeRoster = useCallback((newCount) => {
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
        pushAlert(
          `Only ${removableIds.length}/${toRemove} aircraft could be removed — the rest are active/dispatched/in a swarm.`,
          "warning"
        );
      }
      const removeSet = new Set(removableIds);
      acRef.current = current.filter(ac => !removeSet.has(ac.id));
    }
    setFleetVersion(v => v + 1);
    recombine();
  }, [recombine, pushAlert]);

  // Kullanıcının açık "Sürü Oluştur" eylemi — seçili 2+ uçağa yeni bir
  // swarmId atar (renk/kimlik), hiçbir hareket/dispatch GEREKTİRMEZ.
  const formSwarmRoster = useCallback((selectedIds) => {
    if (!selectedIds || selectedIds.size < 2) return undefined;
    swarmIdCounterRef.current += 1;
    const newSwarmId = swarmIdCounterRef.current;
    acRef.current = acRef.current.map(ac => selectedIds.has(ac.id) ? { ...ac, swarmId: newSwarmId } : ac);
    recombine();
    return newSwarmId;
  }, [recombine]);

  // Seçili uçakları (hangi sürüde olurlarsa olsunlar) tekrar nötr yapar.
  // Statik rosterdaki park hâlindeki uçaklar hiçbir zaman formationLeaderId/
  // formationOffset TAŞIMAZ (bu SADECE uçuştaki SIM'in bir kavramıydı) — bu
  // yüzden "kalan üyeleri yeniden diz" mantığına gerek yok, sadece swarmId
  // temizlenir.
  const disbandSwarmRoster = useCallback((selectedIds) => {
    if (!selectedIds || selectedIds.size === 0) return;
    acRef.current = acRef.current.map(ac =>
      selectedIds.has(ac.id) ? { ...ac, swarmId: null, formationLeaderId: null, formationOffset: null } : ac);
    recombine();
  }, [recombine]);

  // Sürüler arası HA yer değiştirme — iki uçağın swarmId'sini takas eder
  // (SwarmSwapModal.jsx'in onay akışının sonucu).
  const swapSwarmMembershipRoster = useCallback((idA, idB) => {
    const a = acRef.current.find(ac => ac.id === idA);
    const b = acRef.current.find(ac => ac.id === idB);
    if (!a || !b) return;
    acRef.current = acRef.current.map(ac => {
      if (ac.id === idA) return { ...ac, swarmId: b.swarmId, formationLeaderId: null, formationOffset: null };
      if (ac.id === idB) return { ...ac, swarmId: a.swarmId, formationLeaderId: null, formationOffset: null };
      return ac;
    });
    recombine();
  }, [recombine]);

  // RTB verilen idle (parkta duran) bir uçak fiilen hiçbir yere hareket etmez
  // (zaten üssünde) — sadece "Üsse Dönüş" etiketiyle işaretlenir, kullanıcıya
  // komutun kabul edildiğini bildirir.
  const sendRTBRoster = useCallback((selectedIds) => {
    acRef.current = acRef.current.map(ac =>
      selectedIds.has(ac.id)
        ? { ...ac, rtb: true, currentTask: "PISTE_DON", formationLeaderId: null, formationOffset: null }
        : ac);
    recombine();
  }, [recombine]);

  // selectedIds'i idle (HİÇBİR mission'a bağlı olmayan) ve mission'a bağlı diye
  // ikiye ayırır — sadece idle olanlar `fn`'e verilir, geri kalanı için tek
  // bir uyarı basılır. RTB/Sürü Oluştur/Dağıt'ın ORTAK deseni. "GOREV_PLANLANIYOR"
  // etiketiyle idle rosterda GÖRÜNEN ama zaten bir mission'ın dispatchedIdSet'ine
  // bağlı uçaklar da (henüz mission'a devredilmemiş olsalar bile) mission'a
  // AİT sayılır — RTB gibi bir eylemin, arkada devam eden backend
  // planlamasıyla çelişen bir konum/duruma sürüklemesini önler.
  const delegateToIdle = useCallback((selectedIds, fn, actionLabel) => {
    const pendingIdSet = allPendingIds();
    const idleIdSet = new Set(acRef.current.filter(ac => !pendingIdSet.has(ac.id)).map(ac => ac.id));
    const applicable = new Set([...selectedIds].filter(id => idleIdSet.has(id)));
    if (applicable.size < selectedIds.size) {
      console.warn(`${actionLabel}: seçili unsurlardan bazıları aktif bir backend görevine bağlı — bu ilk sürümde desteklenmiyor, atlandı.`);
    }
    if (applicable.size > 0) return fn(applicable);
    return undefined;
  }, [allPendingIds]);

  // RTB artık SADECE idle uçaklarla sınırlı değil — halihazırda bir mission'a
  // bağlı (canlı) uçaklar da dispatchToBackend'in redirect mekanizmasıyla
  // (bkz. dosya başı "KISMİ YENİDEN YÖNLENDİRME" notu ve sendToTarget/
  // sendRoute/sendOrbit) üsse yönlendirilebilir. delegateToIdle KASITLI
  // OLARAK kullanılmıyor — o "atlanan" kısım için uyarı basıyor, ama burada
  // o kısım da AYRICA (backend redirect ile) işleniyor, uyarı artık yanlış
  // olurdu. Roster'ın kendi sendRTB'sinden FARKLI olarak (her uçak KENDİ üs
  // slotuna, bağımsız gider) canlı grup TEK bir ortak hedefe (liderin kalkış
  // üssü) gönderilir — backend mission modeli tek paylaşılan goal/formation
  // kabul ediyor.
  const sendRTB = useCallback((selectedIds) => {
    const pendingIds = allPendingIds();
    const idleIds = new Set([...selectedIds].filter(id => !pendingIds.has(id)));
    const liveIds = new Set([...selectedIds].filter(id => pendingIds.has(id) && missionByIdRef.current.has(id)));

    if (idleIds.size > 0) sendRTBRoster(idleIds);

    if (liveIds.size > 0) {
      const leaderAc = missionByIdRef.current.get([...liveIds][0]);
      const base = leaderAc?.origin === "ADANA" ? ADANA_COORDS : ATATURK_COORDS;
      // Kara kutunun "RTB:Nx" sayacı — GERÇEK bir olay (bu uçağa fiilen üsse
      // dönüş komutu verildi), telemetriden çıkarılamayacağı için burada,
      // dispatch anında sayılır (bkz. dosya başı recordBlackboxSamples yorumu).
      for (const id of liveIds) {
        const stats = blackboxRef.current.aircraftStats[id];
        if (stats) stats.rtbCount += 1;
      }
      dispatchToBackend([base], liveIds, "NONE", base);
    }
  }, [allPendingIds, dispatchToBackend, sendRTBRoster]);

  // Canlı (backend) mission'a bağlı bir alt grup/tekil uçak sürüden
  // ayrılınca artık burada da işlenir — sendRTB'deki AYNI redirect deseni.
  // AYRILAN uçaklara dokunulmaz (eski mission'da aynı rotada uçmaya devam
  // ederler); KALAN uçaklar mission'ın kayıtlı goal/formationMode'una
  // (bkz. dispatchToBackend#meta) göre YENİ bir mission'a redirect edilir —
  // bu da formasyon offsetlerinin küçülmüş N'e göre YENİDEN hesaplanmasını
  // sağlar (aksi halde eski mission N uçak için kurulmuş sabit formasyonda
  // takılı kalır, bkz. kullanıcı raporu: "sürü formasyonunu düzeltemedi").
  const disbandSwarm = useCallback((selectedIds) => {
    const pendingIds = allPendingIds();
    const idleIds = new Set([...selectedIds].filter(id => !pendingIds.has(id)));
    const liveIds = new Set([...selectedIds].filter(id => pendingIds.has(id) && missionByIdRef.current.has(id)));

    if (idleIds.size > 0) disbandSwarmRoster(idleIds);

    if (liveIds.size > 0) {
      const affectedOwners = new Map(); // ownerKey -> ownerMeta
      for (const id of liveIds) {
        const ownerKey = missionOwnerRef.current.get(id);
        const ownerMeta = ownerKey != null ? missionsRef.current.get(ownerKey) : null;
        if (ownerMeta) affectedOwners.set(ownerKey, ownerMeta);
      }
      affectedOwners.forEach(ownerMeta => {
        const remaining = [...ownerMeta.dispatchedIdSet].filter(id => !liveIds.has(id));
        if (remaining.length === 0 || !ownerMeta.goal) return;
        dispatchToBackend([ownerMeta.goal], new Set(remaining), ownerMeta.formationMode ?? "NONE", ownerMeta.goal);
      });
    }
  }, [allPendingIds, dispatchToBackend, disbandSwarmRoster]);

  // Kullanıcı raporu: planlanmış/uçan bir rotanın ÜZERİNE yeni bir yasak
  // bölge çizince hiçbir tepki verilmiyordu — mission'ın restricted_geometry'si
  // SADECE planlama anında set ediliyor (main.py#SwarmEngine.__init__), uçuş
  // sırasında asla güncellenmiyor. Burada backend'e DOKUNMADAN, zaten var olan
  // "canlı redirect" makinesini (bkz. disbandSwarm'ın AYNI deseni) kullanarak
  // çözüyoruz: yeni bölge, AÇIK (WS_STATUS.OPEN) bir mission'ın planlanmış
  // rotasıyla (meta.routeWaypoints) kesişiyorsa, o mission'ın TÜM kalan
  // uçakları kendi kayıtlı goal/formationMode'una yeniden dispatch edilir.
  // dispatchToBackend zone listesini TAZE okuduğu için (restrictedAreas,
  // drawingsRef'ten) yeni istek SkyPath'e bu bölgeyi GERÇEK bir engel olarak
  // verir — rota otomatik olarak etrafından yeniden planlanır.
  const checkZoneConflicts = useCallback((zoneRing) => {
    for (const meta of missionsRef.current.values()) {
      if (meta.status !== WS_STATUS.OPEN || !meta.goal || meta.dispatchedIdSet.size === 0) continue;
      if (!routeIntersectsZone(meta.routeWaypoints, zoneRing)) continue;
      pushAlert(
        `Yeni yasak bölge mevcut bir rotayla kesişiyor — ${meta.dispatchedIdSet.size} uçak yeniden yönlendiriliyor.`,
        "warning",
      );
      dispatchToBackend([meta.goal], new Set(meta.dispatchedIdSet), meta.formationMode ?? "NONE", meta.goal);
    }
  }, [dispatchToBackend, pushAlert]);

  const formSwarm = useCallback((selectedIds) => delegateToIdle(selectedIds, formSwarmRoster, "Sürü Oluştur"), [delegateToIdle, formSwarmRoster]);

  const swapSwarmMembership = useCallback((idA, idB) => {
    const pendingIdSet = allPendingIds();
    const idleIdSet = new Set(acRef.current.filter(ac => !pendingIdSet.has(ac.id)).map(ac => ac.id));
    if (!idleIdSet.has(idA) || !idleIdSet.has(idB)) {
      console.warn("Sürü Değiştir: seçili uçaklardan biri aktif bir backend görevine bağlı — bu ilk sürümde desteklenmiyor.");
      return;
    }
    swapSwarmMembershipRoster(idA, idB);
  }, [allPendingIds, swapSwarmMembershipRoster]);

  const resetFleet = useCallback((count) => {
    if (missionsRef.current.size > 0) {
      for (const meta of missionsRef.current.values()) {
        meta.abortController.abort();
        meta.socket?.close();
      }
      missionsRef.current = new Map();
      missionByIdRef.current = new Map();
      missionLastSeenAtRef.current = new Map();
      setWsStatus(WS_STATUS.IDLE);
    }
    acRef.current = generateInitialAircraftData(count);
    blackboxRef.current = makeBlackbox();
    alertLogRef.current = [];
    swarmIdCounterRef.current = 0;
    setFleetVersion(v => v + 1);
    recombine();
  }, [recombine]);

  const adjustFleetSize = useCallback((count) => {
    adjustFleetSizeRoster(count);
  }, [adjustFleetSizeRoster]);

  return useMemo(() => ({
    acRef: combinedAcRef, subscribe,
    blackboxRef, alertLogRef, missionsRef: derivedMissionsRef,
    weatherRef, centerOfMassRef, missionRoutesRef, alarmsRef,
    sendToTarget, sendRoute, sendOrbit, sendRTB, resetFleet, adjustFleetSize, disbandSwarm, formSwarm, swapSwarmMembership,
    checkZoneConflicts,
    fleetVersion, wsStatus, downloadMissionDebugLog,
  }), [subscribe, sendToTarget, sendRoute, sendOrbit, sendRTB, resetFleet, adjustFleetSize, disbandSwarm, formSwarm, swapSwarmMembership, checkZoneConflicts, fleetVersion, wsStatus, downloadMissionDebugLog]);
}
