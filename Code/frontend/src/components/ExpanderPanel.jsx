import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./icons/Icon.jsx";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import {
  fetchCommandTimeline,
  fetchGroundTaxiOptions,
  fetchSimTime,
  rescheduleCommand,
  submitCommand,
} from "@proxy/backendMissionClient.js";

// Terminal/in-flight statuses a Timeline block cannot be dragged out of —
// only a still-pending command can be rescheduled.
const DRAGGABLE_STATUSES = new Set(["ACCEPTED", "SCHEDULED", "WAITING_FOR_CONDITION"]);

// Shared pointer-drag-offset behavior for the two floating popups below —
// same mechanics as SidebarPopup.jsx's drag handling, kept local here since
// CommandMenu/CommandEditor don't share SidebarPopup's pin/maximize baggage.
function useDraggablePopup(initial, size = { width: 200, height: 120 }) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef(null);
  const onDragHandlePointerDown = useCallback(event => {
    dragRef.current = { startX: event.clientX, startY: event.clientY, origin: offset };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, [offset]);
  const onDragHandlePointerMove = useCallback(event => {
    const drag = dragRef.current;
    if (!drag) return;
    setOffset({ x: drag.origin.x + (event.clientX - drag.startX), y: drag.origin.y + (event.clientY - drag.startY) });
  }, []);
  const onDragHandlePointerUp = useCallback(() => { dragRef.current = null; }, []);
  const margin = 8;
  const maxLeft = Math.max(margin, (globalThis.innerWidth || 1200) - size.width - margin);
  const maxTop = Math.max(margin, (globalThis.innerHeight || 800) - size.height - margin);
  const left = Math.min(Math.max(initial.x + offset.x, margin), maxLeft);
  const top = Math.min(Math.max(initial.y + offset.y, margin), maxTop);
  return { left, top, dragHandleProps: { onPointerDown: onDragHandlePointerDown, onPointerMove: onDragHandlePointerMove, onPointerUp: onDragHandlePointerUp, onPointerCancel: onDragHandlePointerUp } };
}

// CommandEditor variant: it has no fixed initial x/y of its own (the backdrop
// centers it, or corner-docks it while a map pick is active — see
// .timeline-editor-backdrop--picking) — so instead of an initial position,
// this measures the element's OWN rendered box (via `ref`) the moment a drag
// starts and clamps the transform offset against that, which stays correct
// under either placement mode without duplicating the backdrop's CSS logic.
function useDraggableTransform(ref) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef(null);
  const onDragHandlePointerDown = useCallback(event => {
    if (!ref.current) return;
    dragRef.current = { startX: event.clientX, startY: event.clientY, origin: offset, rectAtStart: ref.current.getBoundingClientRect() };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, [offset, ref]);
  const onDragHandlePointerMove = useCallback(event => {
    const drag = dragRef.current;
    if (!drag) return;
    const margin = 8;
    const baseLeft = drag.rectAtStart.left - drag.origin.x;
    const baseTop = drag.rectAtStart.top - drag.origin.y;
    const minX = margin - baseLeft;
    const maxX = (globalThis.innerWidth || 1200) - drag.rectAtStart.width - margin - baseLeft;
    const minY = margin - baseTop;
    const maxY = (globalThis.innerHeight || 800) - drag.rectAtStart.height - margin - baseTop;
    const rawX = drag.origin.x + (event.clientX - drag.startX);
    const rawY = drag.origin.y + (event.clientY - drag.startY);
    setOffset({ x: Math.min(Math.max(rawX, minX), maxX), y: Math.min(Math.max(rawY, minY), maxY) });
  }, []);
  const onDragHandlePointerUp = useCallback(() => { dragRef.current = null; }, []);
  return { transform: `translate(${offset.x}px, ${offset.y}px)`, dragHandleProps: { onPointerDown: onDragHandlePointerDown, onPointerMove: onDragHandlePointerMove, onPointerUp: onDragHandlePointerUp, onPointerCancel: onDragHandlePointerUp } };
}

function bearingDegrees(fromLatLon, toLatLon) {
  const [lat1, lon1] = fromLatLon;
  const [lat2, lon2] = toLatLon;
  const phi1 = lat1 * Math.PI / 180, phi2 = lat2 * Math.PI / 180;
  const deltaLambda = (lon2 - lon1) * Math.PI / 180;
  const y = Math.sin(deltaLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(deltaLambda);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

const COMMANDS = [
  ["TAXI", "Taxi", "ground"],
  ["TAKEOFF", "Takeoff", "ground"],
  ["CLIMB", "Climb", "flight"],
  ["FOLLOW_ROUTE", "Follow route", "flight"],
  ["JOIN_SWARM", "Join swarm", "formation"],
  ["LEAVE_SWARM", "Leave swarm", "formation"],
  ["GO_TO_POINT", "Go to point", "mission"],
  ["GO_TO_TARGET", "Go to target", "mission"],
  ["GO_TO_MARKER", "Go to marker", "mission"],
  ["DIVE_NOW", "Dive now", "emergency"],
  ["RETURN_TO_RUNWAY", "Return to runway", "emergency"],
].map(([type, label, tone]) => ({ type, label, tone }));

const DEFAULT_PARAMETERS = {
  TAXI: { airport_id: "TR-MARMARA-01", start_node_id: null, waypoint_node_ids: [], destination_node_id: "HOLD-09", max_ground_speed_mps: 12, hold_short: true },
  TAKEOFF: { airport_id: "TR-MARMARA-01", runway_id: "RWY-09-27", target_altitude_msl: 1200, initial_heading_deg: 90, formation_takeoff_mode: "SEQUENTIAL", separation_seconds: 15 },
  CLIMB: { target_altitude_msl: 2000, target_speed_mps: 25, rate_limit_mps: 3, resume_route: true },
  FOLLOW_ROUTE: { route_id: "", waypoints: [], restricted_areas: [], formation: "V", replan_policy: "SAFE_REPLACE" },
  JOIN_SWARM: { target_mission_id: "", target_swarm_id: "", formation: "V", join_strategy: "REAR_SAFE_SLOT", rendezvous_timeout_s: 180 },
  LEAVE_SWARM: { exit_direction: "RIGHT", separation_distance_m: 100, next_action: "LOITER" },
  GO_TO_POINT: { point: { lat: null, lon: null, alt: 1200 }, arrival_radius_m: 80, hold_after_arrival: false, allow_auto_launch: false },
  GO_TO_TARGET: { target_id: "", target: null, approach_mode: "STANDOFF", standoff_distance_m: 300, heading_constraint_deg: null, hold_after_arrival: true },
  GO_TO_MARKER: { marker_id: "", marker: null, arrival_radius_m: 80, hold_after_arrival: true },
  DIVE_NOW: { target: { lat: null, lon: null, alt: 600 }, min_agl_m: 150, max_descent_rate_mps: 12, pullout_altitude_msl: 900, post_dive_action: "CLIMB" },
  RETURN_TO_RUNWAY: { airport_id: "", runway_id: "", arrival_altitude_msl: 900, go_around_policy: "AUTO", land_sequentially: true },
};

// Explicit timeZone (not just the "tr-TR" locale, which only affects number/
// separator conventions, not the zone) — otherwise this renders in whatever
// timezone the browser/OS happens to be set to, not actual Turkey time.
const TIMELINE_TIME_ZONE = "Europe/Istanbul";
const labelTime = seconds => new Date(seconds * 1000).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: TIMELINE_TIME_ZONE });
const stableId = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
const TIMELINE_MIN_HEIGHT = 220;
const TIMELINE_BOTTOM_OFFSET = 28;
const TIMELINE_HEIGHT_STORAGE_KEY = "uav-gcs.timeline-height";

// Zaman ekseni (spec §5) — video düzenleme uygulamalarındaki gibi ESNEK:
// zoom, saniye başına piksel yoğunluğunu (pixelsPerSecond) sürekli olarak
// değiştirir; bu hem komut bloklarının GENİŞLİĞİNİ/pozisyonunu hem de
// track'in TOPLAM (kaydırılabilir) piksel genişliğini büyütüp küçültür —
// yakınlaşınca track genişler (daha fazla yatay kaydırma gerekir, saniye
// seviyesinde çözünürlük), uzaklaşınca daralır (günlerce aralık tek
// ekranda). Temsil edilen gerçek zaman penceresi (TOTAL_SPAN_S) sabittir;
// değişen SADECE bu pencerenin kaç piksele yayıldığıdır. Saniyeler
// cinsinden — bu dosyadaki tüm zaman değerleri (simTime/scheduledFor/
// executeAt) zaten saniye.
const TOTAL_SPAN_S = 48 * 3600; // "now" etrafında her zaman temsil edilen sabit pencere (±24s)
const MIN_PIXELS_PER_SECOND = 0.006; // TOTAL_SPAN_S'i en az ~900px'e sığdırır (bkz. trackWidthPx)
const MAX_PIXELS_PER_SECOND = 6;     // saniye seviyesinde çözünürlük
const TICK_INTERVALS_S = [
  1, 5, 10, 30,
  60, 5 * 60, 10 * 60, 30 * 60,
  3600, 3 * 3600, 6 * 3600, 12 * 3600, 24 * 3600,
];
const TICK_TARGET_SPACING_PX = 90;
const ZOOM_PRESETS = [["MINUTE", 1.2], ["HOUR", 0.16], ["DAY", 0.025]];
const DEFAULT_PIXELS_PER_SECOND = 0.16; // "HOUR" preset
const TIMELINE_ZOOM_STORAGE_KEY = "uav-gcs.timeline-pixels-per-second";

function readTimelinePixelsPerSecond() {
  try {
    const saved = Number(globalThis.localStorage?.getItem(TIMELINE_ZOOM_STORAGE_KEY));
    return Number.isFinite(saved)
      ? Math.min(MAX_PIXELS_PER_SECOND, Math.max(MIN_PIXELS_PER_SECOND, saved))
      : DEFAULT_PIXELS_PER_SECOND;
  } catch {
    return DEFAULT_PIXELS_PER_SECOND;
  }
}

// En az ~90px ara ile "güzel" bir tick aralığı seçer (1sn...1gün) — zoom
// seviyesine göre etiket yoğunluğu otomatik kademelenir (spec: "Yakınlaştıkça
// çözünürlük saniye/dakika seviyesine iner, uzaklaştıkça saat/gün seviyesine
// çıkar"), sadece pixelsPerSecond'un fonksiyonu (toplam span'dan bağımsız).
function niceTickIntervalS(pixelsPerSecond) {
  const target = TICK_TARGET_SPACING_PX / pixelsPerSecond;
  return TICK_INTERVALS_S.find(interval => interval >= target) ?? TICK_INTERVALS_S.at(-1);
}

function timelineTicks(startTime, span, interval) {
  const first = Math.ceil(startTime / interval) * interval;
  const ticks = [];
  for (let t = first; t <= startTime + span; t += interval) ticks.push(t);
  return ticks;
}

function formatTickLabel(seconds, interval) {
  const date = new Date(seconds * 1000);
  const time = date.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: interval < 60 ? "2-digit" : undefined, timeZone: TIMELINE_TIME_ZONE });
  if (interval < 6 * 3600) return time;
  return `${date.toLocaleDateString("tr-TR", { day: "2-digit", month: "short", timeZone: TIMELINE_TIME_ZONE })} ${time}`;
}

function readTimelineHeight() {
  try {
    const saved = Number(globalThis.localStorage?.getItem(TIMELINE_HEIGHT_STORAGE_KEY));
    return Number.isFinite(saved) ? Math.max(TIMELINE_MIN_HEIGHT, saved) : 390;
  } catch {
    return 390;
  }
}

function makeEntities(acs, swarmRecords) {
  const aircraftByFleetId = new Map(acs.map(aircraft => [String(aircraft.fleetEntityId ?? aircraft.id), aircraft]));
  const assignedAircraftIds = new Set();
  const swarms = (swarmRecords ?? []).map(record => {
    const members = record.member_ids
      .map(memberId => aircraftByFleetId.get(String(memberId)))
      .filter(Boolean);
    members.forEach(member => assignedAircraftIds.add(member.id));
    return {
      id: String(record.swarm_id),
      label: record.name,
      kind: "swarm",
      members,
      record,
    };
  });
  const singles = acs
    .filter(aircraft => !assignedAircraftIds.has(aircraft.id))
    .map(aircraft => ({ id: String(aircraft.id), label: aircraft.name ?? `UAV-${aircraft.id}`, kind: "aircraft", aircraft }));
  return [...swarms, ...singles];
}
function replayCommands(events) {
  const records = new Map();
  for (const event of [...events].sort((a, b) => a.event_id - b.event_id)) {
    const payload = event.payload ?? {};
    let record = records.get(event.command_id);
    if (!record && event.type === "COMMAND_ACCEPTED") {
      record = {
        commandId: event.command_id,
        type: payload.command_type ?? "UNKNOWN",
        swarmId: payload.swarm_id ?? null,
        aircraftIds: event.aircraft_ids ?? [],
        scheduledFor: payload.scheduled_for ?? event.sim_time,
        status: payload.command_status ?? "ACCEPTED", stateVersion: payload.state_version,
        parameters: payload.parameters ?? {}, phase: null, failureReason: null,
        runwayId: null, stagingZoneId: null, waitReason: null,
      };
      records.set(event.command_id, record);
    }
    if (!record) continue;
    if (Number.isFinite(payload.scheduled_for)) record.scheduledFor = payload.scheduled_for;
    if (payload.command_status) record.status = payload.command_status;
    if (payload.parameters) record.parameters = payload.parameters;
    if (payload.flight_phase) record.phase = payload.flight_phase;
    if (payload.reason) record.failureReason = payload.reason;
    if (payload.runway_id) record.runwayId = payload.runway_id;
    if (payload.staging_zone_id) record.stagingZoneId = payload.staging_zone_id;
    if (payload.wait_reason) record.waitReason = payload.wait_reason;
    if (payload.outcomes) record.aircraftOutcomes = payload.outcomes;
    if (Number.isInteger(payload.state_version)) record.stateVersion = payload.state_version;
  }
  return [...records.values()];
}

export default function ExpanderPanel({ acs = [], swarms = [], routes = [], targets = [], markers = [], groundOperationStatus = { aircraft: [], runways: [] }, mapPick = { taxi: null, takeoff: null }, onReset, onClose }) {
  const [events, setEvents] = useState([]);
  const [simTime, setSimTime] = useState(null);
  const [taxiOptions, setTaxiOptions] = useState({ airports: [], aircraft: [] });
  const [menu, setMenu] = useState(null);
  const [editor, setEditor] = useState(null);
  const [previews, setPreviews] = useState({});
  const [notice, setNotice] = useState("BACKEND TIMELINE: connecting");
  const [pixelsPerSecond, setPixelsPerSecond] = useState(readTimelinePixelsPerSecond);
  const [openSwarms, setOpenSwarms] = useState(() => new Set());
  const [timelineHeight, setTimelineHeight] = useState(readTimelineHeight);
  const [isResizing, setIsResizing] = useState(false);
  const gridRef = useRef(null);
  const trackRef = useRef(null);
  const resizePointerId = useRef(null);
  const latestEventId = useRef(0);
  const entities = useMemo(() => makeEntities(acs, swarms), [acs, swarms]);
  const commands = useMemo(() => replayCommands(events), [events]);
  const latestGroundAudit = groundOperationStatus.history?.at(-1) ?? null;
  const span = TOTAL_SPAN_S;
  const startTime = (simTime ?? 0) - span / 2;
  const trackWidthPx = Math.max(900, span * pixelsPerSecond);
  const tickIntervalS = niceTickIntervalS(pixelsPerSecond);

  useEffect(() => {
    try { globalThis.localStorage?.setItem(TIMELINE_ZOOM_STORAGE_KEY, String(pixelsPerSecond)); } catch { /* Storage is optional. */ }
  }, [pixelsPerSecond]);

  // Video düzenleme uygulamalarındaki gibi sürekli/esnek zoom: cetvel
  // üzerinde tekerlek pixelsPerSecond'u değiştirir — track piksel genişliği
  // ve komut bloklarının boyutu/konumu buna göre büyür/küçülür, gerçek
  // zaman penceresi (TOTAL_SPAN_S) sabit kalır. Kaydırma (.timeline-grid'in
  // native yatay scrollbar'ı) ile yatayda geçmişe/geleceğe gidilir.
  const zoomBy = useCallback(factor => {
    setPixelsPerSecond(current => Math.min(MAX_PIXELS_PER_SECOND, Math.max(MIN_PIXELS_PER_SECOND, current * factor)));
  }, []);
  const zoomAtWheel = useCallback(event => {
    event.preventDefault();
    zoomBy(event.deltaY > 0 ? 1.2 : 1 / 1.2);
  }, [zoomBy]);

  // "Şu an" göstergesi (timeline-now-line) her zaman içeriğin TAM ORTASINDA
  // çizilir (startTime = simTime - span/2 olduğundan matematiksel olarak
  // sabit %50) — ama .timeline-grid'in scrollLeft'i varsayılan 0'da
  // başladığından, geniş bir track'te bu nokta panel ilk açıldığında
  // görünür alanın DIŞINDA kalabilir (spec talebi: "şu an neredeyiz
  // algılayamıyorum" tam olarak bu). Panel açılışında ve "NOW" butonuyla,
  // "şu an" çizgisini görünür alanın ortasına kaydırır.
  const jumpToNow = useCallback(() => {
    const grid = gridRef.current;
    const track = trackRef.current;
    if (!grid || !track) return;
    const gridRect = grid.getBoundingClientRect();
    const trackRect = track.getBoundingClientRect();
    const trackStartInContent = grid.scrollLeft + (trackRect.left - gridRect.left);
    const target = trackStartInContent + trackWidthPx / 2 - grid.clientWidth / 2;
    grid.scrollLeft = Math.max(0, target);
  }, [trackWidthPx]);

  // Panel açılışında VE her zoom adımında "şu an"a ortala — zoom sonrası
  // track genişliği değiştiğinde "now" çizgisi görünür alanın dışına
  // kaymasın diye (video editörlerindeki "zoom at playhead" davranışının
  // basitleştirilmiş hâli: burada her zaman odak "now"). Panel açıkken
  // kullanıcı elle kaydırırsa (zoom yapmadan) buna müdahale edilmez;
  // "NOW" butonu da istenildiğinde aynı ortalamayı tetikler.
  useEffect(() => {
    jumpToNow();
  }, [jumpToNow]);

  const maxTimelineHeight = () => Math.max(TIMELINE_MIN_HEIGHT, (globalThis.innerHeight || 900) - TIMELINE_BOTTOM_OFFSET - 30);
  const clampTimelineHeight = value => Math.round(Math.min(maxTimelineHeight(), Math.max(TIMELINE_MIN_HEIGHT, value)));
  const resizeFromPointer = clientY => setTimelineHeight(clampTimelineHeight((globalThis.innerHeight || 900) - clientY - TIMELINE_BOTTOM_OFFSET));
  const finishResize = event => {
    if (resizePointerId.current !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
    resizePointerId.current = null;
    setIsResizing(false);
  };
  const startResize = event => {
    event.preventDefault();
    resizePointerId.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setIsResizing(true);
    resizeFromPointer(event.clientY);
  };
  const resizeWithKeyboard = event => {
    const step = event.shiftKey ? 80 : 24;
    if (event.key === "ArrowUp") setTimelineHeight(value => clampTimelineHeight(value + step));
    else if (event.key === "ArrowDown") setTimelineHeight(value => clampTimelineHeight(value - step));
    else if (event.key === "Home") setTimelineHeight(TIMELINE_MIN_HEIGHT);
    else if (event.key === "End") setTimelineHeight(maxTimelineHeight());
    else return;
    event.preventDefault();
  };

  useEffect(() => {
    try { globalThis.localStorage?.setItem(TIMELINE_HEIGHT_STORAGE_KEY, String(timelineHeight)); } catch { /* Storage is optional. */ }
  }, [timelineHeight]);

  const refresh = async () => {
    const [clock, replay, taxi] = await Promise.all([
      fetchSimTime(), fetchCommandTimeline(latestEventId.current), fetchGroundTaxiOptions(),
    ]);
    // GET /sim/time only ever returns {scale, paused} — no "time" field
    // (see kinematik/state.py's sim_clock — a live "current time" field was
    // deliberately never ported, see that file's DECIDED-merge comment).
    // /commands/timeline's own `sim_time` (already fetched above for the
    // replay) is the real clock value — reuse it instead of a field that
    // never existed, so the now-line actually has something to draw from.
    if (Number.isFinite(replay.sim_time)) setSimTime(replay.sim_time);
    setTaxiOptions(taxi);
    if (replay.events?.length) {
      latestEventId.current = Math.max(latestEventId.current, ...replay.events.map(event => event.event_id));
      setEvents(previous => {
        const known = new Set(previous.map(event => event.event_id));
        return [...previous, ...replay.events.filter(event => !known.has(event.event_id))].slice(-10000);
      });
    }
    setNotice(`BACKEND TIMELINE · SIM ${clock.paused ? "PAUSED" : `${clock.scale}×`}`);
  };

  useEffect(() => {
    refresh().catch(error => setNotice(`BACKEND UNAVAILABLE · ${error.message}`));
    const timer = window.setInterval(() => refresh().catch(error => setNotice(`BACKEND UNAVAILABLE · ${error.message}`)), 1500);
    return () => window.clearInterval(timer);
  }, []);

  const dispatch = async (definition, target, executeAt, parameters) => {
    const envelope = {
      client_command_id: `timeline-${stableId()}`,
      type: definition.type,
      execute_at: executeAt,
      parameters,
      ...(target.kind === "swarm" ? { swarm_id: target.id } : { aircraft_ids: [target.id] }),
    };
    try {
      await submitCommand(envelope);
      setNotice("BACKEND ACCEPTED · replay updated");
      setEditor(null);
      setMenu(null);
      await refresh();
      return { ok: true };
    } catch (error) {
      // Command never shows as scheduled/successful until the backend
      // actually returns ACCEPTED above — on failure the editor popup stays
      // open (caller doesn't clear it) and shows this error inline, in
      // addition to the header notice.
      setNotice(`BACKEND REJECTED · ${error.message}`);
      return { ok: false, error: error.message };
    }
  };

  const requestReschedule = async (command, executeAt) => {
    const previous = previews[command.commandId];
    setPreviews(items => ({ ...items, [command.commandId]: executeAt }));
    try {
      const current = commands.find(item => item.commandId === command.commandId);
      await rescheduleCommand(command.commandId, { execute_at: executeAt, expected_state_version: current?.stateVersion });
      setPreviews(items => { const next = { ...items }; delete next[command.commandId]; return next; });
      setNotice("BACKEND RESCHEDULED · replay updated");
      await refresh();
    } catch (error) {
      setPreviews(items => {
        const next = { ...items };
        if (previous === undefined) delete next[command.commandId]; else next[command.commandId] = previous;
        return next;
      });
      setNotice(`RESCHEDULE ROLLED BACK · ${error.message}`);
      await refresh().catch(() => {});
    }
  };

  const onLaneMenu = (event, target) => {
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const left = gridRef.current?.scrollLeft ?? 0;
    const executeAt = startTime + (left + event.clientX - bounds.left) / pixelsPerSecond;
    setMenu({ x: event.clientX, y: event.clientY, target, executeAt });
  };

  // Görünür pencere dışındaki komut bloklarını hiç render etmeden ele:
  // sanal kaydırma (spec §5) — düşük zoom'da (span büyürken) çok sayıda
  // komut birikmiş olabilir, hepsini DOM'a basmak yerine sadece
  // [startTime, startTime+span] aralığına düşenler çizilir. `left:%`
  // pozisyonlaması yine de tam pencereye göre olduğundan davranış değişmez.
  const commandForEntity = entity => commands.filter(command => {
    if (command.scheduledFor < startTime || command.scheduledFor > startTime + span) return false;
    return entity.kind === "swarm"
      ? command.swarmId === entity.id
      : command.aircraftIds.includes(entity.id) && !command.swarmId;
  });
  const ticks = timelineTicks(startTime, span, tickIntervalS);
  const nowLeftPercent = simTime != null ? (simTime - startTime) / span * 100 : null;
  return <section className={`expander-panel expander-panel--timeline${isResizing ? " is-resizing" : ""}`} style={{ "--timeline-height": `${timelineHeight}px` }}>
    <div
      className="timeline-resize-handle"
      role="separator"
      aria-label="Resize command timeline vertically"
      aria-orientation="horizontal"
      aria-valuemin={TIMELINE_MIN_HEIGHT}
      aria-valuemax={maxTimelineHeight()}
      aria-valuenow={timelineHeight}
      tabIndex={0}
      onPointerDown={startResize}
      onPointerMove={event => { if (resizePointerId.current === event.pointerId) resizeFromPointer(event.clientY); }}
      onPointerUp={finishResize}
      onPointerCancel={finishResize}
      onKeyDown={resizeWithKeyboard}
      title="Drag to resize. Arrow keys resize; Shift + Arrow changes faster."
    />
    <header className="timeline-header">
      <div className="timeline-header__title"><Icon name="expander" size={14}/> COMMAND TIMELINE</div>
      <div className="timeline-usage-hint">RIGHT-CLICK: ADD · DRAG: RESCHEDULE · SCROLL RULER: ZOOM · SIM TIME</div>
      <div role="status" className="timeline-usage-hint">{notice}</div>
      <div className="timeline-usage-hint"><Icon name="orbit" size={11}/> TAKEOFF DEFAULT · No destination selected — will loiter after takeoff.</div>
      {latestGroundAudit && <div className="timeline-usage-hint"><Icon name="list" size={11}/> GROUND AUDIT · {latestGroundAudit.type} · {(latestGroundAudit.aircraft_ids ?? []).join(", ") || latestGroundAudit.staging_zone_id || "system"}</div>}
      <div className="timeline-header__actions">
        {ZOOM_PRESETS.map(([label, presetPixelsPerSecond]) => (
          <button
            key={label}
            className={pixelsPerSecond === presetPixelsPerSecond ? "is-active" : ""}
            onClick={() => setPixelsPerSecond(presetPixelsPerSecond)}
            title={`Jump to ${label.toLowerCase()}-level zoom`}
          >
            {label}
          </button>
        ))}
        <button onClick={() => zoomBy(1.5)} title="Zoom out (or scroll down on the ruler)">−</button>
        <button onClick={() => zoomBy(1 / 1.5)} title="Zoom in (or scroll up on the ruler)">+</button>
        <button onClick={jumpToNow} title="Center the view on the current sim time">NOW</button>
        <button onClick={() => refresh().catch(error => setNotice(error.message))}>REFRESH</button>{onReset && <button className="is-emergency" onClick={onReset} title="Remove all volatile simulation data; airport infrastructure remains">RESET SIMULATION</button>}
        <button onClick={onClose} title="Close timeline"><Icon name="close" size={13}/></button>
      </div>
    </header>
    <div className="timeline-grid" ref={gridRef}>
      <aside className="timeline-entities">
        <div className="timeline-entities__head">COMMAND TARGET</div>
        {entities.map(entity => <div key={entity.kind + entity.id}>
          {entity.kind === "swarm"
            ? <button className="timeline-group" type="button" aria-expanded={openSwarms.has(entity.id)} title={`Swarm: ${entity.label} (${entity.members.length} aircraft)`} onClick={() => setOpenSwarms(current => { const next = new Set(current); if (next.has(entity.id)) next.delete(entity.id); else next.add(entity.id); return next; })}>
                <span className="timeline-group__chevron" aria-hidden="true">{openSwarms.has(entity.id) ? "⌄" : "›"}</span><i className="timeline-group__dot"/><span className="timeline-target-kind">SWARM</span><span className="timeline-target-label">{entity.label}</span><em>{entity.members.length} UAV</em>
              </button>
            : <div className="timeline-entity timeline-entity--single" title={`Individual aircraft: ${entity.label}`}><span className="timeline-target-kind">UAV</span><span className="timeline-target-label">{entity.label}</span></div>}
          {entity.kind === "swarm" && openSwarms.has(entity.id) && entity.members.map(member => <div className="timeline-entity timeline-entity--member" key={member.id} title={`Member of ${entity.label}: ${member.name ?? `UAV-${member.id}`}`}><span className="timeline-entity__branch" aria-hidden="true">↳</span><span className="timeline-target-kind">UAV</span><span className="timeline-target-label">{member.name ?? `UAV-${member.id}`}</span></div>)}
        </div>)}
      </aside>
      <main className="timeline-track" ref={trackRef} style={{ minWidth: trackWidthPx }}>
        <div className="timeline-scale" onWheel={zoomAtWheel} title="Scroll to zoom the time axis">
          {ticks.map(tick => (
            <span key={tick} className="timeline-scale__tick" style={{ left: `${(tick - startTime) / span * 100}%` }}>
              {formatTickLabel(tick, tickIntervalS)}
            </span>
          ))}
        </div>
        {nowLeftPercent != null && (
          <span className="timeline-past-shade" style={{ width: `${Math.min(100, Math.max(0, nowLeftPercent))}%` }}/>
        )}
        {nowLeftPercent != null && nowLeftPercent >= 0 && nowLeftPercent <= 100 && (
          <span className="timeline-now-line" style={{ left: `${nowLeftPercent}%` }} title="Now (sim time)"/>
        )}
        {entities.map(entity => <div key={entity.kind + entity.id}>
          <TimelineLane target={entity} commands={commandForEntity(entity)} startTime={startTime} span={span} pixelsPerSecond={pixelsPerSecond} previews={previews} onContextMenu={onLaneMenu} onReschedule={requestReschedule}/>
          {entity.kind === "swarm" && openSwarms.has(entity.id) && entity.members.map(member => <TimelineLane key={member.id} target={{ id: String(member.id), kind: "aircraft", label: member.name ?? `UAV-${member.id}` }} commands={commands.filter(command => !command.swarmId && command.aircraftIds.includes(String(member.id)))} startTime={startTime} span={span} pixelsPerSecond={pixelsPerSecond} previews={previews} onContextMenu={onLaneMenu} onReschedule={requestReschedule}/>)}
        </div>)}
      </main>
    </div>
    {menu && createPortal(<CommandMenu menu={menu} onChoose={definition => { setEditor({ ...menu, definition }); setMenu(null); }} onClose={() => setMenu(null)}/>, document.body)}
    {editor && <CommandEditor editor={editor} taxiOptions={taxiOptions} groundOperationStatus={groundOperationStatus} routes={routes} targets={targets} markers={markers} swarms={swarms} mapPick={mapPick} onCancel={() => setEditor(null)} onConfirm={parameters => dispatch(editor.definition, editor.target, editor.executeAt, parameters)}/>}

  </section>;
}

function TimelineLane({ target, commands, startTime, span, pixelsPerSecond, previews, onContextMenu, onReschedule }) {
  const drop = event => {
    event.preventDefault();
    const raw = event.dataTransfer.getData("text/timeline-command");
    const command = commands.find(item => item.commandId === raw);
    if (!command) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const scrollLeft = event.currentTarget.closest(".timeline-grid")?.scrollLeft ?? 0;
    onReschedule(command, startTime + (scrollLeft + event.clientX - bounds.left) / pixelsPerSecond);
  };
  return <div className={`timeline-lane ${target.kind === "swarm" ? "timeline-lane--swarm" : ""}`} onContextMenu={event => onContextMenu(event, target)} onDragOver={event => event.preventDefault()} onDrop={drop}>
    {commands.map(command => {
      const scheduledFor = previews[command.commandId] ?? command.scheduledFor;
      const left = (scheduledFor - startTime) / span * 100;
      const definition = COMMANDS.find(item => item.type === command.type);
      const context = command.runwayId ?? command.parameters?.runway_id ?? command.parameters?.destination_node_id ?? command.stagingZoneId ?? command.parameters?.airport_id ?? "";
      const failed = Object.entries(command.aircraftOutcomes ?? {}).filter(([, outcome]) => !String(outcome).startsWith("APPLIED"));
      const outcomeText = failed.map(([id, outcome]) => `${id}: ${outcome}`).join("; ");
      const title = [
        definition?.label ?? command.type, command.status, command.phase, context,
        command.stagingZoneId, command.waitReason, command.failureReason, outcomeText, labelTime(scheduledFor),
      ].filter(Boolean).join(" | ");
      const draggableNow = DRAGGABLE_STATUSES.has(command.status);
      return <div key={command.commandId} draggable={draggableNow} onDragStart={draggableNow ? event => event.dataTransfer.setData("text/timeline-command", command.commandId) : undefined} className={`timeline-command timeline-command--${definition?.tone ?? "flight"} timeline-command--${command.status.toLowerCase()}${draggableNow ? "" : " timeline-command--not-draggable"}`} style={{ left: `${left}%`, width: "146px" }} title={`${title}${draggableNow ? "" : " | locked: cannot be rescheduled in this state"}`}><Icon name={failed.length ? "warning" : "route"} size={10}/><span>{definition?.label ?? command.type}</span><small>{failed.length ? `${failed.length} UAV blocked` : [command.phase ?? command.status, command.waitReason].filter(Boolean).join(" | ")}</small></div>;
    })}
  </div>;
}

function CommandMenu({ menu, onChoose, onClose }) {
  useEscapeToClose(onClose);
  const { left, top, dragHandleProps } = useDraggablePopup({ x: menu.x, y: menu.y }, { width: 190, height: 360 });
  return <div className="timeline-command-menu" style={{ left, top }}>
    <small {...dragHandleProps} style={{ cursor: "grab", display: "flex", alignItems: "center", gap: 4 }} title="Drag to move"><Icon name="move" size={9}/>{menu.target.label} | {labelTime(menu.executeAt)}</small>
    {COMMANDS.map(command => <button key={command.type} title="Backend validates operational eligibility when this command executes." className={command.tone === "emergency" ? "is-emergency" : ""} onClick={() => onChoose(command)}><i className={`tone-${command.tone}`}/>{command.label}</button>)}
  </div>;
}

function drawingLabel(item, fallback) {
  return item?.properties?.name?.trim() || item?.name?.trim() || `${fallback} ${item?.id ?? ""}`.trim();
}

function drawingPoint(item) {
  const coordinate = Array.isArray(item?.coordinates?.[0]) ? item.coordinates[0] : item?.coordinates;
  if (!Array.isArray(coordinate) || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1])) return null;
  const altitude = Number(item?.properties?.altitude);
  return { lat: coordinate[0], lon: coordinate[1], alt: Number.isFinite(altitude) ? altitude : 1200 };
}

function routeWaypoints(route) {
  return (route?.coordinates ?? [])
    .map(([lat, lon], index) => {
      const altitude = Number(route?.properties?.altitudesM?.[index]);
      return Number.isFinite(lat) && Number.isFinite(lon)
        ? { lat, lon, alt: Number.isFinite(altitude) ? altitude : 1200 }
        : null;
    })
    .filter(Boolean);
}

function CommandEditor({ editor, taxiOptions = { airports: [] }, groundOperationStatus = { runways: [] }, routes = [], targets = [], markers = [], swarms = [], mapPick = { taxi: null, takeoff: null, climb: null, point: null, route: null }, onCancel, onConfirm }) {
  const [value, setValue] = useState(() => JSON.stringify(DEFAULT_PARAMETERS[editor.definition.type], null, 2));
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const editorRef = useRef(null);
  useEscapeToClose(onCancel);
  const { transform, dragHandleProps } = useDraggableTransform(editorRef);
  const parameters = (() => { try { return JSON.parse(value); } catch { return {}; } })();
  const updateParameters = patch => {
    try {
      setValue(JSON.stringify({ ...JSON.parse(value), ...patch }, null, 2));
      setError("");
    } catch {
      setError("Fix the JSON before selecting a map resource.");
    }
  };

  // Picks made via GroundNodePickLayer.jsx (Timeline "Pick on Map" flow)
  // land here as a one-shot `result` — fold it into our own parameters JSON
  // the same way a dropdown selection would, then consume it so it can't
  // re-apply on a later unrelated render.
  useEffect(() => {
    if (mapPick.taxi?.result) {
      updateParameters({ ...mapPick.taxi.result, airport_id: mapPick.taxi.context?.airportId ?? parameters.airport_id, start_node_id: null, hold_short: true });
      mapPick.taxi.consumeResult();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapPick.taxi?.result]);
  useEffect(() => {
    if (mapPick.takeoff?.result) {
      updateParameters(mapPick.takeoff.result);
      mapPick.takeoff.consumeResult();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapPick.takeoff?.result]);
  // CLIMB "Pick Heading on Map" — one map click gives a destination point;
  // the heading sent to the backend is the bearing from the target's live
  // current position (never a form field) to that point.
  useEffect(() => {
    if (mapPick.climb?.result) {
      const origin = editor.target.kind === "swarm" ? editor.target.members?.[0]?.currentCoords : editor.target.aircraft?.currentCoords;
      if (Array.isArray(origin)) {
        updateParameters({ initial_heading_deg: Math.round(bearingDegrees(origin, [mapPick.climb.result.lat, mapPick.climb.result.lon]) * 10) / 10 });
      }
      mapPick.climb.consumeResult();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapPick.climb?.result]);
  // GO_TO_POINT "Pick on Map" — any free point, not limited to saved targets/markers.
  useEffect(() => {
    if (mapPick.point?.result) {
      updateParameters({ point: { lat: mapPick.point.result.lat, lon: mapPick.point.result.lon, alt: parameters.point?.alt ?? 1200 } });
      mapPick.point.consumeResult();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapPick.point?.result]);
  // FOLLOW_ROUTE "Draw new route" — MapWindow's timelineRouteTool bridges the
  // ordinary Draw-menu Route tool's draw-then-confirm flow back here as a
  // route id, the same way the dropdown below already resolves one.
  useEffect(() => {
    if (mapPick.route?.result) {
      const newRoute = routes.find(item => String(item.id) === mapPick.route.result.route_id);
      if (newRoute) updateParameters({ route_id: String(newRoute.id), waypoints: routeWaypoints(newRoute) });
      mapPick.route.consumeResult();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapPick.route?.result]);
  // While a map pick is in progress, let clicks reach the map underneath
  // this backdrop instead of unmounting the form (which would discard any
  // manual JSON edits already made) — see index.css's --picking modifier.
  const picking = Boolean(mapPick.taxi?.active || mapPick.takeoff?.active || mapPick.climb?.active || mapPick.point?.active || mapPick.route?.active);
  const submit = async event => {
    event.preventDefault();
    let parsed;
    try { parsed = JSON.parse(value); } catch { setError("Parameters must be valid JSON and match the selected command contract."); return; }
    setSubmitting(true);
    const result = await onConfirm(parsed);
    setSubmitting(false);
    if (result?.ok === false) setError(result.error || "The backend rejected this command.");
  };
  const mapPoints = [
    ...targets.map(item => ({ item, label: `Target - ${drawingLabel(item, "Target")}` })),
    ...markers.map(item => ({ item, label: `Marker - ${drawingLabel(item, "Marker")}` })),
  ].filter(option => drawingPoint(option.item));
  const taxiAirport = (taxiOptions.airports ?? []).find(item => item.airport_id === parameters.airport_id) ?? taxiOptions.airports?.[0];
  const taxiNodes = taxiAirport?.nodes ?? [];
  const holdShortNodes = taxiAirport?.hold_short_nodes ?? [];
  const targetAircraftIds = editor.target.kind === "swarm"
    ? (editor.target.members ?? []).map(member => String(member.fleetEntityId ?? member.id))
    : [String(editor.target.aircraft?.fleetEntityId ?? editor.target.id)];
  const stagedTargetRows = (taxiOptions.aircraft ?? []).filter(row => targetAircraftIds.includes(String(row.aircraft_id)));
  const taxiDestinations = stagedTargetRows.length
    ? stagedTargetRows.map(row => new Set(row.destination_node_ids ?? [])).reduce((common, nodes) => new Set([...common].filter(node => nodes.has(node))))
    : new Set(holdShortNodes);
  const backendRunways = groundOperationStatus.runways ?? [];
  const selectableRunwayIds = stagedTargetRows.length
    ? stagedTargetRows.map(row => new Set((groundOperationStatus.staging_zones ?? []).find(zone => zone.staging_zone_id === row.staging_zone_id)?.linked_runways?.map(runway => runway.runway_id) ?? [])).reduce((common, runways) => new Set([...common].filter(runway => runways.has(runway))))
    : new Set(backendRunways.map(runway => runway.runway_id));
  const selectableRunways = backendRunways.filter(runway => selectableRunwayIds.has(runway.runway_id));
  return <div className={`timeline-editor-backdrop${picking ? " timeline-editor-backdrop--picking" : ""}`}><form ref={editorRef} className="timeline-editor" style={{ transform }} onSubmit={submit}>
    <header {...dragHandleProps} style={{ cursor: "grab" }} title="Drag to move"><span><Icon name="move" size={11}/><Icon name="target" size={14}/>{editor.definition.label}</span><button type="button" onPointerDown={event => event.stopPropagation()} onClick={onCancel}><Icon name="close" size={12}/></button></header>
    <p>Target: <b>{editor.target.label}</b> - execution: <b>{labelTime(editor.executeAt)}</b>. The backend validates the command and remains the sole owner of state, origin and route progress.</p>
    {picking && <p className="timeline-editor__picking-hint"><Icon name="target" size={11}/> Picking on the map — click nodes/runway, or Esc to cancel.</p>}
    {editor.definition.type === "TAXI" && <>
      {mapPick.taxi && <button type="button" onClick={() => mapPick.taxi.start({ airportId: taxiAirport?.airport_id, destinationCandidateIds: taxiDestinations })} disabled={mapPick.taxi.active}>
        <Icon name="route" size={12}/> Pick on Map
      </button>}
      <label>BACKEND HOLD-SHORT NODE<select aria-label="Backend hold-short node" value={parameters.destination_node_id ?? ""} onChange={event => updateParameters({ airport_id: taxiAirport?.airport_id ?? parameters.airport_id, destination_node_id: event.target.value, start_node_id: null, hold_short: true })}><option value="">Select a backend hold-short node</option>{[...taxiDestinations].map(nodeId => <option key={nodeId} value={nodeId}>{nodeId}</option>)}</select></label>
      <label>OPTIONAL TAXI WAYPOINT CHAIN<select aria-label="Backend taxi waypoint chain" multiple value={parameters.waypoint_node_ids ?? []} onChange={event => updateParameters({ waypoint_node_ids: Array.from(event.target.selectedOptions, option => option.value).filter(nodeId => nodeId !== parameters.destination_node_id) })}>{taxiNodes.filter(node => node.node_id !== parameters.destination_node_id).map(node => <option key={node.node_id} value={node.node_id}>{node.node_id}</option>)}</select></label>
      <p>Staging origin is read from the backend snapshot; the selected chain is connected and validated on the static taxi graph by the backend.</p>
    </>}
    {editor.definition.type === "TAKEOFF" && <>
      {mapPick.takeoff && <button type="button" onClick={() => mapPick.takeoff.start({ selectableRunwayIds })} disabled={mapPick.takeoff.active}>
        <Icon name="route" size={12}/> Pick Runway on Map
      </button>}
      <label>BACKEND RUNWAY<select aria-label="Backend runway" value={parameters.runway_id ?? ""} onChange={event => updateParameters({ runway_id: event.target.value })}>{selectableRunways.map(runway => <option key={runway.runway_id} value={runway.runway_id}>{runway.runway_id} - {runway.available ? "available" : runway.reason ?? "unavailable"} ({runway.queue_length}/{runway.capacity})</option>)}</select></label>
    </>}
    {editor.definition.type === "CLIMB" && <>
      <label>TARGET ALTITUDE (m MSL) — REQUIRED<input aria-label="Target altitude MSL" type="number" required min="1" value={parameters.target_altitude_msl ?? ""} onChange={event => updateParameters({ target_altitude_msl: Number(event.target.value) })}/></label>
      <label>TARGET SPEED (m/s)<input aria-label="Target speed" type="number" min="0" value={parameters.target_speed_mps ?? ""} onChange={event => updateParameters({ target_speed_mps: Number(event.target.value) })}/></label>
      <label>CLIMB RATE LIMIT (m/s)<input aria-label="Climb rate limit" type="number" min="0" value={parameters.rate_limit_mps ?? ""} onChange={event => updateParameters({ rate_limit_mps: Number(event.target.value) })}/></label>
      {mapPick.climb && <button type="button" onClick={() => mapPick.climb.start()} disabled={mapPick.climb.active}>
        <Icon name="route" size={12}/> Pick Heading on Map
      </button>}
      {Number.isFinite(parameters.initial_heading_deg) && <p>Initial heading: <b>{parameters.initial_heading_deg}°</b></p>}
      <p>Start altitude is read from live backend telemetry at execution time — it is never taken from this form.</p>
    </>}
    {editor.definition.type === "FOLLOW_ROUTE" && <>
      {mapPick.route && <button type="button" onClick={() => mapPick.route.start()} disabled={mapPick.route.active}>
        <Icon name="route" size={12}/> Draw New Route
      </button>}
      <label>MAP ROUTE<select aria-label="Map route" value={parameters.route_id ?? ""} onChange={event => { const route = routes.find(item => String(item.id) === event.target.value); if (route) updateParameters({ route_id: String(route.id), waypoints: routeWaypoints(route) }); }}><option value="">Select a saved route</option>{routes.map(route => <option key={route.id} value={route.id}>{drawingLabel(route, "Route")}</option>)}</select></label>
    </>}
    {editor.definition.type === "GO_TO_TARGET" && <label>MAP TARGET<select aria-label="Map target" value={parameters.target_id ?? ""} onChange={event => { const target = targets.find(item => String(item.id) === event.target.value); const point = drawingPoint(target); if (target && point) updateParameters({ target_id: String(target.id), target: point }); }}><option value="">Select a map target</option>{targets.map(target => <option key={target.id} value={target.id}>{drawingLabel(target, "Target")}</option>)}</select></label>}
    {editor.definition.type === "GO_TO_MARKER" && <label>MAP MARKER<select aria-label="Map marker" value={parameters.marker_id ?? ""} onChange={event => { const marker = markers.find(item => String(item.id) === event.target.value); const point = drawingPoint(marker); if (marker && point) updateParameters({ marker_id: String(marker.id), marker: point }); }}><option value="">Select a map marker</option>{markers.map(marker => <option key={marker.id} value={marker.id}>{drawingLabel(marker, "Marker")}</option>)}</select></label>}
    {editor.definition.type === "GO_TO_POINT" && <>
      {mapPick.point && <button type="button" onClick={() => mapPick.point.start()} disabled={mapPick.point.active}>
        <Icon name="route" size={12}/> Pick on Map
      </button>}
      <label>MAP POINT<select aria-label="Map point" value="" onChange={event => { const option = mapPoints.find(item => String(item.item.id) === event.target.value); const point = drawingPoint(option?.item); if (point) updateParameters({ point }); }}><option value="">Select a target or marker</option>{mapPoints.map(option => <option key={option.item.id} value={option.item.id}>{option.label}</option>)}</select></label>
      {Number.isFinite(parameters.point?.lat) && <p>Selected point: <b>{parameters.point.lat.toFixed(5)}, {parameters.point.lon.toFixed(5)}</b></p>}
    </>}
    {editor.definition.type === "JOIN_SWARM" && <label>TARGET SWARM<select aria-label="Target swarm" value={parameters.target_swarm_id ?? ""} onChange={event => { const swarm = swarms.find(item => String(item.swarm_id) === event.target.value); if (swarm) updateParameters({ target_swarm_id: swarm.swarm_id, target_mission_id: swarm.active_mission_id ?? "" }); }}><option value="">Select a backend swarm</option>{swarms.map(swarm => <option key={swarm.swarm_id} value={swarm.swarm_id}>{swarm.name} - {swarm.member_ids.length} aircraft</option>)}</select></label>}
    {editor.definition.type === "LEAVE_SWARM" && <label>NEXT ACTION<select aria-label="Leave swarm next action" value={parameters.next_action ?? "LOITER"} onChange={event => updateParameters({ next_action: event.target.value })}><option value="LOITER">Loiter</option><option value="FOLLOW_ROUTE">Follow route</option></select></label>}
    <label>COMMAND PARAMETERS (JSON)<textarea value={value} onChange={event => setValue(event.target.value)} rows="10"/></label>
    {error && <p className="timeline-editor__error">{error}</p>}
    <footer><button type="button" onClick={onCancel}>CANCEL</button><button className="is-confirm" type="submit" disabled={submitting}>{submitting ? "SUBMITTING…" : "SUBMIT TO BACKEND"}</button></footer>
  </form></div>;
}