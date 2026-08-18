// components/MapWindow.jsx — GCS v4.0 (Cesium 2.5D)
// Thin orchestrator: live telemetry, selection, map tools, and overlays.
// throttled snapshot (useThrottledSnapshot) ve harita etkileşimi (useMapInteractions)
// hook'larını birleştirir; her çizim aracının (bölge/rota/hedef/ölçüm) kendi mod
// aç/kapa + kaydet/sil/düzenle mantığı kendi hook'unda yaşar (useZoneTool,
// useRouteTool, useTargetTool, useMeasureTool). Cesium viewer'ın kurulumu
// useCesiumViewer'da, tick döngüsü/çarpışma tespiti/marker render'ı ve fare
// yönetimi kendi modüllerinde (engine/, AircraftLayer, MapLasso) yaşıyor.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "cesium/Build/Cesium/Widgets/widgets.css";
import Icon from "./icons/Icon.jsx";

import { useTelemetrySocket } from "../hooks/useTelemetrySocket.js";
import { useBackendTelemetryEngine } from "../hooks/useBackendTelemetryEngine.js";
import { useFleetAwareEngine, parseFleetNumericId } from "../hooks/useFleetAwareEngine.js";
import { useSelection } from "../hooks/useSelection.js";
import { createTimelineTask, prefetchPoint } from "@proxy/backendMissionClient.js";
import { useThrottledSnapshot } from "../hooks/useThrottledSnapshot.js";
import { useDrawingStore } from "../hooks/useDrawingStore.js";
import { useFleetStore } from "../hooks/useFleetStore.js";
import { useMapInteractions } from "../hooks/useMapInteractions.js";
import { useCesiumViewer } from "../hooks/useCesiumViewer.js";
import { useInteractionMode } from "../hooks/useInteractionMode.js";
import { useNotice } from "../hooks/useNotice.js";
import { useZoneTool } from "../hooks/useZoneTool.js";
import { useRouteTool } from "../hooks/useRouteTool.js";
import { useTargetTool } from "../hooks/useTargetTool.js";
import { useGcsTool } from "../hooks/useGcsTool.js";
import { useMeasureTool } from "../hooks/useMeasureTool.js";
import { useBlackboxReport } from "../hooks/useBlackboxReport.js";
import { useDrawingFileIO } from "../hooks/useDrawingFileIO.js";
import { useFleetFileIO } from "../hooks/useFleetFileIO.js";
import { usePinpointCapture } from "../hooks/usePinpointCapture.js";
import { useDraftEditSession } from "../hooks/useDraftEditSession.js";
import { useStableFilteredList } from "../hooks/useStableFilteredList.js";
import { useVerticalDatum } from "../hooks/useVerticalDatum.js";
import { useMissionTimeline } from "../hooks/useMissionTimeline.js";
import { useOperationalSync } from "../hooks/useOperationalSync.js";
import { collectSnapCandidates } from "../engine/snapGeometry.js";
import { drawingAreaAnchor, drawingAreaIsValid, drawingVisiblePath } from "../engine/drawingGeometry.js";
import { centroid } from "../engine/geometry.js";
import { analyzeRoutePreflightWithTerrain } from "../engine/routePreflight.js";
import { syncLineThickness } from "../engine/drawingLineStyle.js";
import { syncPointSizes } from "../engine/drawingMarkerStyle.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { DEFAULT_LAYER_VISIBILITY, loadHudConfig, saveHudConfig } from "../config/hudConfig.js";
import {
  DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
  DEFAULT_CHECKPOINT_MODE,
  missionConstraintsFromRecord,
  missionConstraintsRecord,
} from "../config/missionConstraints.js";
import { UI_CONFIG, COMMAND_TRACE_CACHE_MAX } from "../config/index.js";
import {
  focusCameraOnPoint as cesiumFocusCameraOnPoint,
  focusCameraOnGeometry as cesiumFocusCameraOnGeometry,
} from "../engine/cesiumCamera.js";
import { operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { aircraftDisplayHeight } from "../engine/cesiumInteraction.js";
import { buildSwarmGroups, summarizeSwarm } from "../engine/swarmGroups.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import { validateFleetConfiguration } from "../engine/fleetValidation.js";
import { planStartZonePlacement } from "../engine/startZonePlacement.js";
import {
  allocateMissingAircraftSystemIds,
  deleteFleetRecords,
  updateFleetRecords,
} from "../engine/fleetBulkOperations.js";
import { COORDINATED_MUTATION_SOURCE } from "../services/operationalMutationCoordinator.js";
import { sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";

import FormationBar   from "./FormationBar.jsx";
import SidePanel, { SIDEBAR_WIDTH } from "./SidePanel.jsx";
import SidebarPopup from "./SidebarPopup.jsx";
import SidebarCollapseButton from "./SidebarCollapseButton.jsx";
import SwarmRosterPanel from "./SwarmRosterPanel.jsx";
import SwarmDetailsPanel from "./SwarmDetailsPanel.jsx";
import UnitDetailsPanel from "./UnitDetailsPanel.jsx";
import CameraFeed     from "./CameraFeed.jsx";
import BlackboxReport from "./BlackboxReport.jsx";
import AircraftLayer  from "./AircraftLayer.jsx";
import MapLasso       from "./MapLasso.jsx";
import ZoneDrawLayer  from "./ZoneDrawLayer.jsx";
import RouteDrawLayer from "./RouteDrawLayer.jsx";
import { commandTypeStyleFor } from "../engine/routeDrawStyle.js";
import MissionRouteLayer from "./MissionRouteLayer.jsx";
import TargetLayer    from "./TargetLayer.jsx";
import GcsLayer        from "./GcsLayer.jsx";
import FleetConflictLayer from "./FleetConflictLayer.jsx";
import GcsDetailsPanel from "./GcsDetailsPanel.jsx";
import AircraftConfigPanel from "./AircraftConfigPanel.jsx";
import TargetDetailsPanel from "./TargetDetailsPanel.jsx";
import RouteDetailsPanel from "./RouteDetailsPanel.jsx";
import MissionRouteEditPanel from "./MissionRouteEditPanel.jsx";
import ZoneDetailsPanel from "./ZoneDetailsPanel.jsx";
import MeasurementDetailsPanel from "./MeasurementDetailsPanel.jsx";
import MeasureLayer, { anchorFor as measurementAnchorFor } from "./MeasureLayer.jsx";
import MarkerLayer    from "./MarkerLayer.jsx";
import TargetPingLayer from "./TargetPingLayer.jsx";
import MapCommandPanel from "./MapCommandPanel.jsx";
import SwarmSummary   from "./SwarmSummary.jsx";
import MapOrientationHud from "./MapOrientationHud.jsx";
import ExpanderPanel  from "./ExpanderPanel.jsx";
import MissionTimelineView from "./MissionTimelineView.jsx";
import TargetGoToButton from "./TargetGoToButton.jsx";
import GoToPointButton from "./GoToPointButton.jsx";
import DivePredictionLayer from "./DivePredictionLayer.jsx";
import DiveTrajectoryLayer from "./DiveTrajectoryLayer.jsx";
import ImmediateDiveConfirmModal from "./ImmediateDiveConfirmModal.jsx";
import JoinSwarmModal from "./JoinSwarmModal.jsx";
import ClimbAltitudeModal from "./ClimbAltitudeModal.jsx";
import TakeoffBehaviorModal from "./TakeoffBehaviorModal.jsx";
import LandingBehaviorModal from "./LandingBehaviorModal.jsx";
import SwarmHoldLayer from "./SwarmHoldLayer.jsx";
import SwarmCentroidLayer from "./SwarmCentroidLayer.jsx";
import FleetTrailLayer from "./FleetTrailLayer.jsx";
import DrawingEditHandlesLayer from "./DrawingEditHandlesLayer.jsx";
import PinpointCaptureLayer from "./PinpointCaptureLayer.jsx";
import AirportLayer from "./AirportLayer.jsx";
import AirspaceLayer from "./AirspaceLayer.jsx";
import GraticuleLayer from "./GraticuleLayer.jsx";
import SwarmSwapModal from "./SwarmSwapModal.jsx";
import SwarmCreateModal from "./SwarmCreateModal.jsx";
import EditComparisonModal from "./EditComparisonModal.jsx";

const isMarker = (d) => d.type === "marker";
// Stable reference so disabling snap-to-geometry doesn't itself count as a
// prop change for consumers memoized against snapCandidates' identity.
const EMPTY_SNAP_CANDIDATES = [];

// Follow-camera speed-to-zoom scaling (see the Follow effect below). Below
// the floor (ordinary taxi/ground speeds) the shot is unchanged from today;
// between floor and ceiling it widens linearly up to MAX_MULTIPLIER, then
// holds — a bounded "sense of speed" pull-back, not an unbounded one.
const FOLLOW_SPEED_RANGE_KMH_FLOOR = 30;
const FOLLOW_SPEED_RANGE_KMH_CEIL = 150;
const FOLLOW_SPEED_RANGE_MAX_MULTIPLIER = 1.8;

function projectSynchronizedAircraft(sharedAircraft, sharedTrails, fleetEntities, selectedIds) {
  const configuredById = new Map((fleetEntities ?? []).map(entity => [String(entity.id), entity]));
  return (sharedAircraft ?? []).map(aircraft => {
    const configured = configuredById.get(String(aircraft.id));
    const altitudeFt = Number(aircraft.altitudeMslM) * 3.28084;
    return {
      id: aircraft.id,
      name: configured?.properties?.name ?? configured?.properties?.callsign ?? `UAV-${aircraft.id}`,
      tailNumber: configured?.properties?.tailNumber ?? null,
      currentCoords: aircraft.currentCoords,
      trail: (sharedTrails?.[String(aircraft.id)] ?? []).map(
        ([lat, lon, altitudeMslM]) => [lat, lon, Number(altitudeMslM) * 3.28084],
      ),
      altitude: Number.isFinite(altitudeFt) ? altitudeFt : null,
      altitudeMslFt: Number.isFinite(altitudeFt) ? altitudeFt : null,
      heading: aircraft.headingDeg,
      speed: Number(aircraft.speedMps) * 3.6,
      moving: Number(aircraft.speedMps) > 0.1,
      rtb: false,
      selected: selectedIds.has(aircraft.id) || selectedIds.has(String(aircraft.id)),
      swarmId: configured?.properties?.swarmId ?? null,
      assignedGcsId: configured?.properties?.assignedGcsId ?? null,
      missionId: aircraft.missionId,
      synchronizedProjection: true,
    };
  });
}

function projectSynchronizedMissions(sharedMissions, sharedCommands) {
  const commandsByMission = new Map();
  for (const command of sharedCommands ?? []) {
    const list = commandsByMission.get(command.mission_id) ?? [];
    list.push(command);
    commandsByMission.set(command.mission_id, list);
  }
  return (sharedMissions ?? []).map(mission => ({
    ...mission,
    commands: commandsByMission.get(mission.id) ?? [],
  }));
}

function projectSynchronizedMissionRoutes(sharedMissions) {
  return (sharedMissions ?? [])
    .filter(mission => Array.isArray(mission.routeWaypoints) && mission.routeWaypoints.length > 1)
    .map(mission => ({
      key: mission.id,
      swarmId: mission.id,
      waypoints: mission.routeWaypoints,
      followedWaypoints: mission.followedWaypoints ?? null,
      routeSignature: mission.routeSignature,
      followedRouteSignature: mission.followedRouteSignature,
      orbitCenter: null,
      entrancePoint: null,
    }));
}

// Shared by diveTrajectoriesByAircraft/holdCentersByAircraft — both are
// aircraftId-keyed Maps of a frozen post-command trace that previously only
// ever grew via plain `.set()`, never evicted, for the whole session (a
// confirmed leak: both the JS heap and the live Cesium entities
// DiveTrajectoryLayer.jsx/SwarmHoldLayer.jsx render from them, since neither
// layer's own per-render cleanup can remove an id that's still present in a
// map that never shrinks). FIFO eviction — same idiom as
// engine/swarmColors.js's colorCache — once over maxSize, same reasoning as
// COMMAND_TRACE_CACHE_MAX's own comment in config/index.js.
function boundedAircraftMapSet(current, entries, maxSize) {
  const next = new Map(current);
  for (const [aircraftId, value] of entries ?? []) {
    next.delete(aircraftId); // re-insert at the end so a repeat command refreshes recency, not just its value
    next.set(aircraftId, value);
    if (next.size > maxSize) next.delete(next.keys().next().value);
  }
  return next;
}

function nextPopupSlot(popups) {
  const usedSlots = new Set(popups.map(popup => popup.slot));
  let slot = 0;
  while (usedSlots.has(slot)) slot += 1;
  return slot;
}

function focusInspectionPopup(popups, newPopup) {
  const existingIndex = popups.findIndex(popup => popup.subjectId === newPopup.subjectId);
  if (existingIndex >= 0) {
    if (existingIndex === popups.length - 1) return popups;
    const existing = popups[existingIndex];
    return [...popups.filter(popup => popup.subjectId !== newPopup.subjectId), existing];
  }

  const transient = popups.find(popup => !popup.pinned);
  const pinned = popups.filter(popup => popup.pinned);
  return [
    ...pinned,
    { ...newPopup, slot: transient?.slot ?? nextPopupSlot(pinned) },
  ];
}

function toggleInspectionPin(popups, subjectId) {
  const target = popups.find(popup => popup.subjectId === subjectId);
  if (!target) return popups;
  if (!target.pinned) {
    return popups.map(popup => popup.subjectId === subjectId ? { ...popup, pinned: true } : popup);
  }
  return [
    ...popups.filter(popup => popup.subjectId !== subjectId && popup.pinned),
    { ...target, pinned: false },
  ];
}

// Which telemetry engine to use is decided once at module-load time (a
// build-time env var, never toggled at runtime) — bound to a variable here
// so the component always makes exactly one unconditional hook call below,
// satisfying React's Rules of Hooks regardless of which implementation it
// resolves to. See hooks/useBackendTelemetryEngine.js's header comment for
// what backend mode does/doesn't support relative to the mock engine.
const BACKEND_ENGINE_ACTIVE = import.meta.env.VITE_TELEMETRY_ENGINE === "backend";
const useActiveTelemetryEngine = BACKEND_ENGINE_ACTIVE ? useBackendTelemetryEngine : useTelemetrySocket;

export default function MapWindow() {
  const drawingStore = useDrawingStore();
  const fleetStore = useFleetStore();
  const operationalSync = useOperationalSync(fleetStore, drawingStore);
  const [missionCeilingMsl, setMissionCeilingMsl] = useState(null);
  const missionConstraints = useMemo(() => ({
    checkpointMode: DEFAULT_CHECKPOINT_MODE,
    checkpointCaptureRadiusM: DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
    missionCeilingMsl,
  }), [missionCeilingMsl]);
  // Every silent action log in the app, merged into one chronological feed —
  // fleetStore.history (aircraft/swarm/GCS/zone-assignment CRUD) and
  // drawingStore.history (zone/route/target/marker/measurement CRUD) are
  // independent stores with the same audit-entry shape (see each store's
  // recordAudit), so a plain merge+sort is enough; no separate log store.
  const combinedHistory = useMemo(
    () => [...fleetStore.history, ...drawingStore.history].sort((a, b) => a.timestamp - b.timestamp),
    [fleetStore.history, drawingStore.history],
  );
  const rawEngine = useActiveTelemetryEngine(
    true,
    fleetStore,
    drawingStore.drawingsRef,
    missionConstraints,
  );
  // Wraps the raw telemetry engine with the Fleet-configured-aircraft merge
  // (see hooks/useFleetAwareEngine.js) and real local swarm operations —
  // every existing consumer below keeps reading `engine.acRef`/`engine.subscribe`
  // exactly as before; only the aircraft array's CONTENTS change (configured
  // aircraft appear alongside live telemetry, reconciled by system id).
  const engine = useFleetAwareEngine(rawEngine, fleetStore);
  const selection = useSelection(engine.acRef);

  // UI-intent prefetch: warms the backend's tile/terrain cache around a
  // newly-selected aircraft's position before any real command is issued —
  // fire-and-forget, purely a latency win for the /plan call that may follow
  // (see kinematik/uav_adapter.py#prefetch_point's own header comment).
  // Backend-only; the mock engine has no planner to warm.
  useEffect(() => {
    if (!BACKEND_ENGINE_ACTIVE) return;
    const firstId = [...selection.selectedIds][0];
    if (firstId == null) return;
    const live = engine.acRef.current.find(ac => String(ac.id) === String(firstId));
    const position = live?.currentCoords
      ?? fleetStore.getById(String(firstId))?.position
      ?? fleetStore.getByType("aircraft").find(e => e.properties?.systemId === Number(firstId))?.position;
    if (Array.isArray(position) && Number.isFinite(position[0]) && Number.isFinite(position[1])) {
      prefetchPoint(position[0], position[1]).catch(() => {});
    }
  }, [selection.selectedIds, engine, fleetStore]);

  const localSnapshot = useThrottledSnapshot(engine, selection, 200);
  const hasLocalTelemetry = localSnapshot.acs.some(aircraft => !aircraft.synchronizedProjection);
  const synchronizedAircraft = useMemo(
    () => projectSynchronizedAircraft(
      operationalSync.state?.aircraft,
      operationalSync.state?.trails,
      fleetStore.entities,
      selection.selectedIds,
    ),
    [
      operationalSync.state?.aircraft,
      operationalSync.state?.trails,
      fleetStore.entities,
      selection.selectedIds,
    ],
  );
  const synchronizedMissions = useMemo(
    () => projectSynchronizedMissions(
      operationalSync.state?.missions,
      operationalSync.state?.commands,
    ),
    [operationalSync.state?.missions, operationalSync.state?.commands],
  );
  const synchronizedMissionRoutes = useMemo(
    () => projectSynchronizedMissionRoutes(operationalSync.state?.missions),
    [operationalSync.state?.missions],
  );
  const acs = hasLocalTelemetry ? localSnapshot.acs : synchronizedAircraft;
  const missions = localSnapshot.missions.length > 0 ? localSnapshot.missions : synchronizedMissions;

  useEffect(() => {
    if (hasLocalTelemetry) return;
    engine.acRef.current = synchronizedAircraft;
  }, [engine, hasLocalTelemetry, synchronizedAircraft]);
  const timeline = useMissionTimeline({
    aircraft: acs,
    missions,
    alertLogRef: engine.alertLogRef,
    operationalEventsRef: engine.operationalEventsRef,
    source: "MAVLINK",
  });
  // See useStableFilteredList.js — stable across unrelated store mutations
  // (a different drawing type/record changing, including every ~30Hz commit
  // from a route/zone/measurement being drag-edited elsewhere), not just
  // across the original telemetry-tick flicker this used to only guard against.
  const markers = useStableFilteredList(drawingStore.drawings, isMarker);

  const [targetCoord, setTargetCoord] = useState(null);
  const [clock,       setClock]       = useState(new Date());
  // "NONE" — hiçbir formasyon butonu seçili değilken getFormationOffsets
  // sessizce ızgara dağılımına düşer (bkz. TelemetryData.js'in default case'i).
  const [formation,   setFormation]   = useState("NONE");
  const [gcsClass,    setGcsClass]    = useState("");
  // Seçili unsur(lar) için "şimdi 25° ile dalışa geçilseydi nereye/ne zaman
  // çarpardı" tahmininin haritada gösterilip gösterilmeyeceği — opsiyonel,
  // FormationBar'daki "Dalış Tahmini" butonuyla açılıp kapanır.
  const [diveEnabled, setDiveEnabled] = useState(false);
  // Sürüler arası HA yer değiştirme modalı — hangi HA'dan başlatıldığı ve
  // (varsa) önizlemedeki aday, haritada AircraftLayer'ın vurgulaması için
  // ayrı bir Set olarak tutulur (bkz. SwarmSwapModal.jsx#onPreviewChange).
  const [swapModalSourceId, setSwapModalSourceId] = useState(null);
  const [swapPreviewIds, setSwapPreviewIds] = useState(new Set());
  // "Sürü Oluştur" onay modalı (bkz. SwarmCreateModal.jsx / eksikler.md #8) —
  // seçim zaten FormationBar'da tutuluyor, burada sadece modalın açık/kapalı
  // durumu tutulur.
  const [swarmCreateOpen, setSwarmCreateOpen] = useState(false);
  // Immediate Dive onay modalı (bkz. ImmediateDiveConfirmModal.jsx, spec
  // 4.6) — açık/kapalı durumu burada, komut GERÇEKTEN onaylanınca
  // handleConfirmImmediateDive backend'in döndürdüğü YETKİLİ (authoritative)
  // dalış izini diveTrajectoriesByAircraft'a yazar (bkz.
  // DiveTrajectoryLayer.jsx — DivePredictionLayer'ın CANLI önizlemesinden
  // farklı, DONMUŞ bir katman, spec 4.7).
  const [immediateDiveOpen, setImmediateDiveOpen] = useState(false);
  const [diveTrajectoriesByAircraft, setDiveTrajectoriesByAircraft] = useState(new Map());
  // Leave Swarm — bkz. SwarmHoldLayer.jsx. Ayrilan HER ucagin backend'in
  // GERCEK begin_hold merkezini (lat/lon+radius_m) tutar; komut basariyla
  // gonderildiginde handleLeaveSwarm doldurur.
  const [holdCentersByAircraft, setHoldCentersByAircraft] = useState(new Map());
  // Join Swarm — bkz. JoinSwarmModal.jsx. Hedef "swarm" secimi, o swarm'in
  // BILINEN bir uyesini (bkz. joinSwarmCandidates) secmek uzerinden yapilir;
  // gercek hedef mission_id engine.sendJoinSwarm icinde cozulur.
  const [joinSwarmOpen, setJoinSwarmOpen] = useState(false);
  // Mid-mission route CRUD (insert/delete/reorder/edit waypoints on an
  // already-dispatched mission) — set from handleOpenEditRoute below, holds
  // the shape engine.getMissionRouteForEdit() returns:
  // { localKey, aircraftIds, formationMode, points }.
  const [editingMissionRoute, setEditingMissionRoute] = useState(null);
  // swarmId -> operator-given name, derived from the real persisted swarm
  // entity (store/fleetStore.js "swarm" records, see hooks/useFleetAwareEngine.js)
  // rather than the ephemeral local-state map this used to be — the name now
  // survives reloads and is the same value shown everywhere, not a
  // display-only side-channel. buildSwarmGroups/SwarmRosterPanel/SwarmSummary
  // keep the exact same {swarmId: name} shape, only the source changed.
  const swarmNames = useMemo(() => Object.fromEntries(
    fleetStore.entities
      .filter(e => e.type === "swarm")
      .map(e => [parseFleetNumericId(e.id), e.properties?.name])
      .filter(([, name]) => name),
  ), [fleetStore.entities]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightSidebarCollapsed, setRightSidebarCollapsed] = useState(false);
  // HUD CFG (SidePanel footer) — display density/accent theme + optional-
  // panel visibility + alert severity filter. Density/accent apply as
  // modifier classes on .gcs-root (see index.css); the rest are read
  // directly where they're consumed below.
  const [hudConfig, setHudConfig] = useState(loadHudConfig);
  useEffect(() => saveHudConfig(hudConfig), [hudConfig]);
  // The color-palette class ALSO has to live on <body>, not just .gcs-root:
  // several popups (SidebarPopup's Routes/Zones/etc. flyouts, the HUD CFG
  // overlay itself) render via createPortal(..., document.body), which
  // makes them DOM SIBLINGS of .gcs-root, not descendants — a CSS custom
  // property override scoped to .gcs-root.palette-* never reaches them
  // (custom-property inheritance follows the real DOM tree, not the React
  // tree). index.css's palette override rules target body.palette-* for
  // exactly this reason; .gcs-root's own class (set via the template
  // literal below) still covers non-portalled content redundantly.
  useEffect(() => {
    const className = `palette-${hudConfig.colorPalette}`;
    document.body.classList.add(className);
    return () => document.body.classList.remove(className);
  }, [hudConfig.colorPalette]);
  // Recomputes the live CLOSED_EDGE_WIDTH/OPEN_EDGE_WIDTH/CLOSE_INDICATOR_WIDTH
  // bindings in drawingLineStyle.js and the POINT_SIZES values in
  // drawingMarkerStyle.js — every ZoneDrawLayer/RouteDrawLayer/MeasureLayer/
  // DrawingEditHandlesLayer effect that reads those (unchanged call sites,
  // see those files) picks up the new numbers the next time IT re-runs,
  // which is why those effects also list `lineThickness` in their own
  // dependency arrays below — mutating the shared numbers alone doesn't
  // retrigger anything on its own.
  useEffect(() => {
    syncLineThickness(hudConfig.lineThickness);
    syncPointSizes(hudConfig.lineThickness);
  }, [hudConfig.lineThickness]);
  // MAP | CAMERA — hangisi büyük (ana alan), hangisi köşede küçük
  const [mainView, setMainView] = useState("MAP");
  // Lifted out of CameraFeed.jsx so the right sidebar's "UAV Camera" footer
  // button (side-panel-right, mirrors SidePanel.jsx's HUD CFG button) can
  // open/close it — default true matches CameraFeed's own previous internal
  // default (shown automatically once any aircraft has a position).
  const [cameraFeedVisible, setCameraFeedVisible] = useState(true);
  const [expanderOpen, setExpanderOpen] = useState(false);
  const [missionTimelineOpen, setMissionTimelineOpen] = useState(false);
  // "Takip Et" (auto-follow) — açıkken kamera bu id'deki uçağı her karede
  // DEĞİL, throttle'lı olarak (bkz. aşağıdaki engine.subscribe efekti) yeniden
  // ortalar; null ise takip kapalı. UnitDetailsPanel'deki "Ortala" butonunun
  // yanına eklenen toggle bunu besler.
  const [followAircraftId, setFollowAircraftId] = useState(null);
  const [swarmPopups, setSwarmPopups] = useState([]);
  const [unitPopups, setUnitPopups] = useState([]);
  const inspectAircraft = (aircraftId) => {
    if (aircraftId == null) return;
    setUnitPopups(current => focusInspectionPopup(current, { subjectId: aircraftId, pinned: false }));
  };
  const inspectSwarm = (swarmId) => {
    if (swarmId == null) return;
    setSwarmPopups(current => focusInspectionPopup(current, { subjectId: swarmId, pinned: true }));
  };

  const formationRef = useRef("NONE");
  formationRef.current = formation;

  // Shared between DrawingEditHandlesLayer and usePointerActions (via
  // MapLasso) purely to suppress a stray RIGHT_CLICK that Cesium synthesizes
  // a moment after a vertex drag was already cancelled by right-click — see
  // DrawingEditHandlesLayer.jsx's header comment for why this is needed.
  const editHandleActivityRef = useRef(false);

  // "Click the map to set this point's location" — armed from a Route/Zone/
  // Measurement details panel's per-point row (see usePinpointCapture.js).
  const pinpoint = usePinpointCapture();
  
  const { interactionMode, setInteractionMode, measureMode, setMeasureMode, toggle } = useInteractionMode();

  const mapNotice = useNotice();

  const zoneTool    = useZoneTool({
    drawingStore, interactionMode, toggle, setInteractionMode, notify: mapNotice.show,
    geometryMode: hudConfig.drawingGeometryMode, enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
  });
  const targetTool  = useTargetTool({ drawingStore, interactionMode, toggle, setInteractionMode });
  const gcsTool     = useGcsTool({ fleetStore, interactionMode, toggle, setInteractionMode });
  const measureTool = useMeasureTool({ drawingStore, interactionMode, measureMode, setMeasureMode, setInteractionMode });
  const routeTool   = useRouteTool({
    drawingStore, interactionMode, toggle, setInteractionMode,
    engine, selection, formationRef, notify: mapNotice.show,
    geometryMode: hudConfig.drawingGeometryMode, enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
    missionConstraints,
  });
  // Taxi/Takeoff/Climb — draw+dispatch commands reusing useRouteTool.js
  // (bkz. o dosyanin commandType yorumu) instead of a separate, non-
  // persisted mechanism. Climb/Takeoff tek basina dispatch etmez — onPathReady, cizilen path'i
  // climbPendingPoints/takeoffPendingPoints'e koyup ilgili modali acar; asil
  // sendClimb/sendTakeoff cagrisi o modalin onaylanmasinda olur (bkz.
  // handleConfirmClimb/handleConfirmTakeoff).
  const [climbPendingPoints, setClimbPendingPoints] = useState(null);
  const [takeoffPendingPoints, setTakeoffPendingPoints] = useState(null);
  const [landingPendingPoints, setLandingPendingPoints] = useState(null);
  // TimelineContextMenu.jsx'in "Draw path on map…" secenegi (bkz.
  // handleRequestPathDraw) — TAXI/TAKEOFF/CLIMB icin, cizim BITTIGINDE
  // gercek dispatch YERINE bir Timeline task'i olarak kuyruklanmasi
  // gerektigini isaretler. MissionTimelineView.jsx'in KENDI queueCommand'i
  // buradan erisilemez (o bilesenin kendi ic state'i) — bu yuzden AYNI
  // createTimelineTask cagrisini (proxy/backendMissionClient.js) burada
  // dogrudan tekrarlariz; sonuc, MissionTimelineView'in zaten calisan
  // periyodik /timeline/tasks anketiyle (poll) kisa surede goruntude belirir.
  const [scheduledDrawRequest, setScheduledDrawRequest] = useState(null);
  const queueScheduledCommand = async (request, params) => {
    try {
      await createTimelineTask({
        task_type_id: request.taskTypeId,
        command_type: request.commandType,
        aircraft_ids: request.lane.aircraftIds,
        // Scope follows the lane the draw was requested from — swarm-wide
        // only from the swarm's own parent lane, never leaked from a nested
        // individual aircraft lane (see TimelineContextMenu.jsx's submit()
        // for the same rule applied to the non-path-draw command types).
        swarm_id: request.lane.type === "swarm" ? (request.lane.swarmId ?? null) : null,
        params: { ...missionConstraintsRecord(missionConstraints), ...params },
        scheduled_at: request.dispatchAt / 1000,
        duration_seconds: request.durationMs / 1000,
      });
      mapNotice.show(`${request.commandType.replaceAll("_", " ")} scheduled on the Timeline`);
      return { ok: true, acknowledged: true };
    } catch (error) {
      return {
        ok: false, acknowledged: false,
        error: error instanceof Error ? error.message : "Could not schedule the Timeline task.",
      };
    }
  };
  const handleRequestPathDraw = async (request) => {
    selection.selectMany(request.lane.aircraftIds);
    // TimelineContextMenu.jsx's "Use selected route" — an already-drawn
    // route's own points, skipping the live map-drawing step entirely.
    // Taxi dispatches straight through queueScheduledCommand, same as its
    // dispatchOverride does once a live drawing finishes. Takeoff/Climb feed
    // the points directly into their existing pending-points state, which is
    // exactly what their own onPathReady (setTakeoffPendingPoints/
    // setClimbPendingPoints) does after a live drawing — opening the SAME
    // confirmation modal, just without a draw in between.
    if (request.existingWaypoints) {
      if (request.commandType === "TAXI") {
        const result = await queueScheduledCommand(request, { waypoints: request.existingWaypoints });
        if (result?.ok === false) mapNotice.show(result.error);
        return;
      }
      setScheduledDrawRequest(request);
      if (request.commandType === "TAKEOFF") setTakeoffPendingPoints(request.existingWaypoints);
      else if (request.commandType === "CLIMB") setClimbPendingPoints(request.existingWaypoints);
      return;
    }
    setScheduledDrawRequest(request);
    if (request.commandType === "TAXI") taxiTool.toggleDraw();
    else if (request.commandType === "TAKEOFF") takeoffTool.toggleDraw();
    else if (request.commandType === "CLIMB") climbTool.toggleDraw();
    else if (request.commandType === "LANDING") landingTool.toggleDraw();
  };
  // Every exit from a ground-phase draw (cancel, or the confirm modal's own
  // Cancel/close) must clear a pending scheduledDrawRequest — otherwise it
  // silently applies to the NEXT, unrelated immediate-dispatch draw of the
  // same phase. useCallback (perf fix — see the three onCancelXDraw handlers
  // below): a plain inline arrow here would still have a fresh reference
  // every render, which those handlers would inherit as a dependency anyway.
  const clearScheduledDrawRequest = useCallback(() => setScheduledDrawRequest(null), []);
  // Taxi/Takeoff/Climb reuse useRouteTool.js — the SAME drawingStore-backed
  // persistence/rendering/editing Route already has, only recolored (bkz.
  // RouteDrawLayer.jsx'in COMMAND_TYPE_STYLE'i) — instead of the old
  // GroundPhaseDrawLayer/useGroundPhaseTool mechanism, whose drawn path only
  // existed for as long as the backend mission's WebSocket stayed open.
  const taxiTool = useRouteTool({
    drawingStore, interactionMode, toggle, setInteractionMode,
    engine, selection, formationRef, notify: mapNotice.show,
    geometryMode: hudConfig.drawingGeometryMode, enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
    missionConstraints,
    commandType: "TAXI",
    interactionModeKey: "DRAW_TAXI",
    dispatchOverride: scheduledDrawRequest?.commandType === "TAXI"
      ? (points) => {
        const request = scheduledDrawRequest;
        setScheduledDrawRequest(null);
        return queueScheduledCommand(request, { waypoints: points });
      }
      : null,
  });
  const takeoffTool = useRouteTool({
    drawingStore, interactionMode, toggle, setInteractionMode,
    engine, selection, formationRef, notify: mapNotice.show,
    geometryMode: hudConfig.drawingGeometryMode, enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
    missionConstraints,
    commandType: "TAKEOFF",
    interactionModeKey: "DRAW_TAKEOFF",
    onPathReady: setTakeoffPendingPoints,
  });
  const climbTool = useRouteTool({
    drawingStore, interactionMode, toggle, setInteractionMode,
    engine, selection, formationRef, notify: mapNotice.show,
    geometryMode: hudConfig.drawingGeometryMode, enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
    missionConstraints,
    commandType: "CLIMB",
    interactionModeKey: "DRAW_CLIMB",
    onPathReady: setClimbPendingPoints,
  });
  const landingTool = useRouteTool({
    drawingStore, interactionMode, toggle, setInteractionMode,
    engine, selection, formationRef, notify: mapNotice.show,
    geometryMode: hudConfig.drawingGeometryMode, enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
    missionConstraints,
    commandType: "LANDING",
    interactionModeKey: "DRAW_LANDING",
    onPathReady: setLandingPendingPoints,
  });
  // Perf fix (see the perf investigation this responds to, finding #5): a
  // fresh inline arrow here defeated RouteDrawLayer.jsx's own React.memo on
  // every one of MapWindow's renders — including every 5Hz telemetry-driven
  // one — for these three instances specifically (the plain "Route" one
  // below never had this problem, its onCancel is already routeTool.onCancel
  // directly). taxiTool.onCancel/takeoffTool.onCancel/climbTool.onCancel are
  // themselves already stable (useRouteTool.js wraps them in useCallback).
  const onCancelTaxiDraw = useCallback(
    () => { clearScheduledDrawRequest(); taxiTool.onCancel(); },
    [clearScheduledDrawRequest, taxiTool.onCancel],
  );
  const onCancelTakeoffDraw = useCallback(
    () => { clearScheduledDrawRequest(); takeoffTool.onCancel(); },
    [clearScheduledDrawRequest, takeoffTool.onCancel],
  );
  const onCancelClimbDraw = useCallback(
    () => { clearScheduledDrawRequest(); climbTool.onCancel(); },
    [clearScheduledDrawRequest, climbTool.onCancel],
  );
  const onCancelLandingDraw = useCallback(
    () => { clearScheduledDrawRequest(); landingTool.onCancel(); },
    [clearScheduledDrawRequest, landingTool.onCancel],
  );
  // Route/Taxi/Takeoff/Climb all share the drawingStore "route" type (bkz.
  // useRouteTool.js'in commandType yorumu) — a clicked entity's OWN
  // commandType (not which tool happens to be "active") decides which
  // tool's .edit(id) actually finds it in its (commandType-filtered) items.
  const selectRouteForEdit = (id) => {
    const drawing = drawingStore.drawings.find(d => d.id === id);
    const clickedCommandType = drawing?.properties?.commandType ?? null;
    if (clickedCommandType === "TAXI") taxiTool.edit(id);
    else if (clickedCommandType === "TAKEOFF") takeoffTool.edit(id);
    else if (clickedCommandType === "CLIMB") climbTool.edit(id);
    else if (clickedCommandType === "LANDING") landingTool.edit(id);
    else routeTool.edit(id);
  };

  // Configured-aircraft create/edit popup (AircraftConfigPanel) — a lightweight
  // parallel to zoneTool/targetTool/gcsTool's editingId pattern, but not a
  // map-draw tool (aircraft are created via a form, not a map click — see
  // AircraftConfigPanel.jsx's header comment).
  //
  // A brand-new aircraft is NOT written to fleetStore until Save — matching
  // the same "do not persist incomplete geometry before Save" rule as zone/
  // route drawing. A half-filled record (no position yet) briefly existing
  // in the live fleet isn't just premature; every consumer downstream
  // (AircraftLayer, CenterOfMassStat, the conflict engine once built) assumes
  // a fleet aircraft always has a real position, so this is a correctness
  // requirement, not a style preference — confirmed the hard way, see git
  // history for the CenterOfMassStat null-currentCoords crash this replaced.
  const NEW_AIRCRAFT_DRAFT_ID = "__new_aircraft_draft__";
  const [editingAircraftConfigId, setEditingAircraftConfigId] = useState(null);
  const draftAircraftConfig = useMemo(() => ({
    id: NEW_AIRCRAFT_DRAFT_ID, type: "aircraft", position: null,
    properties: { enabled: true, autoCreated: false }, createdAt: 0, updatedAt: 0,
  }), []);
  const editingAircraftConfig = editingAircraftConfigId === NEW_AIRCRAFT_DRAFT_ID
    ? draftAircraftConfig
    : editingAircraftConfigId
      ? fleetStore.entities.find(e => e.id === editingAircraftConfigId && e.type === "aircraft") ?? null
      : null;
  const openNewAircraftConfig = () => setEditingAircraftConfigId(NEW_AIRCRAFT_DRAFT_ID);
  const saveAircraftConfig = (id, patch) => {
    if (id === NEW_AIRCRAFT_DRAFT_ID) fleetStore.add("aircraft", patch.properties, patch.position);
    else fleetStore.update(id, patch);
  };
  const deleteAircraftConfig = (id) => {
    if (id !== NEW_AIRCRAFT_DRAFT_ID) fleetStore.remove(id);
  };
  const openEditAircraftConfig = (aircraftId) => {
    // aircraftId here is the merged aircraft's own id, which for a Fleet-
    // configured record is either the fleetStore string id (configured-only,
    // no systemId yet) or the numeric MAVLink systemId (see
    // engine/fleetReconciliation.js header comment on id stability) — resolve
    // back to the fleetStore record either way.
    const entity = typeof aircraftId === "string" && aircraftId.startsWith("aircraft-")
      ? fleetStore.getById(aircraftId)
      : fleetStore.entities.find(e => e.type === "aircraft" && e.properties?.systemId === Number(aircraftId));
    if (entity) setEditingAircraftConfigId(entity.id);
  };

  // GCS/Zone details can be opened two ways — clicking the entity ON THE MAP
  // (useMapInteractions -> gcsTool.edit/zoneTool.edit directly), or clicking
  // its row inside the Fleet Management popup. Both paths end up setting the
  // exact same editingId, so there's nothing in that state alone to tell them
  // apart. Rather than touching every other trigger site to stamp a flag,
  // only the Fleet-hub path (below) records which id IT opened; any other
  // path that changes the editing id makes this comparison false again on
  // its own, with no explicit reset needed anywhere else. Aircraft needs no
  // such tracking — openEditAircraftConfig/openNewAircraftConfig above are
  // its ONLY entry points, so an aircraft editor is always Fleet-opened.
  const gcsFleetEditIdRef = useRef(null);
  const editGcsFromFleet = (id) => { gcsFleetEditIdRef.current = id; gcsTool.edit(id); };

  const zoneFleetEditIdRef = useRef(null);
  const editZoneFromFleet = (id) => { zoneFleetEditIdRef.current = id; zoneTool.edit(id); };

  // GCS/Zone "New" in Fleet Management doesn't open a popup directly — it
  // toggles map-draw mode (same as the main toolbar's own GCS/Staging-Zone
  // buttons), and the details popup only appears once the operator finishes
  // placing the point/polygon (useGcsTool.js/useZoneTool.js auto-open editing
  // on finish). "Armed" here means "the NEXT thing that opens editing came
  // from a Fleet-triggered draw" — consumed (and re-stamped into the same
  // gcs/zoneFleetEditIdRef used for the plain-edit case above) the moment
  // that happens, or dropped if the draw is cancelled without placing anything.
  const [gcsDrawArmedFromFleet, setGcsDrawArmedFromFleet] = useState(false);
  const toggleGcsDrawFromFleet = () => { setGcsDrawArmedFromFleet(true); gcsTool.toggleDraw(); };
  useEffect(() => {
    if (!gcsDrawArmedFromFleet) return;
    if (gcsTool.editing) {
      gcsFleetEditIdRef.current = gcsTool.editing.id;
      setGcsDrawArmedFromFleet(false);
    } else if (!gcsTool.active) {
      setGcsDrawArmedFromFleet(false); // cancelled before placing a point
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gcsTool.editing, gcsTool.active]);

  const [zoneDrawArmedFromFleet, setZoneDrawArmedFromFleet] = useState(false);
  const createStartZoneFromFleet = () => { setZoneDrawArmedFromFleet(true); zoneTool.toggleDraw(ZONE_KIND.GROUND_START); };
  useEffect(() => {
    if (!zoneDrawArmedFromFleet) return;
    if (zoneTool.editing) {
      zoneFleetEditIdRef.current = zoneTool.editing.id;
      setZoneDrawArmedFromFleet(false);
    } else if (!zoneTool.active) {
      setZoneDrawArmedFromFleet(false); // cancelled before finishing the boundary
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoneTool.editing, zoneTool.active]);

  const gcsEditFromFleet = Boolean(gcsTool.editing) && (
    gcsFleetEditIdRef.current === gcsTool.editing.id || gcsDrawArmedFromFleet
  );
  const zoneEditFromFleet = Boolean(zoneTool.editing) && (
    zoneFleetEditIdRef.current === zoneTool.editing.id ||
    (zoneDrawArmedFromFleet && zoneKindOf(zoneTool.editing) === ZONE_KIND.GROUND_START)
  );

  // Fleet Management should stay pinned open (can't be auto-closed) for as
  // long as ANY popup it spawned is open on top of it — mirrors the Layers
  // popup's own auto-pin-while-a-detail-popup-is-open behavior.
  const pinFleetHub = Boolean(editingAircraftConfig) || gcsEditFromFleet || zoneEditFromFleet;

  const autoPlaceStartZone = async (zoneId, requestedPattern) => {
    const zone = zoneTool.items.find(candidate => candidate.id === zoneId);
    if (!zone || zoneKindOf(zone) !== ZONE_KIND.GROUND_START) return { ok: false, reason: "START_ZONE_NOT_FOUND" };
    const swarmEntities = fleetStore.entities.filter(entity => entity.type === "swarm");
    const assignedSwarmIds = new Set(swarmEntities
      .filter(entity => entity.properties?.assignedStartZoneId === zoneId)
      .map(entity => parseFleetNumericId(entity.id)));
    const assignedAircraft = engine.acRef.current.filter(aircraft =>
      aircraft.assignedStartZoneId === zoneId || assignedSwarmIds.has(Number(aircraft.swarmId)));
    const separationMeters = Math.max(
      Number(zone.properties?.minAircraftSeparationMeters) || 0,
      ...assignedAircraft.map(aircraft => Number(aircraft.minSeparationMeters) || 0),
      1,
    );
    // Origin must be tied to BOTH the zone (hard constraint — every
    // candidate position is already inside its boundary at safe separation)
    // AND the aircraft's own assigned GCS (soft constraint — see
    // startZonePlacement.js's `anchors` option): without this, placement
    // only ever optimized for "nearest the zone's own center", with no
    // regard for which GCS actually controls a given aircraft, so a zone
    // spanning more than one GCS's coverage could seat an aircraft on the
    // side farthest from its own controller. Falls back to the plain
    // zone-center ranking (unchanged behavior) for any aircraft with no GCS
    // assigned, directly or via its swarm (same effective-GCS resolution
    // fleetValidation.js's GCS_RANGE/SWARM_GCS_MISMATCH checks already use).
    const gcsPositionById = new Map(fleetStore.entities
      .filter(entity => entity.type === "gcs")
      .map(entity => [entity.id, entity.position]));
    const swarmGcsById = new Map(swarmEntities.map(entity =>
      [parseFleetNumericId(entity.id), entity.properties?.assignedGcsId ?? null]));
    const anchors = assignedAircraft.map(aircraft => {
      const effectiveGcsId = aircraft.assignedGcsId ?? swarmGcsById.get(Number(aircraft.swarmId)) ?? null;
      const position = effectiveGcsId ? gcsPositionById.get(effectiveGcsId) : null;
      return Array.isArray(position) ? position : null;
    });
    const placementPlan = planStartZonePlacement(zone.coordinates, assignedAircraft.length, {
      separationMeters,
      boundaryMarginMeters: Number(zone.properties?.boundarySafetyMarginMeters) || 0,
      pattern: requestedPattern ?? zone.properties?.placementPattern,
      geometryMode: hudConfig.drawingGeometryMode,
      enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
      anchors: anchors.some(anchor => anchor) ? anchors : undefined,
    });
    if (!placementPlan.ok) {
      mapNotice.show(placementPlan.reason === "INSUFFICIENT_USABLE_AREA"
        ? `Safe placement failed: ${placementPlan.candidateCount}/${placementPlan.requiredCount} positions fit at ${placementPlan.separationMeters} m separation.`
        : "Safe placement failed: the Staging Zone geometry is invalid.");
      return placementPlan;
    }
    const terrainSamples = viewer
      ? await Promise.all(placementPlan.positions.map(position => sampleTerrainHeight(viewer, position)))
      : placementPlan.positions.map(position => ({ status: TERRAIN_SAMPLE_STATUS.UNAVAILABLE, coordinate: position, reason: "VIEWER_UNAVAILABLE" }));
    const terrainUnavailable = terrainSamples.filter(sample => sample.status !== TERRAIN_SAMPLE_STATUS.AVAILABLE);
    const terrainStatus = terrainUnavailable.length === 0 ? "AVAILABLE" : "UNAVAILABLE";
    zoneTool.save(zone.id, {
      properties: {
        placementPattern: placementPlan.pattern,
        terrainStatus,
        terrainVerifiedAt: Date.now(),
        terrainSource: terrainSamples.find(sample => sample.provenance)?.provenance?.source ?? null,
      },
    });
    if (fleetStore.safetyRules.requireVerifiedTerrain && terrainUnavailable.length > 0) {
      mapNotice.show(`Safe placement blocked: terrain elevation is unavailable for ${terrainUnavailable.length} planned position${terrainUnavailable.length === 1 ? "" : "s"}. Disable verified-terrain enforcement only when operational policy permits.`);
      return { ...placementPlan, ok: false, reason: "TERRAIN_UNAVAILABLE", terrainSamples };
    }

    const updates = assignedAircraft.map((aircraft, index) => {
      const configured = engine.ensureConfiguredAircraft(aircraft.id);
      return {
        id: configured.id,
        patch: {
          position: placementPlan.positions[index],
          properties: {
            assignedStartZoneId: zoneId,
            startPosition: placementPlan.positions[index],
            startElevationWgs84Meters: terrainSamples[index]?.ellipsoidHeightMeters ?? null,
            startElevationEgm96Meters: terrainSamples[index]?.orthometricHeightMeters ?? null,
            terrainStatus: terrainSamples[index]?.status ?? TERRAIN_SAMPLE_STATUS.UNAVAILABLE,
          },
        },
      };
    });
    fleetStore.updateMany(updates);
    mapNotice.show(`Placed ${assignedAircraft.length} aircraft in a ${placementPlan.pattern.toLowerCase()} pattern inside ${zone.properties?.name || zone.id} with ${separationMeters} m separation.`);
    return { ...placementPlan, terrainSamples };
  };

  const bulkUpdateFleet = async ({ entityType, ids, properties }) => {
    try {
      const result = updateFleetRecords({
        entityType,
        ids,
        properties,
        fleetStore,
        drawingStore,
        source: COORDINATED_MUTATION_SOURCE,
      });
      const label = {
        AIRCRAFT: "aircraft configuration",
        SWARMS: "swarm",
        GCS: "GCS",
        START_ZONES: "staging zone",
      }[entityType] ?? "Fleet record";
      mapNotice.show(`Saving ${result.updatedCount} ${label}${result.updatedCount === 1 ? "" : "s"}…`);
      const syncResult = entityType === "START_ZONES"
        ? await operationalSync.commitDrawings()
        : await operationalSync.commitFleet();
      if (!syncResult.ok) {
        mapNotice.show(`The ${label} update was not saved: ${syncResult.error ?? "backend synchronization failed."}`);
        return { ...result, ok: false, error: syncResult.error };
      }
      mapNotice.show(`Updated ${result.updatedCount} ${label}${result.updatedCount === 1 ? "" : "s"}.`);
      return { ...result, ok: true };
    } catch (error) {
      mapNotice.show(error instanceof Error ? error.message : "Bulk Fleet update failed.");
      return { ok: false, updatedCount: 0, missingIds: ids, error };
    }
  };

  const bulkDeleteFleet = async ({ entityType, ids }) => {
    const result = deleteFleetRecords({
      entityType,
      ids,
      fleetStore,
      drawingStore,
      source: COORDINATED_MUTATION_SOURCE,
    });
    mapNotice.show(`Deleting ${result.removedCount} record${result.removedCount === 1 ? "" : "s"}…`);
    const syncResult = entityType === "START_ZONES"
      ? await operationalSync.commitWorkspace()
      : await operationalSync.commitFleet();
    if (!syncResult.ok) {
      mapNotice.show(`The deletion was not saved: ${syncResult.error ?? "backend synchronization failed."}`);
      return { ...result, ok: false, error: syncResult.error };
    }
    if (entityType === "START_ZONES") {
      mapNotice.show(`Deleted ${result.removedCount} staging zone${result.removedCount === 1 ? "" : "s"} and cleared ${result.relationshipUpdates} assignment${result.relationshipUpdates === 1 ? "" : "s"}.`);
      return { ...result, ok: true };
    }
    const label = { AIRCRAFT: "aircraft configuration", SWARMS: "swarm", GCS: "GCS" }[entityType] ?? "Fleet record";
    const retainedMessage = entityType === "AIRCRAFT"
      ? " Connected telemetry remains visible."
      : ` Related aircraft and ${entityType === "SWARMS" ? "their configurations" : "swarms"} were retained.`;
    mapNotice.show(`Deleted ${result.removedCount} ${label}${result.removedCount === 1 ? "" : "s"}.${retainedMessage}`);
    return { ...result, ok: true };
  };

  const allocateAircraftSystemIds = async (ids) => {
    const result = allocateMissingAircraftSystemIds({
      ids,
      fleetStore,
      source: COORDINATED_MUTATION_SOURCE,
    });
    mapNotice.show(`Saving ${result.updatedCount} MAVLink system ID allocation${result.updatedCount === 1 ? "" : "s"}…`);
    const syncResult = await operationalSync.commitFleet();
    if (!syncResult.ok) {
      mapNotice.show(`The system ID allocation was not saved: ${syncResult.error ?? "backend synchronization failed."}`);
      return { ...result, ok: false, error: syncResult.error };
    }
    mapNotice.show(result.unavailableCount > 0
      ? `Allocated ${result.updatedCount} tracking ID${result.updatedCount === 1 ? "" : "s"}; ${result.unavailableCount} aircraft remain unassigned because the tracking id pool is exhausted.`
      : `Allocated ${result.updatedCount} tracking ID${result.updatedCount === 1 ? "" : "s"}.`);
    return { ...result, ok: true };
  };

  // Edit Review Mode (HUD CFG → Editing) — see useDraftEditSession.js. When
  // off (default) each `.applyPatch` is a transparent passthrough to
  // xxxTool.save, i.e. today's immediate-commit behavior, byte-for-byte.
  const routeReview = useDraftEditSession(routeTool.editing, hudConfig.editReviewMode, routeTool.save);
  // Taxi/Takeoff/Climb reuse the SAME review-session mechanism Route uses —
  // one instance each, mirroring routeTool/routeReview exactly (bkz.
  // useRouteTool.js'in commandType yorumu).
  const taxiReview = useDraftEditSession(taxiTool.editing, hudConfig.editReviewMode, taxiTool.save);
  const takeoffReview = useDraftEditSession(takeoffTool.editing, hudConfig.editReviewMode, takeoffTool.save);
  const climbReview = useDraftEditSession(climbTool.editing, hudConfig.editReviewMode, climbTool.save);
  const landingReview = useDraftEditSession(landingTool.editing, hudConfig.editReviewMode, landingTool.save);
  // Whichever of the 5 (Route/Taxi/Takeoff/Climb/Landing) tool instances
  // currently has an editingId is "the" route being edited right now — only
  // one is ever non-null at a time (selectRouteForEdit above dispatches a
  // click to exactly one tool, by the clicked drawing's own commandType).
  // Shared by DrawingEditHandlesLayer (waypoint drag-editing — previously
  // hardcoded to routeReview only, so Taxi/Takeoff/Climb/Landing waypoints
  // couldn't be dragged even though they use the exact same generic handle
  // mechanism) and the RouteDetailsPanel render below, so both always agree
  // on which review session is active instead of each re-deriving it.
  const activeRouteEdit = routeTool.editing
    ? { kind: "route", tool: routeTool, review: routeReview }
    : taxiTool.editing
    ? { kind: "taxi", tool: taxiTool, review: taxiReview }
    : takeoffTool.editing
    ? { kind: "takeoff", tool: takeoffTool, review: takeoffReview }
    : climbTool.editing
    ? { kind: "climb", tool: climbTool, review: climbReview }
    : landingTool.editing
    ? { kind: "landing", tool: landingTool, review: landingReview }
    : null;
  const zoneReview = useDraftEditSession(zoneTool.editing, hudConfig.editReviewMode, zoneTool.save);
  const measureReview = useDraftEditSession(measureTool.editing, hudConfig.editReviewMode, measureTool.save);
  // Set when a reviewed editor closes with pending draft changes — renders
  // EditComparisonModal instead of letting the panel just close outright.
  const [pendingReview, setPendingReview] = useState(null); // { kind, session, closeEditing } | null

  function closeReviewedEditor(kind, session, closeEditing) {
    if (hudConfig.editReviewMode && session.hasChanges) {
      setPendingReview({ kind, session, closeEditing });
    } else {
      closeEditing();
    }
  }

  // Deleting a drawing must never route through closeReviewedEditor — every
  // panel's handleDelete calls onDelete(id) [[= deleteReviewed]] directly,
  // WITHOUT also calling onClose(), specifically so a drawing with pending
  // draft changes doesn't pop the "Review Changes" comparison modal for
  // something that's just been deleted — there's nothing left to review or
  // apply. deleteReviewed closes the editor immediately and unconditionally
  // instead. Also clears any already-open pendingReview for this session so
  // a delete can't leave a stale modal behind either.
  function deleteReviewed(kind, remove, closeEditing, id) {
    if (kind === "zone") {
      const deletedZone = drawingStore.drawingsRef.current.find(drawing => drawing.id === id);
      if (deletedZone && zoneKindOf(deletedZone) === ZONE_KIND.GROUND_START) {
        fleetStore.updateMany(fleetStore.entitiesRef.current
          .filter(entity => entity.properties?.assignedStartZoneId === id)
          .map(entity => ({ id: entity.id, patch: { properties: { assignedStartZoneId: null } } })));
      }
    }
    remove(id);
    closeEditing();
    setPendingReview(p => (p?.kind === kind ? null : p));
  }
  const layerVisibility = useMemo(
    () => ({ ...DEFAULT_LAYER_VISIBILITY, ...hudConfig.layerVisibility }),
    [hudConfig.layerVisibility],
  );
  const snapToGeometry = hudConfig.snapToGeometry === true;
  const weatherQnhHpa = engine.weatherRef.current?.qnhHpa ?? engine.weatherRef.current?.pressureHpa;
  const effectiveBarometer = {
    ...hudConfig.barometer,
    autoQnhHpa: Number.isFinite(weatherQnhHpa) ? weatherQnhHpa : hudConfig.barometer?.autoQnhHpa,
  };
  const renderedRoutes = useMemo(
    () => routeReview.current
      ? routeTool.items.map(route => route.id === routeReview.current.id ? routeReview.current : route)
      : routeTool.items,
    [routeTool.items, routeReview.current],
  );
  // Same live-draft-preview swap as renderedRoutes, for Taxi/Takeoff/Climb.
  const renderedTaxiRoutes = useMemo(
    () => taxiReview.current
      ? taxiTool.items.map(route => route.id === taxiReview.current.id ? taxiReview.current : route)
      : taxiTool.items,
    [taxiTool.items, taxiReview.current],
  );
  const renderedTakeoffRoutes = useMemo(
    () => takeoffReview.current
      ? takeoffTool.items.map(route => route.id === takeoffReview.current.id ? takeoffReview.current : route)
      : takeoffTool.items,
    [takeoffTool.items, takeoffReview.current],
  );
  const renderedClimbRoutes = useMemo(
    () => climbReview.current
      ? climbTool.items.map(route => route.id === climbReview.current.id ? climbReview.current : route)
      : climbTool.items,
    [climbTool.items, climbReview.current],
  );
  const renderedLandingRoutes = useMemo(
    () => landingReview.current
      ? landingTool.items.map(route => route.id === landingReview.current.id ? landingReview.current : route)
      : landingTool.items,
    [landingTool.items, landingReview.current],
  );
  const renderedZones = useMemo(
    () => zoneReview.current
      ? zoneTool.items.map(zone => zone.id === zoneReview.current.id ? zoneReview.current : zone)
      : zoneTool.items,
    [zoneTool.items, zoneReview.current],
  );
  // For the region filter's "custom drawn areas" option (engine/
  // regionFilter.js) — any existing zone can be picked as a fetch-filter
  // area, keyed by id for O(1) lookup rather than re-scanning renderedZones
  // per tile check.
  const zonesById = useMemo(
    () => new Map(renderedZones.map(zone => [zone.id, zone])),
    [renderedZones],
  );
  // HUD CFG zoom ceiling (config/hudConfig.js) shared across terrain,
  // imagery (engine/regionFilteredProviders.js), and airport tile fetching
  // (engine/airportData.js) — a single "never fetch finer than this"
  // operator control rather than per-layer knobs.
  const airportMaxZoomLevel = hudConfig.zoomCeiling?.enabled ? hudConfig.zoomCeiling.maxLevel : null;
  const renderedMeasurements = useMemo(
    () => measureReview.current
      ? measureTool.items.map(measurement => measurement.id === measureReview.current.id ? measureReview.current : measurement)
      : measureTool.items,
    [measureTool.items, measureReview.current],
  );
  const visibleZones = layerVisibility.zones ? renderedZones : [];
  const visibleRoutes = layerVisibility.routes ? renderedRoutes : [];
  const visibleTargets = layerVisibility.targets ? targetTool.items : [];
  const visibleMarkers = layerVisibility.markers ? markers : [];
  // Skip building the candidate list entirely while snap is off — every
  // resolveSnapPointFromScreen() call already no-ops on `enabled`, but
  // collectSnapCandidates() was still re-scanning every route/zone/target/
  // marker/measurement whenever any of them changed, even though the
  // result would never be read. EMPTY_SNAP_CANDIDATES keeps a stable
  // reference so toggling the setting doesn't itself churn downstream props.
  const snapCandidates = useMemo(
    () => (snapToGeometry
      ? collectSnapCandidates({
          routes: renderedRoutes,
          zones: renderedZones,
          targets: targetTool.items,
          markers,
          measurements: renderedMeasurements,
        })
      : EMPTY_SNAP_CANDIDATES),
    [snapToGeometry, renderedRoutes, renderedZones, targetTool.items, markers, renderedMeasurements],
  );
  const blackbox = useBlackboxReport({ engine });
  const fileIO   = useDrawingFileIO({ drawingStore });
  const fleetFileIO = useFleetFileIO({ fleetStore, drawingStore });
  const fleetValidation = useMemo(() => validateFleetConfiguration({
    fleetEntities: fleetStore.entities,
    aircraft: engine.acRef.current,
    zones: renderedZones,
    safetyRules: fleetStore.safetyRules,
    geometryMode: hudConfig.drawingGeometryMode,
    enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
  }), [
    fleetStore.entities, fleetStore.safetyRules, renderedZones, engine.fleetVersion,
    hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules,
  ]);
  const previousFleetConflictsRef = useRef(new Map());
  useEffect(() => {
    const previous = previousFleetConflictsRef.current;
    const current = new Map(fleetValidation.conflicts.map(conflict => [conflict.id, conflict]));
    for (const [id, conflict] of current) {
      if (!previous.has(id)) {
        fleetStore.recordEvent("CONFLICT_DETECTED", "conflict", id, {
          newValue: conflict,
          severity: conflict.severity,
          rule: conflict.rule,
          subjectIds: conflict.subjectIds,
        });
      }
    }
    for (const [id, conflict] of previous) {
      if (!current.has(id)) {
        fleetStore.recordEvent("CONFLICT_RESOLVED", "conflict", id, {
          previousValue: conflict,
          severity: conflict.severity,
          rule: conflict.rule,
          subjectIds: conflict.subjectIds,
        });
      }
    }
    previousFleetConflictsRef.current = current;
  }, [fleetStore.recordEvent, fleetValidation.conflicts]);
  const mapDivRef = useRef(null);
  const { viewer, mapSource, gpuCapabilities } = useCesiumViewer(
    mapDivRef, hudConfig.mapMode, hudConfig.terrainRegionFilter, zonesById,
    hudConfig.zoomCeiling, hudConfig.preferRegionalTerrain,
  );
  const verticalDatum = useVerticalDatum();
  const [routePreflightById, setRoutePreflightById] = useState({});
  useEffect(() => {
    let current = true;
    Promise.all(renderedRoutes.map(async route => [
      route.id,
      await analyzeRoutePreflightWithTerrain(
        route, renderedZones, viewer,
        hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules,
      ),
    ])).then(entries => {
      if (current) setRoutePreflightById(Object.fromEntries(entries));
    });
    return () => { current = false; };
  }, [renderedRoutes, renderedZones, viewer, hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules]);

  // Selected airport (persistent tooltip) — see AirportLayer.jsx. Lives here
  // rather than inside AirportLayer itself so a click routed through
  // useLeftClickTool/useMapInteractions (the same shared pipeline every other
  // clickable map entity goes through) can set it.
  const [selectedAirportId, setSelectedAirportId] = useState(null);

  // ── Harita etkileşim ref'leri (MapLasso) + orta çift-tık/ölçüm menüsü state'i —
  // bkz. hooks/useMapInteractions.js
  const {
    mouseCoord, mouseElevation, mouseTerrainSample,
    onTargetRef, onBoxSelectRef, onAircraftClickRef, onAirportClickRef,
    onSelectTargetRef, onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef, onSelectGcsRef,
    onMeasurementContextRef, onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, onMarkerHoverRef, onShapeHoverRef,
    contextMenu, setContextMenu,
    measureContextMenu, setMeasureContextMenu,
    hoveredTargetId, hoveredMarkerId, hoveredShape,
  } = useMapInteractions({
    viewer, engine, selection, formationRef,
    setInteractionMode,
    setEditingTargetId: targetTool.edit,
    setEditingZoneId: zoneTool.edit,
    // A clicked "route-" entity may belong to any of the 4 tool instances
    // sharing that drawingStore type (bkz. useRouteTool.js'in commandType
    // yorumu) — route the click to whichever one's `items` actually holds it.
    setEditingRouteId: selectRouteForEdit,
    setEditingMeasurementId: measureTool.edit,
    setEditingGcsId: gcsTool.edit,
    setSelectedAirportId,
    onInspectAircraft: inspectAircraft,
    setTargetCoord,
    setExpanderOpen,
  });

  const cursorEllipsoidHeight = Number.isFinite(mouseTerrainSample?.ellipsoidHeightMeters)
    ? mouseTerrainSample.ellipsoidHeightMeters
    : mouseCoord && Number.isFinite(mouseElevation)
      ? operatorMslToEllipsoidMeters(mouseElevation, mouseCoord[0], mouseCoord[1])
      : null;
  const cursorUnavailableLabel = mouseTerrainSample?.status === "PENDING"
    ? "LOADING"
    : mouseTerrainSample?.datumStatus === "DATUM_PENDING" ? "CALIBRATING" : "UNAVAILABLE";
  const cursorAltitudeText = hudConfig.datumMode === DATUM_DISPLAY_MODE.WGS84
    ? (cursorEllipsoidHeight == null ? cursorUnavailableLabel : `${Math.round(cursorEllipsoidHeight)} m`)
    : hudConfig.datumMode === DATUM_DISPLAY_MODE.EGM96
      ? (mouseElevation == null ? cursorUnavailableLabel : `${Math.round(mouseElevation)} m`)
      : mouseElevation == null || cursorEllipsoidHeight == null
        ? cursorUnavailableLabel
        : `${Math.round(mouseElevation)} / ${Math.round(cursorEllipsoidHeight)} m`;

  const selectTool = { active: interactionMode === "SELECT", toggle: () => toggle("SELECT") };

  const handleFormationChange = (mode) => setFormation(mode);

  const handleSendSelectedToTarget = async (coordinate, commandType = "GOTO_POINT") => {
    if (selection.selectedRef.current.size === 0) return { ok: false };
    const result = await engine.sendToTarget(
      coordinate,
      selection.selectedRef.current,
      formationRef.current,
      commandType,
    );
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return result;
    }
    setTargetCoord(coordinate);
    selection.clearSelection();
    mapNotice.show("Target command acknowledged");
    return result;
  };

  const handleTimelineDispatch = useCallback(async command => {
    const aircraftIds = new Set(command.aircraftIds);
    const commandMissionConstraints = missionConstraintsFromRecord(
      command.params,
      missionConstraints,
    );
    let result;
    if (command.commandType === "GOTO_POINT" || command.commandType === "GOTO_TARGET" || command.commandType === "GOTO_MARKER") {
      result = await engine.sendToTarget(
        command.params.coordinate,
        aircraftIds,
        formationRef.current,
        command.commandType,
        commandMissionConstraints,
      );
    } else if (command.commandType === "FOLLOW_ROUTE") {
      result = await engine.sendRoute(
        command.params.waypoints,
        aircraftIds,
        formationRef.current,
        commandMissionConstraints,
      );
    } else if (command.commandType === "LOITER") {
      result = await engine.sendLoiter({
        mode: "CIRCULAR",
        radiusMeters: command.params.radiusMeters,
        center: command.params.center,
      }, aircraftIds, formationRef.current, commandMissionConstraints);
    } else if (command.commandType === "RTB") {
      result = await engine.sendRTB(aircraftIds, commandMissionConstraints);
    } else if (command.commandType === "IMMEDIATE_DIVE") {
      result = await engine.sendImmediateDive(aircraftIds, command.params.diveAngleDeg, command.params.terminalAltitudeM ?? null);
    } else if (command.commandType === "LEAVE_SWARM") {
      result = await engine.sendLeaveSwarm(aircraftIds);
    } else if (command.commandType === "JOIN_SWARM") {
      result = await engine.sendJoinSwarm(aircraftIds, command.params.targetAircraftId);
    } else if (command.commandType === "TAXI") {
      result = await engine.sendTaxi(command.params.waypoints, aircraftIds, formationRef.current, commandMissionConstraints);
    } else if (command.commandType === "TAKEOFF") {
      result = await engine.sendTakeoff(
        command.params.waypoints, aircraftIds, formationRef.current,
        command.params.postTakeoffBehavior ?? null, command.params.postTakeoffCruiseAltitudeM ?? null,
        commandMissionConstraints, command.params.waypointStages ?? null,
        command.params.emergencyLanding ?? false, command.params.formationTransitionAltitudeM ?? null,
      );
    } else if (command.commandType === "CLIMB") {
      result = await engine.sendClimb(
        command.params.waypoints, aircraftIds, formationRef.current,
        command.params.targetAltitudeM, commandMissionConstraints, command.params.climbSpeedMps ?? null,
      );
    } else {
      result = { ok: false, acknowledged: false, error: `Unsupported timeline command: ${command.commandType}` };
    }

    if (result?.ok === false) mapNotice.show(result.error);
    else mapNotice.show(`${command.label} dispatched from Timeline`);
    return result;
  }, [engine, mapNotice, missionConstraints]);

  const handleRTB = async () => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendRTB(selection.selectedRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    selection.clearSelection();
  };

  // Opens MissionRouteEditPanel, resolved to the selection's WHOLE owning
  // mission (not just whichever aircraft happen to be selected — a route is
  // a mission-level concept). getMissionRouteForEdit pushes its own alert
  // and returns null when the selection is empty, spans multiple missions,
  // includes an idle aircraft, or belongs to an orbit/loiter mission (out of
  // scope for a linear waypoint editor — see its own comment).
  const handleOpenEditRoute = () => {
    if (selection.selectedRef.current.size === 0) return;
    const resolved = engine.getMissionRouteForEdit(selection.selectedRef.current);
    if (!resolved) return;
    setEditingMissionRoute(resolved);
  };

  const handleApplyMissionRoute = async (points, updatedMissionConstraints) => {
    if (!editingMissionRoute) return { ok: false };
    const result = await engine.sendRoute(
      points,
      editingMissionRoute.aircraftIds,
      editingMissionRoute.formationMode,
      updatedMissionConstraints,
    );
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return result;
    }
    selection.clearSelection();
    mapNotice.show("Mission route updated");
    return result;
  };

  // "Cancel/abort the remaining route" — no hover primitive in this
  // simulation, so holding is a small loiter at wherever the mission's
  // aircraft already are (see sendHold's own comment).
  const handleHold = async () => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendHold(selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    selection.clearSelection();
    mapNotice.show("Holding at current position");
  };

  const handleDisbandSwarm = () => {
    if (selection.selectedRef.current.size === 0) return;
    const result = engine.disbandSwarm(selection.selectedRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    selection.clearSelection();
  };

  const handleConfirmSwarmCreate = (name) => {
    if (selection.selectedRef.current.size < 2) return;
    const result = engine.formSwarm(selection.selectedRef.current, name);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    setSwarmCreateOpen(false);
  };

  const handleToggleDive = () => setDiveEnabled(v => !v);

  // Immediate Dive — onay modalından SADECE operatör açıkça onayladıktan
  // sonra çağrılır (bkz. ImmediateDiveConfirmModal.jsx). Backend'in
  // trajectoriesByAircraft'ı GERÇEK begin_dive/_apply_dive fiziğiyle
  // önceden hesaplanmıştır (bkz. kinematik/physics.py#SwarmEngine.
  // begin_immediate_dive) — DiveTrajectoryLayer bunu DONMUŞ bir iz olarak
  // çizer, komut için ayrı bir "onaylandı" telemetri beklemeye gerek yok.
  const handleConfirmImmediateDive = async (diveAngleDeg, terminalAltitudeM) => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendImmediateDive(selection.selectedRef.current, diveAngleDeg, terminalAltitudeM);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    setImmediateDiveOpen(false);
    setDiveTrajectoriesByAircraft(current =>
      boundedAircraftMapSet(current, result.trajectoriesByAircraft, COMMAND_TRACE_CACHE_MAX));
    mapNotice.show(`Immediate Dive issued · ${diveAngleDeg}°`);
  };

  // Climb — ikinci asama: ClimbAltitudeModal'in onayindan sonra cagrilir
  // (bkz. climbTool'un onPathReady'si, ustteki climbPendingPoints).
  const handleConfirmClimb = async (startAltitudeM, targetAltitudeM, climbSpeedMps) => {
    if (!climbPendingPoints || selection.selectedRef.current.size === 0) {
      setClimbPendingPoints(null);
      return;
    }
    const points = climbPendingPoints;
    setClimbPendingPoints(null);
    if (scheduledDrawRequest?.commandType === "CLIMB") {
      const request = scheduledDrawRequest;
      setScheduledDrawRequest(null);
      const result = await queueScheduledCommand(request, { waypoints: points, targetAltitudeM, climbSpeedMps });
      if (result?.ok === false) mapNotice.show(result.error);
      selection.clearSelection();
      return;
    }
    const result = await engine.sendClimb(points, selection.selectedRef.current, formationRef.current, targetAltitudeM, missionConstraints, climbSpeedMps);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    selection.clearSelection();
    mapNotice.show(`Climb issued · ${startAltitudeM}m → ${targetAltitudeM}m`);
  };

  // Takeoff — ikinci asama: TakeoffBehaviorModal'in onayindan sonra cagrilir
  // (bkz. takeoffTool'un onPathReady'si, ustteki takeoffPendingPoints).
  // batchSize/batchIntervalS (bkz. TakeoffBehaviorModal.jsx'in Runway batch
  // size alani): runway-config batching — a real runway can usually only
  // release a few UAVs at once. Rather than a backend/physics change (one
  // SwarmEngine staggering internally), this splits the selection into
  // ceil(N/batchSize) groups and dispatches each as its OWN, independent
  // Takeoff mission — reuses every existing dispatch/tracking path as-is,
  // only the loop below is new.
  const handleConfirmTakeoff = async (
    postTakeoffBehavior, postTakeoffCruiseAltitudeM, waypointStages, emergencyLanding, formationTransitionAltitudeM,
    batchSize, batchIntervalS,
  ) => {
    if (!takeoffPendingPoints || selection.selectedRef.current.size === 0) {
      setTakeoffPendingPoints(null);
      return;
    }
    const points = takeoffPendingPoints;
    setTakeoffPendingPoints(null);
    if (scheduledDrawRequest?.commandType === "TAKEOFF") {
      // Runway batching is an IMMEDIATE-dispatch-only feature (below) — a
      // scheduled Timeline task is one claim = one dispatch outcome (the
      // task ledger has no concept of "this one task actually became
      // several missions"), so batchSize/batchIntervalS are deliberately
      // NOT threaded through here; a scheduled Takeoff always launches its
      // whole selection together, same as before batching existed.
      const request = scheduledDrawRequest;
      setScheduledDrawRequest(null);
      const result = await queueScheduledCommand(request, {
        waypoints: points, postTakeoffBehavior, postTakeoffCruiseAltitudeM, waypointStages, emergencyLanding,
        formationTransitionAltitudeM,
      });
      if (result?.ok === false) mapNotice.show(result.error);
      selection.clearSelection();
      return;
    }

    const allAircraftIds = [...selection.selectedRef.current];
    const batches = batchSize && batchSize < allAircraftIds.length
      ? Array.from(
        { length: Math.ceil(allAircraftIds.length / batchSize) },
        (_, i) => allAircraftIds.slice(i * batchSize, (i + 1) * batchSize),
      )
      : [allAircraftIds];

    const dispatchBatch = (aircraftIds) => engine.sendTakeoff(
      points, new Set(aircraftIds), formationRef.current,
      postTakeoffBehavior, postTakeoffCruiseAltitudeM, missionConstraints, waypointStages, emergencyLanding,
      formationTransitionAltitudeM,
    );
    const behaviorLabel = emergencyLanding ? "emergency landing" : postTakeoffBehavior.replaceAll("_", " ").toLowerCase();

    const firstResult = await dispatchBatch(batches[0]);
    if (firstResult?.ok === false) {
      mapNotice.show(firstResult.error);
      return;
    }
    selection.clearSelection();
    // Remaining batches are scheduled independently (not awaited in this
    // same call) — with a real interval (e.g. 30s+) between them, blocking
    // this handler until every batch fires would leave the operator staring
    // at an unresponsive confirm action for minutes. Each later batch
    // surfaces its own success/failure exactly when it actually dispatches.
    batches.slice(1).forEach((aircraftIds, i) => {
      setTimeout(async () => {
        const result = await dispatchBatch(aircraftIds);
        mapNotice.show(result?.ok === false
          ? `Takeoff batch ${i + 2}/${batches.length} failed: ${result.error}`
          : `Takeoff batch ${i + 2}/${batches.length} issued · ${behaviorLabel}`);
      }, (i + 1) * batchIntervalS * 1000);
    });
    mapNotice.show(batches.length > 1
      ? `Takeoff batch 1/${batches.length} issued · ${behaviorLabel} — ${batches.length - 1} more batch${batches.length > 2 ? "es" : ""} queued`
      : `Takeoff issued · ${behaviorLabel}`);
  };

  // Landing — handleConfirmTakeoff'un AYNI runway-batching desenini kullanan
  // ikinci asamasi (bkz. LandingBehaviorModal'in onayindan sonra cagrilir,
  // landingTool'un onPathReady'si, ustteki landingPendingPoints) — ama
  // post-inis davranis/acil-inis secimleri YOK (Landing HER ZAMAN goal'da
  // durur, HER komut gibi — bkz. sendLanding'in kendi yorumu).
  const handleConfirmLanding = async (waypointStages, batchSize, batchIntervalS) => {
    if (!landingPendingPoints || selection.selectedRef.current.size === 0) {
      setLandingPendingPoints(null);
      return;
    }
    const points = landingPendingPoints;
    setLandingPendingPoints(null);
    if (scheduledDrawRequest?.commandType === "LANDING") {
      // Same reasoning as Takeoff's scheduled-draw branch — runway batching
      // is immediate-dispatch-only, a scheduled Timeline task always lands
      // its whole selection together.
      const request = scheduledDrawRequest;
      setScheduledDrawRequest(null);
      const result = await queueScheduledCommand(request, { waypoints: points, waypointStages });
      if (result?.ok === false) mapNotice.show(result.error);
      selection.clearSelection();
      return;
    }

    const allAircraftIds = [...selection.selectedRef.current];
    const batches = batchSize && batchSize < allAircraftIds.length
      ? Array.from(
        { length: Math.ceil(allAircraftIds.length / batchSize) },
        (_, i) => allAircraftIds.slice(i * batchSize, (i + 1) * batchSize),
      )
      : [allAircraftIds];

    const dispatchBatch = (aircraftIds) => engine.sendLanding(
      points, new Set(aircraftIds), formationRef.current, missionConstraints, waypointStages,
    );

    const firstResult = await dispatchBatch(batches[0]);
    if (firstResult?.ok === false) {
      mapNotice.show(firstResult.error);
      return;
    }
    selection.clearSelection();
    // Same "don't block on later batches" reasoning as Takeoff's identical loop.
    batches.slice(1).forEach((aircraftIds, i) => {
      setTimeout(async () => {
        const result = await dispatchBatch(aircraftIds);
        mapNotice.show(result?.ok === false
          ? `Landing batch ${i + 2}/${batches.length} failed: ${result.error}`
          : `Landing batch ${i + 2}/${batches.length} issued`);
      }, (i + 1) * batchIntervalS * 1000);
    });
    mapNotice.show(batches.length > 1
      ? `Landing batch 1/${batches.length} issued — ${batches.length - 1} more batch${batches.length > 2 ? "es" : ""} queued`
      : "Landing issued");
  };

  // Leave Swarm — a real flight command (SwarmHoldLayer visualizes the
  // resulting holding pattern), distinct from "Disband Swarm" above
  // (client-side fleet-grouping metadata only, see handleDisbandSwarm).
  const handleLeaveSwarm = async () => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendLeaveSwarm(selection.selectedRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    setHoldCentersByAircraft(current =>
      boundedAircraftMapSet(current, result.holdCentersByAircraft, COMMAND_TRACE_CACHE_MAX));
    selection.clearSelection();
    mapNotice.show("Leave Swarm issued");
  };

  // Reform — changes the selection's live formation shape in place (see
  // useBackendTelemetryEngine.js#sendReform's own comment on why this never
  // interrupts the active route). Selection is deliberately NOT cleared
  // afterward (unlike Leave Swarm/RTB/dispatch actions above) — reforming
  // doesn't end anything the operator was doing with this selection, so
  // there's no reason to force them to re-select it for a follow-up action.
  const handleReform = async (formationModeId) => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendReform(selection.selectedRef.current, formationModeId);
    mapNotice.show(result?.ok === false ? result.error : `Reform issued — ${formationModeId.replaceAll("_", " ")}`);
  };

  // Join Swarm — JoinSwarmModal'in secilen HEDEF ucaginin id'sini alir;
  // GERCEK hedef mission'i (engine.sendJoinSwarm icinde missionOwnerRef
  // uzerinden) o ucagin O ANKI mission'indan cozer, bu component sadece
  // "hangi ucak" secimini toplar.
  const handleConfirmJoinSwarm = async (targetAircraftId) => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendJoinSwarm(selection.selectedRef.current, targetAircraftId);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    setJoinSwarmOpen(false);
    selection.clearSelection();
    mapNotice.show("Join Swarm issued");
  };

  const handleCircularLoiter = async (radiusMeters) => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendLoiter({ mode: "CIRCULAR", radiusMeters }, selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    mapNotice.show(`Circular loiter updated · ${Math.round(radiusMeters)} m radius`);
  };

  // From the double-click "Loiter Here" menu — an explicit center anywhere
  // on the map (not the selected aircraft's own current position) plus a
  // user-set altitude/reference, unlike the sidebar Loiter tool's
  // handleCircularLoiter above. The backend plans the shortest path to
  // whichever point on the circle is nearest the aircraft's actual start
  // (see dispatchToBackend's entrance-point comment), rendered on the map
  // in its own color by MissionRouteLayer.jsx.
  const handleLoiterAt = async (center, { radiusMeters, altitude, altitudeReference }) => {
    if (selection.selectedRef.current.size === 0) {
      mapNotice.show("Loiter not sent: no aircraft selected.");
      return;
    }
    const result = await engine.sendLoiter(
      { mode: "CIRCULAR", radiusMeters, center, altitude, altitudeReference },
      selection.selectedRef.current, formationRef.current,
    );
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    selection.clearSelection();
    mapNotice.show(`Loiter set · ${Math.round(radiusMeters)} m radius at ${altitude} ${altitudeReference}`);
  };

  const handleFreeformLoiter = async (waypoints) => {
    if (selection.selectedRef.current.size === 0 || !waypoints || waypoints.length < 3) return;
    const result = await engine.sendLoiter({ mode: "FREEFORM", waypoints }, selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    mapNotice.show("Freeform loiter updated from saved route");
  };

  const handleStopLoiter = async () => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.stopLoiter(selection.selectedRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    mapNotice.show("Loiter stopped at current position");
  };

  // Kamerayı bir [lat,lng] noktasına kilitler — "HA Ortala" ve hedef "Haritada
  // Göster" butonlarının paylaştığı TEK yer. Actual camera math lives in
  // engine/cesiumCamera.js (shared with useCesiumViewer.js's initial framing
  // and useCameraTiltControl.js's anchored tilt) — see that module's header
  // comment for why lookAt+lookAtTransform(IDENTITY) is used instead of
  // setView, and why range is derived from the camera's CURRENT height
  // (zoom-adaptive Center/Follow) instead of a hardcoded constant.
  //
  // ÖNEMLİ: hedef nokta irtifası HER ZAMAN 0 (deniz seviyesi) VARSAYILIYORDU —
  // Türkiye geneli gerçek arazi verisi eklenmeden önce (düz EllipsoidTerrain)
  // bu zaten doğruydu. Artık dağlık bölgelerde 0 irtifa genelde arazinin
  // ALTINDA kalıyor; useCesiumViewer.js'te açık olan
  // screenSpaceCameraController.enableCollisionDetection bunu tespit edip
  // kamerayı lookAt'ın hesapladığı konumdan farklı bir yere "düzeltiyor" —
  // dışarıdan "Ortala bazen yanlış koordinata odaklanıyor/kaçırıyor" gibi
  // görünen budur. O noktadaki GERÇEK arazi yüksekliğini hedef alarak collision-
  // detection'ın lookAt sonucunu ezmesi önlenir (henüz o karonun arazi verisi
  // yüklenmemişse groundElevationMeters null döner, o durumda eski davranışa —
  // 0 — düşülür).
  const focusCameraOnPoint = (coords, options = {}) => cesiumFocusCameraOnPoint(viewer, coords, options);
  const focusCameraOnGeometry = (coordinates, options = {}) => cesiumFocusCameraOnGeometry(viewer, coordinates, options);
  // Takes the aircraft itself (not bare coords) so it can frame the point at
  // its REAL altitude — see cesiumCamera.js's focusCameraOnPoint header
  // comment for why an airborne aircraft can't just use ground height.
  const handleCenterAircraft = (ac) => focusCameraOnPoint(ac.currentCoords, { targetHeightMeters: aircraftDisplayHeight(ac, viewer) });

  // Resolves usePointerActions' hoveredShape ({kind, rawId}, tracked whether
  // or not the shape is selected/being edited — see hooks/usePointerActions.js)
  // into what GoToPointButton needs: the shape's FULL coordinate list (so its
  // "Go To" framing fits the whole shape, not just one point) plus the exact
  // same anchor point each layer already computes for that shape's own map
  // label, reused here instead of inventing a second anchor calculation.
  const hoveredShapeGeometry = useMemo(() => {
    if (!hoveredShape) return null;
    // Routes deliberately do NOT get a hover GoToPointButton (unlike zones/
    // measurements below) — a saved route's PRIMARY interaction is clicking
    // it to open RouteDetailsPanel (which already has its own explicit "Send
    // N selected UAVs to this route" action, a strictly clearer version of
    // this button's selected-aircraft shortcut). The button is a real,
    // absolutely-positioned DOM element sitting on top of the Cesium canvas
    // — while shown, ANY click landing in its small hit area is swallowed
    // before it ever reaches the canvas, so classifyEntityId/routeTool.edit
    // never runs and the panel never opens ("clicking a route just shows Go
    // to Point for one point instead of its popup").
    if (hoveredShape.kind === "route") return null;
    if (hoveredShape.kind === "zone") {
      const zone = zonesById.get(hoveredShape.rawId);
      if (!zone?.coordinates?.length) return null;
      const visiblePath = drawingVisiblePath(zone.coordinates);
      if (visiblePath.length === 0) return null;
      const valid = drawingAreaIsValid(zone.coordinates, hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules);
      const anchor = valid
        ? drawingAreaAnchor(zone.coordinates, hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules)
        : centroid(visiblePath);
      return { coordinates: zone.coordinates, anchor, label: zone.properties?.name || "Zone" };
    }
    if (hoveredShape.kind === "measurement") {
      const measurement = renderedMeasurements.find(m => m.id === hoveredShape.rawId);
      if (!measurement?.coordinates?.length) return null;
      const anchor = measurementAnchorFor(measurement, hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules);
      if (!anchor) return null;
      return { coordinates: measurement.coordinates, anchor, label: "Measurement" };
    }
    return null;
  }, [hoveredShape, zonesById, renderedMeasurements, hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules]);

  // "Takip Et" toggle — aynı id'ye tekrar basmak takibi kapatır.
  const handleToggleFollow = (aircraftId) => {
    setFollowAircraftId(current => current === aircraftId ? null : aircraftId);
  };

  const suppressBrowserContextMenu = (event) => {
    event.preventDefault();
  };

  useEffect(() => {
    const preventBrowserContextMenu = event => event.preventDefault();
    window.addEventListener("contextmenu", preventBrowserContextMenu);
    return () => window.removeEventListener("contextmenu", preventBrowserContextMenu);
  }, []);

  // Re-centers EVERY engine tick (33ms/~30Hz) — the same rate AircraftLayer.jsx
  // already moves the billboards at with no throttle, so the aircraft and the
  // camera move in lockstep. An earlier version throttled this to 1/sec, which
  // looked like a hard jump-cut every second (the camera sat still while the
  // aircraft visually drifted away, then snapped back) — matching the tick
  // rate instead turns that into a continuous, smooth chase instead of discrete
  // jumps.
  //
  // targetHeightMeters uses the aircraft's REAL altitude (not ground level) —
  // without it, an airborne aircraft's on-screen billboard drifted further
  // and further from the camera's ground-level crosshair the higher it
  // climbed, which read as "the follow camera is late/behind the plane",
  // worst right after takeoff. rangeMultiplier widens the shot as the
  // aircraft's own reported speed increases (clamped, and a no-op at
  // taxi/ground speed) so a fast climb-out/cruise phase reads as visibly
  // "keeping up" rather than holding a fixed close-in framing regardless of
  // how fast the aircraft is actually moving.
  useEffect(() => {
    if (!followAircraftId || !viewer) return;
    return engine.subscribe(() => {
      const ac = engine.acRef.current.find(a => a?.id === followAircraftId);
      if (!ac || !ac.currentCoords) { setFollowAircraftId(null); return; }
      const speedKmh = Number.isFinite(ac.speed) ? ac.speed : 0;
      const speedFactor = Math.min(1, Math.max(0,
        (speedKmh - FOLLOW_SPEED_RANGE_KMH_FLOOR) / (FOLLOW_SPEED_RANGE_KMH_CEIL - FOLLOW_SPEED_RANGE_KMH_FLOOR)));
      focusCameraOnPoint(ac.currentCoords, {
        targetHeightMeters: aircraftDisplayHeight(ac, viewer),
        rangeMultiplier: 1 + speedFactor * (FOLLOW_SPEED_RANGE_MAX_MULTIPLIER - 1),
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followAircraftId, viewer, engine]);

  const handleOpenSwapModal = (aircraftId) => {
    setSwapModalSourceId(aircraftId);
    setSwapPreviewIds(new Set([aircraftId]));
  };
  const handleCloseSwapModal = () => {
    setSwapModalSourceId(null);
    setSwapPreviewIds(new Set());
  };
  const handleSwapPreviewChange = (candidateId) => {
    if (swapModalSourceId == null) return;
    setSwapPreviewIds(candidateId == null ? new Set([swapModalSourceId]) : new Set([swapModalSourceId, candidateId]));
  };
  const handleConfirmSwap = (idA, idB) => {
    engine.swapSwarmMembership(idA, idB);
    handleCloseSwapModal();
  };

  useEffect(() => {
    const clockTimer = setInterval(() => setClock(new Date()), UI_CONFIG.hudClockTickMs);
    return () => clearInterval(clockTimer);
  }, []);

  const selCount    = selection.selectedIds.size;
  const movingCount = acs.filter(a => a.moving).length;
  const rtbCount    = acs.filter(a => a.rtb).length;
  const alertCount  = acs.filter(a => a.geofenceAlert || a.collisionAlert).length;
  const singleAc    = selCount === 1 ? acs.find(a => a.selected) : null;
  const singleAcId  = singleAc?.id ?? null;
  const activeSwarmGroups = useMemo(
    () => buildSwarmGroups(acs, new Set(), swarmNames),
    [acs, swarmNames],
  );
  const activeSwarmIds = new Set(activeSwarmGroups.map(group => group.swarmId));
  const selectedSwarmIds = new Set(acs.flatMap(aircraft => (
    aircraft.swarmId != null && selection.selectedIds.has(aircraft.id) ? [aircraft.swarmId] : []
  )));
  const showSwarmMonitor = activeSwarmIds.size > 0 || selCount > 0;
  const rightSidebarWidth = rightSidebarCollapsed ? 38 : 282;
  const inspectedAircraftId = unitPopups[unitPopups.length - 1]?.subjectId ?? null;
  const openSwarmIds = new Set(swarmPopups.map(popup => popup.subjectId));
  const previousSingleAcIdRef = useRef(singleAcId);

  const activeSwarmSignature = activeSwarmGroups.map(group => group.swarmId).join(",");
  useEffect(() => {
    const currentSwarmIds = new Set(activeSwarmSignature.split(",").filter(Boolean).map(Number));
    setSwarmPopups(current => {
      const next = current.filter(popup => currentSwarmIds.has(popup.subjectId));
      return next.length === current.length ? current : next;
    });
  }, [activeSwarmSignature]);

  useEffect(() => {
    const selectionChanged = previousSingleAcIdRef.current !== singleAcId;
    previousSingleAcIdRef.current = singleAcId;
    if (!selectionChanged) return;
    setUnitPopups(current => {
      if (singleAcId != null) return focusInspectionPopup(current, { subjectId: singleAcId, pinned: false });
      const pinned = current.filter(popup => popup.pinned);
      return pinned.length === current.length ? current : pinned;
    });
  }, [singleAcId]);

  return (
    <div
      className={`gcs-root ${selCount > 0 ? "has-command-bar" : ""} ${showSwarmMonitor ? "has-right-panel" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${rightSidebarCollapsed ? "right-sidebar-collapsed" : ""} density-${hudConfig.density} accent-${hudConfig.accent} palette-${hudConfig.colorPalette} ${gcsClass}`}
      onContextMenu={suppressBrowserContextMenu}
    >

      <FormationBar
        selectedIds={selection.selectedIds}
        singleAc={singleAc}
        activeFormation={formation}
        onFormationChange={handleFormationChange}
        onRTB={handleRTB}
        onEditRoute={handleOpenEditRoute}
        onHold={handleHold}
        onClear={selection.clearSelection}
        onDisbandSwarm={handleDisbandSwarm}
        onOpenSwarmCreate={() => setSwarmCreateOpen(true)}
        diveEnabled={diveEnabled}
        onToggleDive={handleToggleDive}
        onOpenImmediateDive={() => setImmediateDiveOpen(true)}
        onLeaveSwarm={handleLeaveSwarm}
        onOpenJoinSwarm={() => setJoinSwarmOpen(true)}
        onReform={handleReform}
        showHint={hudConfig.showCommandHint}
        commandCapabilities={engine.commandCapabilities}
        missionCeilingMsl={missionCeilingMsl}
        onMissionCeilingChange={setMissionCeilingMsl}
      />

      <SidePanel
        acs={acs}
        swarmNames={swarmNames}
        missions={missions}
        timeline={timeline}
        selCount={selCount}
        movingCount={movingCount}
        alertCount={alertCount}
        onOpenReport={blackbox.open}
        onSelectMany={selection.selectMany}
        alertLogRef={engine.alertLogRef}
        groundOpsLogRef={engine.groundOpsLogRef}
        wsStatus={engine.wsStatus}
        telemetryUrl={engine.telemetryUrl}
        mavlinkSupport={engine.mavlinkSupport}
        commandCapabilities={engine.commandCapabilities}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(c => !c)}
        onSaveDrawings={fileIO.save}
        onLoadDrawings={fileIO.triggerLoad}
        onSaveFleet={fleetFileIO.save}
        onLoadFleet={fleetFileIO.triggerLoad}
        onImportAircraftJSON={fleetFileIO.triggerAircraftImport}
        onDownloadAircraftTemplate={fleetFileIO.downloadAircraftImportTemplate}
        selectTool={selectTool}
        zoneTool={zoneTool}
        routeTool={routeTool}
        targetTool={targetTool}
        gcsTool={gcsTool}
        measureTool={measureTool}
        taxiTool={taxiTool}
        takeoffTool={takeoffTool}
        climbTool={climbTool}
        landingTool={landingTool}
        markerTool={{ items: markers, remove: drawingStore.remove }}
        fleetStore={fleetStore}
        fleetValidation={fleetValidation}
        fleetHistory={combinedHistory}
        onCreateAircraft={openNewAircraftConfig}
        onEditAircraft={openEditAircraftConfig}
        onEditGcs={editGcsFromFleet}
        onEditZoneFleet={editZoneFromFleet}
        onCreateGcsFleet={toggleGcsDrawFromFleet}
        onCreateStartZoneFleet={createStartZoneFromFleet}
        pinFleetHub={pinFleetHub}
        onOpenSwarmCreate={() => setSwarmCreateOpen(true)}
        onInspectSwarm={inspectSwarm}
        onSelectAircraft={selection.selectAircraft}
        selectedIds={selection.selectedIds}
        onToggleAircraftSelection={selection.toggleAircraft}
        onBulkUpdateFleet={bulkUpdateFleet}
        onBulkDeleteFleet={bulkDeleteFleet}
        onAllocateAircraftSystemIds={allocateAircraftSystemIds}
        safetyRules={fleetStore.safetyRules}
        onSafetyRulesChange={fleetStore.updateSafetyRules}
        expanderOpen={expanderOpen}
        onToggleExpander={() => {
          setMissionTimelineOpen(false);
          setExpanderOpen(open => !open);
        }}
        centerOfMassRef={engine.centerOfMassRef}
        hudConfig={hudConfig}
        onHudConfigChange={setHudConfig}
        layerVisibility={layerVisibility}
        onLayerVisibilityChange={(nextVisibility) => setHudConfig(prev => ({ ...prev, layerVisibility: nextVisibility }))}
        onApplyLayerPreset={(nextVisibility) => setHudConfig(prev => ({ ...prev, layerVisibility: nextVisibility }))}
        snapToGeometry={snapToGeometry}
        onSnapToGeometryChange={(value) => setHudConfig(prev => ({ ...prev, snapToGeometry: value }))}
        routePreflightById={routePreflightById}
        onGoToLocation={focusCameraOnGeometry}
        onSendRouteToSelection={routeTool.sendToSelection}
        onStartCircularLoiter={handleCircularLoiter}
        onStartFreeformLoiter={handleFreeformLoiter}
        onStopLoiter={handleStopLoiter}
      />

      {showSwarmMonitor && (
        <aside className={`side-panel-right ${rightSidebarCollapsed ? "side-panel-right--collapsed" : ""}`}>
          <div className="side-panel-right__header">
            {!rightSidebarCollapsed && (
              <div className="side-panel-right__heading">
                <span className="side-panel-right__title">Swarm Monitor</span>
                <span className="side-panel-right__selection">
                  {selCount > 0
                    ? `${selectedSwarmIds.size} swarm${selectedSwarmIds.size === 1 ? "" : "s"} / ${selCount} unit${selCount === 1 ? "" : "s"} selected`
                    : `${activeSwarmIds.size} active swarm${activeSwarmIds.size === 1 ? "" : "s"}`}
                </span>
              </div>
            )}
            <div className="side-panel-right__actions">
              {!rightSidebarCollapsed && selCount > 0 && (
                <button className="side-panel-right__close" onClick={selection.clearSelection} title="Clear Selection">
                  <Icon name="close" size={12}/>
                </button>
              )}
              <SidebarCollapseButton
                direction={rightSidebarCollapsed ? "left" : "right"}
                label={rightSidebarCollapsed ? "Expand Swarm Monitor" : "Collapse Swarm Monitor"}
                onClick={() => setRightSidebarCollapsed(current => !current)}
              />
            </div>
          </div>
          {!rightSidebarCollapsed && (
            <div className="side-panel-right__body">
              <SwarmRosterPanel
                aircraft={acs}
                selectedIds={selection.selectedIds}
                inspectedAircraftId={inspectedAircraftId}
                swarmNames={swarmNames}
                onInspectAircraft={inspectAircraft}
                onToggleGroupSelection={selection.toggleMany}
              />
            </div>
          )}
          {rightSidebarCollapsed && (
            <div className="side-panel-right__rail" aria-label="Swarm popup launchers">
              {activeSwarmGroups.map(group => {
                const summary = summarizeSwarm(group.members);
                const color = getSwarmColor(group.swarmId);
                return (
                  <button
                    key={group.id}
                    type="button"
                    className={`side-panel-right__swarm-launch ${openSwarmIds.has(group.swarmId) ? "is-open" : ""} ${summary.alerts > 0 ? "has-alert" : ""}`}
                    style={{ "--swarm-color": color }}
                    onClick={() => inspectSwarm(group.swarmId)}
                    title={`${group.label} · ${group.members.length} units${summary.alerts ? ` · ${summary.alerts} alerts` : ""}`}
                    aria-label={`Open ${group.label} details`}
                  >
                    <Icon name="plane-send" size={14}/>
                    <span>{group.members.length}</span>
                  </button>
                );
              })}
            </div>
          )}
          {/* Same footer pattern as SidePanel.jsx's HUD CFG button (identical
              side-panel__footer/category-btn classes, so styling/dimensions
              match exactly) — pinned below the scrollable body, always
              reachable regardless of scroll position, mirroring the left
              sidebar's footer. Rendered in BOTH expanded and collapsed states
              (icon-only when collapsed, same as HUD CFG's own collapsed
              treatment — see .side-panel-right--collapsed .side-panel__footer
              in index.css) — the camera toggle shouldn't disappear just
              because the Swarm Monitor panel is collapsed. */}
          <div className="side-panel__footer">
            <button
              className={`category-btn ${cameraFeedVisible ? "active" : ""}`}
              onClick={() => setCameraFeedVisible(v => !v)}
              title="UAV Camera"
            >
              <Icon name="camera" size={12}/>
              {!rightSidebarCollapsed && <span className="category-btn__label">UAV CAMERA</span>}
            </button>
          </div>
        </aside>
      )}

      {swarmPopups.map((popup, index) => {
        const group = activeSwarmGroups.find(candidate => candidate.swarmId === popup.subjectId);
        if (!group) return null;
        const swarmEntity = fleetStore.entities.find(
          entity => entity.type === "swarm" && parseFleetNumericId(entity.id) === group.swarmId,
        ) ?? null;
        return (
          <SidebarPopup
            key={`swarm-${popup.subjectId}`}
            title={<span><Icon name="plane-send" size={11}/> {group.label} Operations</span>}
            onClose={() => setSwarmPopups(current => current.filter(item => item.subjectId !== popup.subjectId))}
            pinned={popup.pinned}
            onTogglePin={() => setSwarmPopups(current => toggleInspectionPin(current, popup.subjectId))}
            onFocus={() => setSwarmPopups(current => focusInspectionPopup(current, popup))}
            sidebarWidth={showSwarmMonitor ? rightSidebarWidth : 0}
            topOffset={52}
            stackIndex={popup.slot}
            zIndexBoost={200 + index}
            isActive={index === swarmPopups.length - 1}
            width={440}
            anchorSide="right"
          >
            <SwarmDetailsPanel
              group={group}
              selectedIds={selection.selectedIds}
              inspectedAircraftId={inspectedAircraftId}
              onInspectAircraft={inspectAircraft}
              onToggleSelection={() => selection.toggleMany(group.members.map(unit => unit.id))}
              swarmEntity={swarmEntity}
              onRename={(name) => {
                if (swarmEntity) fleetStore.update(swarmEntity.id, { properties: { name } });
              }}
              onSetLeader={(aircraftId, backup) => {
                if (swarmEntity) engine.setSwarmLeader(swarmEntity.id, aircraftId, backup);
              }}
              onSave={(properties) => {
                if (swarmEntity) fleetStore.update(swarmEntity.id, { properties });
              }}
              gcsStations={gcsTool.items}
              startZones={renderedZones.filter(zone => zoneKindOf(zone) === ZONE_KIND.GROUND_START)}
              conflicts={swarmEntity ? (fleetValidation.conflictsBySubjectId[swarmEntity.id] ?? []) : []}
              onRemoveMember={(aircraftId) => engine.disbandSwarm([aircraftId])}
              onDisbandAll={(aircraftIds) => engine.disbandSwarm(aircraftIds)}
            />
          </SidebarPopup>
        );
      })}

      {unitPopups.map((popup, index) => {
        const popupAircraft = acs.find(aircraft => aircraft.id === popup.subjectId);
        if (!popupAircraft) return null;
        return (
          <SidebarPopup
            key={popup.subjectId}
            title={<span><Icon name="plane-send" size={11}/> {popupAircraft.name} Telemetry</span>}
            onClose={() => setUnitPopups(current => current.filter(item => item.subjectId !== popup.subjectId))}
            pinned={popup.pinned}
            onTogglePin={() => setUnitPopups(current => toggleInspectionPin(current, popup.subjectId))}
            onFocus={() => setUnitPopups(current => focusInspectionPopup(current, popup))}
            sidebarWidth={showSwarmMonitor ? rightSidebarWidth : 0}
            topOffset={52}
            stackIndex={swarmPopups.length + popup.slot}
            zIndexBoost={400 + index}
            isActive={index === unitPopups.length - 1}
            width={340}
            anchorSide="right"
          >
            <UnitDetailsPanel
              displayData={[{ ...popupAircraft, selected: true }]}
              missions={missions}
              targets={targetTool.items}
              markers={markers}
              weatherRef={engine.weatherRef}
              onCenterAircraft={handleCenterAircraft}
              onOpenSwapModal={handleOpenSwapModal}
              followAircraftId={followAircraftId}
              onToggleFollow={handleToggleFollow}
              viewer={viewer}
              barometer={effectiveBarometer}
              datumMode={hudConfig.datumMode}
            />
          </SidebarPopup>
        );
      })}

      <div className={`map-container ${mainView === "CAMERA" ? "map-container--mini" : ""}`}>
        <div ref={mapDivRef} className="cesium-mount"/>

        {viewer && (
          <>
            <MapLasso
              viewer={viewer}
              onTargetRef={onTargetRef}
              onBoxSelectRef={onBoxSelectRef}
              onAircraftClickRef={onAircraftClickRef}
              onAirportClickRef={onAirportClickRef}
              onSelectTargetRef={onSelectTargetRef}
              onSelectZoneRef={onSelectZoneRef}
              onSelectRouteRef={onSelectRouteRef}
              onSelectMeasurementRef={onSelectMeasurementRef}
              onSelectGcsRef={onSelectGcsRef}
              onMeasurementContextRef={onMeasurementContextRef}
              onCancelToolRef={onCancelToolRef}
              onOpenContextMenuRef={onOpenContextMenuRef}
              onTargetHoverRef={onTargetHoverRef}
              onMarkerHoverRef={onMarkerHoverRef}
              onShapeHoverRef={onShapeHoverRef}
              acRef={engine.acRef}
              targets={visibleTargets}
              markers={visibleMarkers}
              zones={visibleZones}
              routes={visibleRoutes}
              gcs={gcsTool.items}
              setGcsClass={setGcsClass}
              mode={interactionMode}
              editHandleActivityRef={editHandleActivityRef}
              pinpointActiveRef={pinpoint.activeRef}
            />

            <PinpointCaptureLayer
              viewer={viewer}
              active={pinpoint.active}
              label={pinpoint.label}
              onPick={pinpoint.resolve}
              onCancel={pinpoint.cancel}
              activityRef={editHandleActivityRef}
            />

            <ZoneDrawLayer
              viewer={viewer}
              zones={renderedZones}
              active={zoneTool.active}
              activeKind={zoneTool.pendingKind}
              onFinish={zoneTool.onFinish}
              onCancel={zoneTool.onCancel}
              visible={layerVisibility.zones}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              onInvalid={mapNotice.show}
              geometryMode={hudConfig.drawingGeometryMode}
              enforceBoundaryRules={hudConfig.enforceDrawingBoundaryRules}
              datumMode={hudConfig.datumMode}
              showElevation={hudConfig.showPointElevation}
              lineThickness={hudConfig.lineThickness}
            />
            <RouteDrawLayer
              viewer={viewer}
              routes={renderedRoutes}
              active={routeTool.active}
              onFinish={routeTool.onFinish}
              onCancel={routeTool.onCancel}
              visible={layerVisibility.routes}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              datumMode={hudConfig.datumMode}
              showElevation={hudConfig.showPointElevation}
              colorPalette={hudConfig.colorPalette}
              lineThickness={hudConfig.lineThickness}
            />
            <MissionRouteLayer
              viewer={viewer}
              engine={engine}
              visible={layerVisibility.routes}
              routes={hasLocalTelemetry ? null : synchronizedMissionRoutes}
              colorPalette={hudConfig.colorPalette}
              lineThickness={hudConfig.lineThickness}
            />
            <RouteDrawLayer
              viewer={viewer}
              routes={renderedTaxiRoutes}
              active={taxiTool.active}
              onFinish={taxiTool.onFinish}
              onCancel={onCancelTaxiDraw}
              visible={layerVisibility.routes}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              datumMode={hudConfig.datumMode}
              showElevation={hudConfig.showPointElevation}
              colorPalette={hudConfig.colorPalette}
              lineThickness={hudConfig.lineThickness}
              color={commandTypeStyleFor(hudConfig.colorPalette).TAXI.color}
              label={commandTypeStyleFor(hudConfig.colorPalette).TAXI.label}
            />
            <RouteDrawLayer
              viewer={viewer}
              routes={renderedTakeoffRoutes}
              active={takeoffTool.active}
              onFinish={takeoffTool.onFinish}
              onCancel={onCancelTakeoffDraw}
              visible={layerVisibility.routes}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              datumMode={hudConfig.datumMode}
              showElevation={hudConfig.showPointElevation}
              colorPalette={hudConfig.colorPalette}
              lineThickness={hudConfig.lineThickness}
              color={commandTypeStyleFor(hudConfig.colorPalette).TAKEOFF.color}
              label={commandTypeStyleFor(hudConfig.colorPalette).TAKEOFF.label}
            />
            <RouteDrawLayer
              viewer={viewer}
              routes={renderedClimbRoutes}
              active={climbTool.active}
              onFinish={climbTool.onFinish}
              onCancel={onCancelClimbDraw}
              visible={layerVisibility.routes}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              datumMode={hudConfig.datumMode}
              showElevation={hudConfig.showPointElevation}
              colorPalette={hudConfig.colorPalette}
              lineThickness={hudConfig.lineThickness}
              color={commandTypeStyleFor(hudConfig.colorPalette).CLIMB.color}
              label={commandTypeStyleFor(hudConfig.colorPalette).CLIMB.label}
            />
            <RouteDrawLayer
              viewer={viewer}
              routes={renderedLandingRoutes}
              active={landingTool.active}
              onFinish={landingTool.onFinish}
              onCancel={onCancelLandingDraw}
              visible={layerVisibility.routes}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              datumMode={hudConfig.datumMode}
              showElevation={hudConfig.showPointElevation}
              colorPalette={hudConfig.colorPalette}
              lineThickness={hudConfig.lineThickness}
              color={commandTypeStyleFor(hudConfig.colorPalette).LANDING.color}
              label={commandTypeStyleFor(hudConfig.colorPalette).LANDING.label}
            />
            <TargetLayer
              viewer={viewer}
              targets={targetTool.items}
              active={targetTool.active}
              onMapClick={targetTool.onMapClick}
              onCancel={targetTool.onCancel}
              visible={layerVisibility.targets}
              showLabels={layerVisibility.labels}
            />
            <GcsLayer
              viewer={viewer}
              stations={gcsTool.items}
              active={gcsTool.active}
              onMapClick={gcsTool.onMapClick}
              onCancel={gcsTool.onCancel}
              visible={layerVisibility.gcs}
              showLabels={layerVisibility.labels}
              showCoverage={layerVisibility.gcsCoverage}
              wsStatus={engine.wsStatus}
              selectedGcsId={gcsTool.editing?.id ?? null}
              conflictSeverityById={fleetValidation.severityBySubjectId}
            />
            <FleetConflictLayer
              viewer={viewer}
              conflicts={fleetValidation.conflicts}
              fleetEntities={fleetStore.entities}
              aircraft={acs}
              zones={renderedZones}
              visible={layerVisibility.fleetConflicts}
            />
            <MeasureLayer
              viewer={viewer}
              measurements={renderedMeasurements}
              active={measureTool.active}
              mode={measureTool.mode}
              onFinish={measureTool.onFinish}
              onCancel={measureTool.onCancel}
              visible={layerVisibility.measurements}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              geometryMode={hudConfig.drawingGeometryMode}
              enforceBoundaryRules={hudConfig.enforceDrawingBoundaryRules}
              onInvalid={mapNotice.show}
              colorPalette={hudConfig.colorPalette}
              lineThickness={hudConfig.lineThickness}
              datumMode={hudConfig.datumMode}
              showElevation={hudConfig.showPointElevation}
            />

            <MarkerLayer viewer={viewer} markers={markers} visible={layerVisibility.markers} showLabels={layerVisibility.labels}/>

            <AirportLayer
              viewer={viewer}
              visible={layerVisibility.airports}
              showLabels={layerVisibility.labels}
              selectedAirportId={selectedAirportId}
              onSelectAirport={setSelectedAirportId}
              regionFilter={hudConfig.airportRegionFilter}
              customAreasById={zonesById}
              maxZoomLevel={airportMaxZoomLevel}
              sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
            />

            <AirspaceLayer viewer={viewer} visible={layerVisibility.airspaces}/>
            <GraticuleLayer
              viewer={viewer}
              visible={layerVisibility.coordinateGrid}
              showLabels={layerVisibility.coordinateGridLabels}
            />

            <DrawingEditHandlesLayer
              viewer={viewer}
              route={layerVisibility.routes ? activeRouteEdit?.review.current ?? null : null}
              zone={layerVisibility.zones ? zoneReview.current : null}
              measurement={layerVisibility.measurements ? measureReview.current : null}
              onUpdateRoute={(id, coordinates, options) => activeRouteEdit?.review.applyPatch(id, { coordinates }, options)}
              onUpdateZone={(id, coordinates, options) => zoneReview.applyPatch(id, { coordinates }, options)}
              onUpdateMeasurement={(id, coordinates, options) => measureReview.applyPatch(id, { coordinates }, options)}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              activityRef={editHandleActivityRef}
              pinpointTarget={pinpoint.target}
              pinpointActiveRef={pinpoint.activeRef}
              onResolvePinpoint={pinpoint.resolve}
              onInvalidZone={mapNotice.show}
              geometryMode={hudConfig.drawingGeometryMode}
              enforceBoundaryRules={hudConfig.enforceDrawingBoundaryRules}
              onGoToPoint={focusCameraOnPoint}
              selectedCount={selCount}
              commandEnabled={engine.commandCapabilities.target}
              commandUnavailableReason={engine.commandCapabilities.reason}
              onCommandPoint={handleSendSelectedToTarget}
              colorPalette={hudConfig.colorPalette}
              lineThickness={hudConfig.lineThickness}
            />

            <AircraftLayer
              viewer={viewer}
              engine={engine}
              selection={selection}
              swapPreviewIds={swapPreviewIds}
              showTrails={layerVisibility.trails}
              showRouteGuidance={layerVisibility.routeGuidance}
              showClusters={layerVisibility.aircraftClusters}
              clusterConfig={hudConfig.clustering}
            />

            <DivePredictionLayer viewer={viewer} engine={engine} selection={selection} enabled={diveEnabled}/>
            <DiveTrajectoryLayer viewer={viewer} trajectoriesByAircraft={diveTrajectoriesByAircraft}/>
            <SwarmHoldLayer viewer={viewer} holdCentersByAircraft={holdCentersByAircraft}/>

            <SwarmCentroidLayer viewer={viewer} engine={engine} selection={selection} visible={layerVisibility.swarmCentroids}/>

            <FleetTrailLayer viewer={viewer} engine={engine} visible={layerVisibility.fleetTrails}/>

            <TargetPingLayer viewer={viewer} coord={targetCoord} show={movingCount > 0}/>

            <TargetGoToButton
              viewer={viewer}
              targets={visibleTargets}
              markers={visibleMarkers}
              hoveredTargetId={hoveredTargetId}
              hoveredMarkerId={hoveredMarkerId}
              hasSelection={selCount > 0}
              commandEnabled={engine.commandCapabilities.target}
              unavailableReason={engine.commandCapabilities.reason}
              onFocus={focusCameraOnPoint}
              onCommand={handleSendSelectedToTarget}
            />

            <GoToPointButton
              viewer={viewer}
              handle={hoveredShapeGeometry ? { coordinate: hoveredShapeGeometry.anchor, label: hoveredShapeGeometry.label } : null}
              onGoTo={() => hoveredShapeGeometry && focusCameraOnGeometry(hoveredShapeGeometry.coordinates)}
              selectedCount={selCount}
              commandEnabled={engine.commandCapabilities.target}
              commandUnavailableReason={engine.commandCapabilities.reason}
              onCommandPoint={handleSendSelectedToTarget}
            />
          </>
        )}

        <MapCommandPanel
          contextMenu={contextMenu}
          onCloseContextMenu={() => setContextMenu(null)}
          onGoToPoint={(latlng) => onTargetRef.current(latlng)}
          measureContextMenu={measureContextMenu}
          onCloseMeasureContextMenu={() => setMeasureContextMenu(null)}
          onDeleteMeasurement={drawingStore.remove}
          hasSelection={selCount > 0}
          drawingStore={drawingStore}
          onEditTarget={targetTool.edit}
          onDrawPolygonZone={() => {
            zoneTool.toggleDraw();
            mapNotice.show("No-fly zone drawing active - add corners, then click the first point or Close Zone.");
          }}
          onCreateLoiter={handleLoiterAt}
        />

        {hudConfig.showSwarmSummary && <SwarmSummary acs={acs} swarmNames={swarmNames}/>}
        {hudConfig.showMapOrientationHud && <MapOrientationHud viewer={viewer}/>}
      </div>

      {swarmCreateOpen && (
        <SwarmCreateModal
          selectedAircraft={acs.filter(a => selection.selectedIds.has(a.id))}
          onConfirm={handleConfirmSwarmCreate}
          onClose={() => setSwarmCreateOpen(false)}
        />
      )}

      {immediateDiveOpen && (
        <ImmediateDiveConfirmModal
          selectedAircraft={acs.filter(a => selection.selectedIds.has(a.id))}
          onConfirm={handleConfirmImmediateDive}
          onClose={() => setImmediateDiveOpen(false)}
        />
      )}

      {climbPendingPoints && (() => {
        const climbAffectedAircraft = acs.filter(a => selection.selectedIds.has(a.id));
        // Bkz. ClimbAltitudeModal.jsx'in dosya basi yorumu — SADECE goruntulenir/
        // hesaplanir, operator DUZENLEYEMEZ. Lider (dispatchToBackend'in
        // selected[0]'i ile AYNI konvansiyon) altitudeMslFt'si (feet) MSL
        // metreye cevrilir; bilinmiyorsa (henuz hic telemetri gelmemis) null
        // kalir, modal bunu "Unknown" gosterip onayi devre disi birakir.
        const leaderAltitudeMslFt = climbAffectedAircraft[0]?.altitudeMslFt;
        const currentAltitudeM = Number.isFinite(leaderAltitudeMslFt) ? leaderAltitudeMslFt / 3.280839895 : null;
        return (
          <ClimbAltitudeModal
            points={climbPendingPoints}
            selectedAircraft={climbAffectedAircraft}
            currentAltitudeM={currentAltitudeM}
            onConfirm={handleConfirmClimb}
            onClose={() => { clearScheduledDrawRequest(); setClimbPendingPoints(null); }}
          />
        );
      })()}

      {takeoffPendingPoints && (
        <TakeoffBehaviorModal
          points={takeoffPendingPoints}
          selectedAircraft={acs.filter(a => selection.selectedIds.has(a.id))}
          options={engine.postTakeoffBehaviors}
          onConfirm={handleConfirmTakeoff}
          onClose={() => { clearScheduledDrawRequest(); setTakeoffPendingPoints(null); }}
        />
      )}

      {landingPendingPoints && (
        <LandingBehaviorModal
          points={landingPendingPoints}
          selectedAircraft={acs.filter(a => selection.selectedIds.has(a.id))}
          onConfirm={handleConfirmLanding}
          onClose={() => { clearScheduledDrawRequest(); setLandingPendingPoints(null); }}
        />
      )}

      {joinSwarmOpen && (() => {
        const joiningAircraft = acs.filter(a => selection.selectedIds.has(a.id));
        const joiningSwarmIds = new Set(joiningAircraft.map(a => a.swarmId).filter(id => id != null));
        const candidates = acs.filter(a => a.moving && a.swarmId != null && !joiningSwarmIds.has(a.swarmId));
        return (
          <JoinSwarmModal
            selectedAircraft={joiningAircraft}
            candidates={candidates}
            onConfirm={handleConfirmJoinSwarm}
            onClose={() => setJoinSwarmOpen(false)}
          />
        );
      })()}

      <div className="bottom-bar">
        <div className="bottom-bar__item bottom-bar__item--live">
          <div className="bottom-bar__live-dot"/> LIVE
        </div>
        <div className="bottom-bar__item">TIME: <span>{clock.toLocaleTimeString("en-GB", { hour12: false })}</span></div>
        <div
          className={`bottom-bar__item ${operationalSync.status === "OPEN" ? "" : "bottom-bar__item--warning"}`}
          title={operationalSync.lastError ?? "Backend-authoritative fleet, route, mission, command, simulation, and trail synchronization"}
        >
          SYNC: <span>{operationalSync.status} · r{operationalSync.revision}</span>
        </div>
        <div className={`bottom-bar__item ${rtbCount > 0 ? "bottom-bar__item--warning" : ""}`}>
          RTB: <span style={{color:rtbCount>0?"#f5a623":undefined}}>{rtbCount}</span>
        </div>
        {mouseCoord && (
          <div className="bottom-bar__item">
            CURSOR: <span>{mouseCoord[0].toFixed(5)}, {mouseCoord[1].toFixed(5)}</span>
          </div>
        )}
        {mouseCoord && (
          <div className="bottom-bar__item">
            {hudConfig.datumMode === DATUM_DISPLAY_MODE.WGS84
              ? "GROUND WGS84 h"
              : hudConfig.datumMode === DATUM_DISPLAY_MODE.EGM96
                ? "GROUND MSL (EGM96)"
                : "GROUND EGM96 / WGS84"}: <span>{cursorAltitudeText}</span>
          </div>
        )}
        <div className="bottom-bar__item" title="WGS84 horizontal/ECEF; operator heights use EGM96 mean sea level">
          DATUM: <span>{verticalDatum.ready ? (hudConfig.datumMode === DATUM_DISPLAY_MODE.COMBINED ? "WGS84 + EGM96" : hudConfig.datumMode) : "CALIBRATING"}</span>
        </div>
        {snapToGeometry && (
          <div className="bottom-bar__item">
            SNAP: <span>ON</span>
          </div>
        )}
        {/* The MAP MODE control itself lives in the HUD CFG sidebar (SidePanel.jsx
            HudConfigOverlay "Map Source" section) alongside the other display-mode
            pills (Altitude Datum, Barometer) — this bar keeps only the read-only
            status readouts below. */}
        {/* Only surfaced when NOT the best-fidelity local tile set (see
            engine/cesiumProviders.js's probe chain) — the operator should
            know when they're looking at degraded imagery instead of that
            only ever going to the browser console. */}
        {mapSource.imagery && mapSource.imagery !== "local" && (
          <div className="bottom-bar__item bottom-bar__item--warning" title={
            mapSource.imagery === "online"
              ? "No local map tiles found — showing live online satellite imagery instead."
              : mapSource.imagery === "online-unavailable"
                ? "Online map mode was requested but no network-reachable satellite source was found — showing the bundled offline basemap instead."
                : "No local map tiles and no network reachable — showing the low-resolution bundled offline basemap."
          }>
            MAP SRC: <span>{
              mapSource.imagery === "online" ? "ONLINE (no local tiles)"
                : mapSource.imagery === "online-unavailable" ? "ONLINE REQUESTED — UNREACHABLE"
                : "OFFLINE (bundled, low-res)"
            }</span>
          </div>
        )}
        {mapSource.terrain && (
          <div
            className={`bottom-bar__item ${mapSource.terrain.global?.realElevation ? "" : "bottom-bar__item--warning"}`}
            title={mapSource.terrain.global?.realElevation
              ? `${mapSource.terrain.global.label}; ${mapSource.terrain.regional?.label ?? "no regional override"}`
              : "Real global terrain is unavailable. The ellipsoid is used only to render the globe; elevation is not reported as terrain."}
          >
            TERRAIN: <span>{mapSource.terrain.global?.realElevation
              ? `${mapSource.terrain.global.delivery} GLOBAL${mapSource.terrain.regional?.availability === "CONFIGURED" ? " + REGIONAL" : ""}`
              : "UNAVAILABLE"}</span>
          </div>
        )}
        {/* Cesium's rendering is always GPU-accelerated when a real GPU is
            available — there's no separate "use CPU" mode to opt into. This
            only surfaces the DEGRADED case (see engine/gpuCapabilities.js):
            the browser silently fell back to a software rasterizer, which
            reads as generic map slowness with no obvious cause otherwise.
            Silent (no bottom-bar item at all) in the normal case — a real
            GPU renderer name isn't operationally actionable the way a
            software-fallback warning is. */}
        {gpuCapabilities && (gpuCapabilities.isSoftware || !gpuCapabilities.available) && (
          <div className="bottom-bar__item bottom-bar__item--warning" title={
            gpuCapabilities.isSoftware
              ? `Rendering on a software fallback (${gpuCapabilities.renderer}), not real GPU hardware — map performance will be degraded regardless of scene complexity.`
              : "No WebGL context could be created — the map cannot use GPU rendering at all on this browser/machine."
          }>
            GPU: <span>{gpuCapabilities.isSoftware ? "SOFTWARE RENDERING" : "UNAVAILABLE"}</span>
          </div>
        )}
        {(() => {
          // Active-drawing hints stay visible regardless of the HUD CFG toggle
          // (they're functional guidance, not decorative chrome) — only the
          // idle SELECT/pan hint respects "Bottom Bar Hint" visibility.
          const isDrawHint = ["DRAW_ZONE", "DRAW_ROUTE", "DRAW_TARGET", "DRAW_GCS", "DRAW_MEASURE"].includes(interactionMode);
          if (!isDrawHint && !hudConfig.showBottomHint) return null;
          const hint = interactionMode === "DRAW_ZONE"
            ? "ZONE DRAWING: Click to add corners | First point or CLOSE ZONE: Finish | BACKSPACE: Undo | ESC: Cancel"
            : interactionMode === "DRAW_ROUTE"
            ? "ROUTE DRAWING: Click to add a waypoint · Double-click to finish · ESC: Cancel"
            : interactionMode === "DRAW_TARGET"
            ? "ADD TARGET: Click a point on the map · ESC: Cancel"
            : interactionMode === "DRAW_GCS"
            ? "ADD GCS: Click a point on the map · ESC: Cancel"
            : interactionMode === "DRAW_MEASURE"
            ? measureMode === "CIRCLE"
              ? "RULER (CIRCLE): Click the center, then the edge · ESC: Cancel"
              : measureMode === "AREA"
              ? "RULER (AREA): Click to add a point · Click the first point or double-click to close · ESC: Cancel"
              : "RULER (LINEAR): Click to add a point · Double-click to finish · ESC: Cancel"
            : interactionMode === "SELECT"
            ? "LEFT-CLICK: Select │ LEFT-HOLD + DRAG: Box-Select │ MIDDLE-CLICK: Send to Point │ MIDDLE DOUBLE-CLICK: Menu │ RIGHT-CLICK: Cancel Selection/Aircraft"
            : "MIDDLE-HOLD + DRAG: Pan Map │ MIDDLE-CLICK: Send to Point │ MIDDLE DOUBLE-CLICK: Menu │ TO SELECT: open the \"Select\" tool";
          return <div className="bottom-bar__hint">{hint}</div>;
        })()}

      </div>

      {expanderOpen && (
        <ExpanderPanel
          acs={acs}
          timeline={timeline}
          onOpenFullTimeline={() => {
            setExpanderOpen(false);
            setMissionTimelineOpen(true);
          }}
          onClose={() => setExpanderOpen(false)}
        />
      )}

      <MissionTimelineView
        open={missionTimelineOpen}
        aircraft={acs}
        timeline={timeline}
        selectedIds={selection.selectedIds}
        commandCapabilities={engine.commandCapabilities}
        missionConstraints={missionConstraints}
        targets={targetTool.items}
        markers={markers}
        routes={routeTool.items}
        taxiRoutes={taxiTool.items}
        takeoffRoutes={takeoffTool.items}
        climbRoutes={climbTool.items}
        onDispatchCommand={handleTimelineDispatch}
        onRequestPathDraw={handleRequestPathDraw}
        onRequestMapTarget={targetTool.toggleDraw}
        onClose={() => setMissionTimelineOpen(false)}
      />

      {targetTool.editing && (
        <TargetDetailsPanel
          target={targetTool.editing}
          onSave={targetTool.save}
          onDelete={targetTool.remove}
          onClose={targetTool.closeEditing}
          onGoTo={() => focusCameraOnPoint(targetTool.editing.coordinates)}
          selectedAircraftCount={selCount}
          commandEnabled={engine.commandCapabilities.target}
          commandUnavailableReason={engine.commandCapabilities.reason}
          onSendSelected={coordinate => handleSendSelectedToTarget(coordinate, "GOTO_TARGET")}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          datumMode={hudConfig.datumMode}
        />
      )}

      {gcsTool.editing && (
        <GcsDetailsPanel
          gcs={gcsTool.editing}
          acs={acs}
          swarms={fleetStore.entities.filter(entity => entity.type === "swarm")}
          conflicts={fleetValidation.conflictsBySubjectId[gcsTool.editing.id] ?? []}
          onSave={gcsTool.save}
          onDelete={gcsTool.remove}
          onClose={gcsTool.closeEditing}
          onGoTo={() => focusCameraOnPoint(gcsTool.editing.position)}
          onRequestReposition={(gcsId) => pinpoint.request(
            (latlng) => gcsTool.save(gcsId, { position: latlng }),
            "GCS position",
          )}
          pinpointActiveRef={pinpoint.activeRef}
          onAssignAircraft={(aircraftId, gcsId) => engine.assignAircraftToGcs(aircraftId, gcsId)}
          onAssignSwarm={(swarmId, gcsId) => engine.assignSwarmToGcs(swarmId, gcsId)}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          wide={gcsEditFromFleet}
        />
      )}

      {editingAircraftConfig && (
        <AircraftConfigPanel
          entity={editingAircraftConfig}
          gcsStations={gcsTool.items}
          startZones={renderedZones.filter(zone => zoneKindOf(zone) === ZONE_KIND.GROUND_START)}
          swarms={fleetStore.entities.filter(e => e.type === "swarm").map(e => ({ ...e, numericId: parseFleetNumericId(e.id) }))}
          existingAircraft={fleetStore.entities.filter(entity => entity.type === "aircraft")}
          conflicts={fleetValidation.conflictsBySubjectId[editingAircraftConfig.id] ?? []}
          onSave={saveAircraftConfig}
          onDelete={deleteAircraftConfig}
          onClose={() => setEditingAircraftConfigId(null)}
          onGoTo={() => editingAircraftConfig.position && focusCameraOnPoint(editingAircraftConfig.position)}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          wide
        />
      )}

      {(() => {
        // activeRouteEdit (above) resolves which of the 5 tool instances is
        // being edited — see selectRouteForEdit above. Only one is ever
        // non-null at a time.
        const active = activeRouteEdit;
        if (!active) return null;
        return (
          <RouteDetailsPanel
            route={active.review.current}
            onSave={active.review.applyPatch}
            onDelete={(id) => deleteReviewed(active.kind, active.tool.remove, active.tool.closeEditing, id)}
            onClose={() => closeReviewedEditor(active.kind, active.review, active.tool.closeEditing)}
            selCount={selCount}
            onSendToSelection={active.tool.sendToSelection}
            onRequestPinpoint={pinpoint.request}
            pinpointActiveRef={pinpoint.activeRef}
            onCenterPoint={focusCameraOnPoint}
            onCenterGeometry={focusCameraOnGeometry}
            commandEnabled={engine.commandCapabilities.target}
            onCommandPoint={handleSendSelectedToTarget}
            preflight={active.kind === "route" ? (routePreflightById[active.review.current.id] ?? null) : null}
            reviewMode={hudConfig.editReviewMode}
            canUndo={active.review.canUndo}
            canRedo={active.review.canRedo}
            onUndo={active.review.undo}
            onRedo={active.review.redo}
            sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
            datumMode={hudConfig.datumMode}
            pinpointCameraMode={hudConfig.pinpointCameraMode}
            viewer={viewer}
            showElevation={hudConfig.showPointElevation}
          />
        );
      })()}

      {editingMissionRoute && (
        <MissionRouteEditPanel
          mission={editingMissionRoute}
          onApply={handleApplyMissionRoute}
          onClose={() => setEditingMissionRoute(null)}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
        />
      )}

      {zoneTool.editing && (
        <ZoneDetailsPanel
          zone={zoneReview.current}
          onSave={zoneReview.applyPatch}
          onDelete={(id) => deleteReviewed("zone", zoneTool.remove, zoneTool.closeEditing, id)}
          onClose={() => closeReviewedEditor("zone", zoneReview, zoneTool.closeEditing)}
          onRequestPinpoint={pinpoint.request}
          pinpointActiveRef={pinpoint.activeRef}
          onCenterPoint={focusCameraOnPoint}
          onCenterGeometry={focusCameraOnGeometry}
          selectedCount={selCount}
          commandEnabled={engine.commandCapabilities.target}
          onCommandPoint={handleSendSelectedToTarget}
          reviewMode={hudConfig.editReviewMode}
          canUndo={zoneReview.canUndo}
          canRedo={zoneReview.canRedo}
          onUndo={zoneReview.undo}
          onRedo={zoneReview.redo}
          onValidationError={mapNotice.show}
          acs={acs}
          swarmEntities={fleetStore.entities.filter(entity => entity.type === "swarm")}
          conflicts={fleetValidation.conflictsBySubjectId[zoneReview.current.id] ?? []}
          onAssignAircraft={(aircraftId, zoneId) => engine.assignAircraftToStartZone(aircraftId, zoneId)}
          onAssignSwarm={(swarmId, zoneId) => engine.assignSwarmToStartZone(swarmId, zoneId)}
          onAutoPlace={(pattern) => autoPlaceStartZone(zoneReview.current.id, pattern)}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          datumMode={hudConfig.datumMode}
          wide={zoneEditFromFleet}
          geometryMode={hudConfig.drawingGeometryMode}
          enforceBoundaryRules={hudConfig.enforceDrawingBoundaryRules}
          pinpointCameraMode={hudConfig.pinpointCameraMode}
          viewer={viewer}
          showElevation={hudConfig.showPointElevation}
        />
      )}

      {measureTool.editing && (
        <MeasurementDetailsPanel
          measurement={measureReview.current}
          onSave={measureReview.applyPatch}
          onDelete={(id) => deleteReviewed("measurement", measureTool.remove, measureTool.closeEditing, id)}
          onClose={() => closeReviewedEditor("measurement", measureReview, measureTool.closeEditing)}
          onRequestPinpoint={pinpoint.request}
          pinpointActiveRef={pinpoint.activeRef}
          onCenterPoint={focusCameraOnPoint}
          onCenterGeometry={focusCameraOnGeometry}
          selectedCount={selCount}
          commandEnabled={engine.commandCapabilities.target}
          onCommandPoint={handleSendSelectedToTarget}
          reviewMode={hudConfig.editReviewMode}
          canUndo={measureReview.canUndo}
          canRedo={measureReview.canRedo}
          onUndo={measureReview.undo}
          onRedo={measureReview.redo}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          datumMode={hudConfig.datumMode}
          geometryMode={hudConfig.drawingGeometryMode}
          enforceBoundaryRules={hudConfig.enforceDrawingBoundaryRules}
          pinpointCameraMode={hudConfig.pinpointCameraMode}
          viewer={viewer}
          showElevation={hudConfig.showPointElevation}
        />
      )}

      {pendingReview && (
        <EditComparisonModal
          kind={pendingReview.kind}
          original={pendingReview.session.original}
          next={pendingReview.session.current}
          onApply={() => {
            pendingReview.session.applyAndCommit();
            pendingReview.closeEditing();
            setPendingReview(null);
          }}
          onDiscard={() => {
            pendingReview.session.discard();
            pendingReview.closeEditing();
            setPendingReview(null);
          }}
          onKeepEditing={() => setPendingReview(null)}
        />
      )}

      {blackbox.show && (
        <BlackboxReport
          log={blackbox.log}
          onClose={blackbox.close}
          onDownload={blackbox.download}
        />
      )}

      {swapModalSourceId != null && (() => {
        const sourceAc = acs.find(a => a.id === swapModalSourceId);
        if (!sourceAc) return null;
        const candidates = acs.filter(a => a.swarmId != null && a.swarmId !== sourceAc.swarmId);
        return (
          <SwarmSwapModal
            sourceAc={sourceAc}
            candidates={candidates}
            onPreviewChange={handleSwapPreviewChange}
            onConfirm={handleConfirmSwap}
            onClose={handleCloseSwapModal}
          />
        );
      })()}

      <CameraFeed
        displayData={acs}
        big={mainView === "CAMERA"}
        onSwap={() => setMainView(v => v === "CAMERA" ? "MAP" : "CAMERA")}
        visible={cameraFeedVisible}
        onVisibleChange={setCameraFeedVisible}
      />

      <input
        type="file" accept=".json,application/json" ref={fileIO.fileInputRef}
        style={{ display:"none" }} onChange={fileIO.handleFileChange}
      />
      <input
        type="file" accept=".json,application/json" ref={fleetFileIO.fileInputRef}
        style={{ display:"none" }} onChange={fleetFileIO.handleFileChange}
      />
      <input
        type="file" accept=".json,application/json" ref={fleetFileIO.aircraftFileInputRef}
        style={{ display:"none" }} onChange={fleetFileIO.handleAircraftFileChange}
      />

      {fileIO.loadError && (
        <div className="error-toast">
          <span className="error-toast__msg"><Icon name="warning" size={13}/> {fileIO.loadError}</span>
          <button className="error-toast__close" onClick={fileIO.clearError}>CLOSE</button>
        </div>
      )}

      {fleetFileIO.loadError && (
        <div className="error-toast">
          <span className="error-toast__msg"><Icon name="warning" size={13}/> {fleetFileIO.loadError}</span>
          <button className="error-toast__close" onClick={fleetFileIO.clearError}>CLOSE</button>
        </div>
      )}

      {fleetFileIO.lastImport && (
        <div className="error-toast error-toast--info">
          <span className="error-toast__msg">
            {fleetFileIO.lastImport.message}
          </span>
          <button className="error-toast__close" onClick={fleetFileIO.clearLastImport}>CLOSE</button>
        </div>
      )}

      {fleetFileIO.aircraftImportError && (
        <div className="error-toast">
          <span className="error-toast__msg"><Icon name="warning" size={13}/> {fleetFileIO.aircraftImportError}</span>
          <button className="error-toast__close" onClick={fleetFileIO.clearAircraftImportError}>CLOSE</button>
        </div>
      )}

      {fleetFileIO.lastAircraftImport && (
        <div className="error-toast error-toast--info">
          <span className="error-toast__msg">
            Imported {fleetFileIO.lastAircraftImport.importedCount} aircraft from {fleetFileIO.lastAircraftImport.fileName}
          </span>
          <button className="error-toast__close" onClick={fleetFileIO.clearLastAircraftImport}>CLOSE</button>
        </div>
      )}

      {mapNotice.message && (
        <div className="error-toast error-toast--info">
          <span className="error-toast__msg">ℹ {mapNotice.message}</span>
          <button className="error-toast__close" onClick={mapNotice.clear}>CLOSE</button>
        </div>
      )}
    </div>
  );
}
