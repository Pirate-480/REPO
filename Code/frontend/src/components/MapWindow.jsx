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
import { focusColumbusPoint, fitColumbusGeometry } from "../engine/columbusCamera.js";
import Icon from "./icons/Icon.jsx";

import { useBackendTelemetryEngine } from "../hooks/useBackendTelemetryEngine.js";
import { useFleetAwareEngine, parseFleetNumericId } from "../hooks/useFleetAwareEngine.js";
import { useSelection } from "../hooks/useSelection.js";
import { fetchGroundAircraft, fetchGroundInfrastructure, fetchSimulationState, resetSimulation, prefetchPoint, stageGroundAircraft, updateGroundStagingZone } from "@proxy/backendMissionClient.js";
import { useThrottledSnapshot } from "../hooks/useThrottledSnapshot.js";
import { useDrawingStore } from "../hooks/useDrawingStore.js";
import { useFleetStore } from "../hooks/useFleetStore.js";
import { useBackendSwarmRegistry } from "../hooks/useBackendSwarmRegistry.js";
import { useMapInteractions } from "../hooks/useMapInteractions.js";
import { useCesiumViewer } from "../hooks/useCesiumViewer.js";
import { useCesiumFramePerformance } from "../hooks/useCesiumFramePerformance.js";
import { useRuntimeMemoryDiagnostics } from "../hooks/useRuntimeMemoryDiagnostics.js";
import { useInteractionMode } from "../hooks/useInteractionMode.js";
import { useNotice } from "../hooks/useNotice.js";
import { useZoneTool } from "../hooks/useZoneTool.js";
import { useRouteTool } from "../hooks/useRouteTool.js";
import { useGroundPhaseTool } from "../hooks/useGroundPhaseTool.js";
import { useTaxiNodePickTool } from "../hooks/useTaxiNodePickTool.js";
import { useRunwayPickTool } from "../hooks/useRunwayPickTool.js";
import { useMapPointPickTool } from "../hooks/useMapPointPickTool.js";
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
// useMissionTimeline.js was intentionally removed with the Mission
// History/Replay feature (see components/MissionHistoryPanel.jsx's deletion);
// the "full timeline" view below is now backend-authoritative command state,
// not client-side retained history.
import { useOperationalSync } from "../hooks/useOperationalSync.js";
import { collectSnapCandidates } from "../engine/snapGeometry.js";
import { drawingAreaAnchor, drawingAreaIsValid, drawingVisiblePath } from "../engine/drawingGeometry.js";
import { centroid } from "../engine/geometry.js";
import { analyzeRoutePreflightWithTerrain } from "../engine/routePreflight.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { DEFAULT_LAYER_VISIBILITY, loadHudConfig, saveHudConfig } from "../config/hudConfig.js";
import {
  DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
  DEFAULT_CHECKPOINT_MODE,
} from "../config/missionConstraints.js";
import { UI_CONFIG } from "../config/index.js";
import { operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { summarizeSwarm } from "../engine/swarmGroups.js";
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
import BlackboxReport from "./BlackboxReport.jsx";
import AircraftLayer  from "./AircraftLayer.jsx";
import MapLasso       from "./MapLasso.jsx";
import ZoneDrawLayer  from "./ZoneDrawLayer.jsx";
import RouteDrawLayer from "./RouteDrawLayer.jsx";
import MissionRouteLayer from "./MissionRouteLayer.jsx";
import GroundOperationRouteLayer from "./GroundOperationRouteLayer.jsx";
import TargetLayer    from "./TargetLayer.jsx";
import GcsLayer        from "./GcsLayer.jsx";
import GroundInfrastructureLayer from "./GroundInfrastructureLayer.jsx";
import GroundNodePickLayer from "./GroundNodePickLayer.jsx";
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
import TargetGoToButton from "./TargetGoToButton.jsx";
import GoToPointButton from "./GoToPointButton.jsx";
import DivePredictionLayer from "./DivePredictionLayer.jsx";
import DiveTrajectoryLayer from "./DiveTrajectoryLayer.jsx";
import ImmediateDiveConfirmModal from "./ImmediateDiveConfirmModal.jsx";
import JoinSwarmModal from "./JoinSwarmModal.jsx";
import GroundPhaseDrawLayer from "./GroundPhaseDrawLayer.jsx";
import ClimbAltitudeModal from "./ClimbAltitudeModal.jsx";
import RouteConfirmModal from "./RouteConfirmModal.jsx";
import TaxiRoutePickConfirmModal from "./TaxiRoutePickConfirmModal.jsx";
import RunwayPickConfirmModal from "./RunwayPickConfirmModal.jsx";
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

// Projects the operational-sync channel's "runtime.aircraft" domain (see
// services/operationalSyncClient.js) into the SAME plain live-aircraft shape
// hooks/useBackendTelemetryEngine.js's own acRef entries have (id,
// currentCoords, trail, altitude, heading, speed, moving...), deliberately
// WITHOUT any Fleet-configured overlay (name/tailNumber/swarmId/
// assignedGcsId/selected) — that overlay is engine/fleetReconciliation.js's
// job (applyFleetOverlay/tagUnconfigured), applied uniformly to every live
// aircraft regardless of which live source it came from. This output feeds
// useFleetAwareEngine as an ADDITIONAL live-aircraft input (merged with this
// client's own `rawEngine.acRef.current`, own entries winning on id
// collision) rather than driving a separate, competing `acs` — see that
// hook's own header comment for why a separate pipeline used to silently
// clobber freshly-imported/configured Fleet aircraft.
function projectSynchronizedAircraft(sharedAircraft, sharedTrails) {
  return (sharedAircraft ?? []).map(aircraft => {
    const altitudeFt = Number(aircraft.altitudeMslM) * 3.28084;
    return {
      id: aircraft.id,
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
      missionId: aircraft.missionId,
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
  // TODO(merge): proto's own file toggled between useBackendTelemetryEngine
  // and useTelemetrySocket via an env var (BACKEND_ENGINE_ACTIVE); the mock
  // engine (hooks/useTelemetrySocket.js) was deleted along with Mission
  // History/Replay (see components/MissionHistoryPanel.jsx), so this always
  // uses the backend engine now — there is no other engine left to toggle to.
  const rawEngine = useBackendTelemetryEngine(
    true,
    fleetStore,
    drawingStore.drawingsRef,
    missionConstraints,
  );
  // The operational-sync channel's own live-aircraft domain (see
  // projectSynchronizedAircraft's header comment) — computed here, BEFORE
  // useFleetAwareEngine, so it can be fed into that hook's own reconciliation
  // as an additional live-aircraft input instead of driving a separate
  // `acs` pipeline that could race with/overwrite it.
  const synchronizedAircraft = useMemo(
    () => projectSynchronizedAircraft(operationalSync.state?.aircraft, operationalSync.state?.trails),
    [operationalSync.state?.aircraft, operationalSync.state?.trails],
  );
  // Wraps the raw telemetry engine with the Fleet-configured-aircraft merge
  // (see hooks/useFleetAwareEngine.js) and real local swarm operations —
  // every existing consumer below keeps reading `engine.acRef`/`engine.subscribe`
  // exactly as before; only the aircraft array's CONTENTS change (configured
  // aircraft appear alongside live telemetry — this client's own AND the
  // operational-sync channel's — reconciled by system id).
  const engine = useFleetAwareEngine(rawEngine, fleetStore, synchronizedAircraft);
  const backendSwarmRegistry = useBackendSwarmRegistry(fleetStore);
  const selection = useSelection(engine.acRef);

  // UI-intent prefetch: warms the backend's tile/terrain cache around a
  // newly-selected aircraft's position before any real command is issued —
  // fire-and-forget, purely a latency win for the /plan call that may follow
  // (see kinematik/uav_adapter.py#prefetch_point's own header comment).
  // Backend-only; the mock engine has no planner to warm.
  useEffect(() => {    const firstId = [...selection.selectedIds][0];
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
  // `acs` always derives from the one reconciled engine pipeline (fleetStore
  // configured aircraft + this client's own live telemetry + the
  // operational-sync channel's live aircraft, all merged by
  // useFleetAwareEngine/mergeFleetAircraft) — never a separate projection
  // that could race with/overwrite it. See useFleetAwareEngine.js's header
  // comment for the bug this replaced.
  const acs = localSnapshot.acs;
  const missions = localSnapshot.missions.length > 0 ? localSnapshot.missions : synchronizedMissions;
  // See useStableFilteredList.js — stable across unrelated store mutations
  // (a different drawing type/record changing, including every ~30Hz commit
  // from a route/zone/measurement being drag-edited elsewhere), not just
  // across the original telemetry-tick flicker this used to only guard against.
  const markers = useStableFilteredList(drawingStore.drawings, isMarker);

  const [targetCoord, setTargetCoord] = useState(null);
  const [groundSites, setGroundSites] = useState([]);
  const [groundOperationStatus, setGroundOperationStatus] = useState({ aircraft: [], runways: [], staging_zones: [], history: [] });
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
    backendSwarmRegistry.swarms.map(record => [record.swarm_id, record.name]),
  ), [backendSwarmRegistry.swarms]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [rightSidebarCollapsed, setRightSidebarCollapsed] = useState(false);
  // HUD CFG (SidePanel footer) — display density/accent theme + optional-
  // panel visibility + alert severity filter. Density/accent apply as
  // modifier classes on .gcs-root (see index.css); the rest are read
  // directly where they're consumed below.
  const [hudConfig, setHudConfig] = useState(loadHudConfig);
  useEffect(() => saveHudConfig(hudConfig), [hudConfig]);
  // MAP | CAMERA toggle and the camera-feed panel were removed along with
  // components/CameraFeed.jsx (see its deletion in commit 5498d9db
  // "finalize Columbus 2.5D operations").
  const [expanderOpen, setExpanderOpen] = useState(false);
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
  const appliedPurgeGenerationRef = useRef(0);
  useEffect(() => {
    let disposed = false;
    fetchGroundInfrastructure()
      .then(result => { if (!disposed) setGroundSites(result.sites ?? []); })
      .catch(() => { if (!disposed) setGroundSites([]); });
    return () => { disposed = true; };
  }, []);
  useEffect(() => {
    let disposed = false;
    let timer = null;
    const refresh = async () => {
      try {
        const result = await fetchGroundAircraft();
        if (!disposed) {
          engine.syncGroundAircraftStates(result.aircraft ?? []);
          setGroundOperationStatus({
            aircraft: result.aircraft ?? [],
            runways: result.runways ?? [],
            staging_zones: result.staging_zones ?? [],
            history: result.history ?? [],
          });
        }
      } catch {
        // Keep the last valid ground frame during a short backend interruption.
      }
      if (!disposed) timer = window.setTimeout(refresh, 250);
    };
    refresh();
    return () => { disposed = true; if (timer) window.clearTimeout(timer); };
  }, [engine.syncGroundAircraftStates]);

  useEffect(() => {
    let disposed = false;
    let timer = null;
    const refresh = async () => {
      try {
        const state = await fetchSimulationState();
        if (!disposed) {
          if (Number(state.purge_generation) > appliedPurgeGenerationRef.current) {
            appliedPurgeGenerationRef.current = Number(state.purge_generation);
            fleetStore.clear(); drawingStore.clear(); selection.clearSelection();
            window.localStorage.removeItem("uav-gcs.timeline-height");
          }
          engine.syncSimulationState?.(state);
        }
      } catch { /* Preserve the last authoritative twin frame while reconnecting. */ }
      if (!disposed) timer = window.setTimeout(refresh, 350);
    };
    refresh();
    return () => { disposed = true; if (timer) window.clearTimeout(timer); };
  }, [engine.syncSimulationState, fleetStore, drawingStore, selection]);

  const handleResetSimulation = async () => {
    if (!window.confirm("Reset Simulation will remove all simulated UAVs, swarms, routes, commands and local fleet data. Static airport/runway infrastructure is kept. Continue?")) return;
    try {
      await resetSimulation();
      fleetStore.clear();
      drawingStore.clear();
      selection.clearSelection();
      window.localStorage.removeItem("uav-gcs.timeline-height");
      mapNotice.show("Simulation reset complete. Static airport infrastructure retained.");
      window.setTimeout(() => window.location.reload(), 250);
    } catch (error) {
      mapNotice.show(`Simulation reset failed: ${error.message}`);
    }
  };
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
  // Taxi/Takeoff/Climb — one-shot draw+dispatch commands (bkz.
  // useGroundPhaseTool.js/GroundPhaseDrawLayer.jsx'in dosya basi yorumu).
  // Climb tek basina dispatch etmez — onPathReady, cizilen path'i
  // climbPendingPoints'e koyup ClimbAltitudeModal'i acar; asil sendClimb
  // cagrisi o modalin onaylanmasinda olur (bkz. handleConfirmClimb).
  const [climbPendingPoints, setClimbPendingPoints] = useState(null);
  const taxiTool = useGroundPhaseTool({
    phase: "TAXI", interactionMode, toggle, setInteractionMode,
    selection, formationRef, notify: mapNotice.show,
    dispatch: (points, selectedIds, formationMode) => engine.sendTaxi(points, selectedIds, formationMode, missionConstraints),
    confirmRequired: true,
  });
  const takeoffTool = useGroundPhaseTool({
    phase: "TAKEOFF", maxPoints: 2, interactionMode, toggle, setInteractionMode,
    selection, formationRef, notify: mapNotice.show,
    dispatch: (points, selectedIds, formationMode) => engine.sendTakeoff(points, selectedIds, formationMode, missionConstraints),
    confirmRequired: true,
  });
  const climbTool = useGroundPhaseTool({
    phase: "CLIMB", interactionMode, toggle, setInteractionMode,
    selection, formationRef, notify: mapNotice.show,
    onPathReady: setClimbPendingPoints,
  });
  // Timeline-scheduled TAXI/TAKEOFF map pickers (ExpanderPanel.jsx's
  // CommandEditor "Pick on Map" buttons) — target the modern /commands
  // GroundOperationsService graph, NOT taxiTool/takeoffTool above (those
  // are free-hand /plan draws with no scheduling). See
  // GroundNodePickLayer.jsx/useTaxiNodePickTool.js/useRunwayPickTool.js.
  const taxiNodePickTool = useTaxiNodePickTool({ interactionMode, setInteractionMode });
  const runwayPickTool = useRunwayPickTool({ interactionMode, setInteractionMode });
  // Timeline-scheduled GO_TO_POINT "Pick on Map" and CLIMB "Pick Heading on
  // Map" — both just need ONE map click, so both reuse the shared `pinpoint`
  // capture instance (see usePinpointCapture.js) instead of a dedicated
  // Cesium layer; CommandEditor derives the climb heading itself from the
  // picked point and the target aircraft's live position.
  const pointPickTool = useMapPointPickTool(pinpoint, "the Go To Point target");
  const climbHeadingPickTool = useMapPointPickTool(pinpoint, "the climb heading");
  // Timeline FOLLOW_ROUTE "Draw new route" — reuses the same routeTool/
  // RouteDrawLayer/RouteConfirmModal draw-then-confirm flow as the Draw
  // menu's own Route button (no second Cesium layer), and just watches
  // routeTool.items for the new route confirmPendingRoute() persists, then
  // hands its id back to CommandEditor (which already knows how to turn a
  // route id into waypoints for its FOLLOW_ROUTE dropdown). Note: exactly
  // like the ordinary Draw-menu Route flow, confirmPendingRoute() will also
  // send it to any currently-selected aircraft via the legacy engine —
  // clear the map selection first if only the Timeline command should move.
  const timelineRouteDraftRef = useRef(false);
  const timelineRouteKnownIdsRef = useRef(new Set());
  const [timelineRouteResult, setTimelineRouteResult] = useState(null);
  const startTimelineRouteDraw = useCallback(() => {
    timelineRouteDraftRef.current = true;
    timelineRouteKnownIdsRef.current = new Set(routeTool.items.map(item => item.id));
    routeTool.toggleDraw();
  }, [routeTool]);
  useEffect(() => {
    if (!timelineRouteDraftRef.current) return;
    const newRoute = routeTool.items.find(item => !timelineRouteKnownIdsRef.current.has(item.id));
    if (newRoute) {
      timelineRouteDraftRef.current = false;
      setTimelineRouteResult({ route_id: String(newRoute.id) });
    }
  }, [routeTool.items]);
  const consumeTimelineRouteResult = useCallback(() => setTimelineRouteResult(null), []);
  const timelineRouteTool = {
    active: routeTool.active || Boolean(routeTool.pendingRoute),
    start: startTimelineRouteDraw,
    result: timelineRouteResult,
    consumeResult: consumeTimelineRouteResult,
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

  const stagingCapacityFor = (zoneId) => {
    const zone = zoneTool.items.find(candidate => candidate.id === zoneId);
    if (!zone) return null;
    const configuredCapacity = Number(zone.properties?.maxAircraftCapacity);
    const staticStatus = (groundOperationStatus.staging_zones ?? []).find(item => item.staging_zone_id === zone.properties?.staticGroundStagingZoneId);
    const backendCapacity = Number(staticStatus?.capacity);
    const candidates = [configuredCapacity, backendCapacity].filter(value => Number.isFinite(value) && value > 0);
    return candidates.length ? Math.min(...candidates) : null;
  };

  const assignAircraftToStagingZone = (aircraftId, zoneId) => {
    if (zoneId) {
      const capacity = stagingCapacityFor(zoneId);
      const assignedElsewhere = acs.filter(aircraft => aircraft.assignedStartZoneId === zoneId && aircraft.id !== aircraftId).length;
      if (capacity != null && assignedElsewhere >= capacity) {
        mapNotice.show(`Staging assignment blocked: capacity ${capacity} is already occupied.`);
        return { ok: false, error: "STAGING_CAPACITY_EXCEEDED" };
      }
    }
    return engine.assignAircraftToStartZone(aircraftId, zoneId);
  };

  const assignSwarmToStagingZone = (swarmId, zoneId) => {
    const swarm = fleetStore.getById(swarmId);
    const memberIds = new Set((swarm?.properties?.memberIds ?? []).map(String));
    const members = acs.filter(aircraft => memberIds.has(String(aircraft.fleetEntityId ?? aircraft.id)) || memberIds.has(String(aircraft.id)));
    if (zoneId) {
      const capacity = stagingCapacityFor(zoneId);
      const existing = acs.filter(aircraft => aircraft.assignedStartZoneId === zoneId && !members.includes(aircraft)).length;
      if (capacity != null && existing + members.length > capacity) {
        mapNotice.show(`Swarm staging blocked: ${members.length} aircraft need parking, but only ${Math.max(0, capacity - existing)} slots remain.`);
        return { ok: false, error: "STAGING_CAPACITY_EXCEEDED" };
      }
    }
    return engine.assignSwarmToStartZone(swarmId, zoneId);
  };

  const autoPlaceStartZone = async (zoneId, requestedPattern) => {
    const zone = zoneTool.items.find(candidate => candidate.id === zoneId);
    if (!zone || zoneKindOf(zone) !== ZONE_KIND.GROUND_START) return { ok: false, reason: "START_ZONE_NOT_FOUND" };
    const assignedSwarmIds = new Set(fleetStore.entities
      .filter(entity => entity.type === "swarm" && entity.properties?.assignedStartZoneId === zoneId)
      .map(entity => parseFleetNumericId(entity.id)));
    const assignedAircraft = engine.acRef.current.filter(aircraft =>
      aircraft.assignedStartZoneId === zoneId || assignedSwarmIds.has(Number(aircraft.swarmId)));
    const separationMeters = Math.max(
      Number(zone.properties?.minAircraftSeparationMeters) || 0,
      ...assignedAircraft.map(aircraft => Number(aircraft.minSeparationMeters) || 0),
      1,
    );
    const placementPlan = planStartZonePlacement(zone.coordinates, assignedAircraft.length, {
      separationMeters,
      boundaryMarginMeters: Number(zone.properties?.boundarySafetyMarginMeters) || 0,
      pattern: requestedPattern ?? zone.properties?.placementPattern,
      geometryMode: hudConfig.drawingGeometryMode,
      enforceBoundaryRules: hudConfig.enforceDrawingBoundaryRules,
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
    mapNotice.show("Placed " + assignedAircraft.length + " aircraft in a " + placementPlan.pattern.toLowerCase() + " pattern inside " + (zone.properties?.name || zone.id) + " with " + separationMeters + " m separation. Use Apply Staging to Simulation to park them in the digital twin.");
    return { ...placementPlan, terrainSamples };
  };

  const applyStagingZoneToSimulation = async (zoneId, settings) => {
    const zone = zoneTool.items.find(candidate => candidate.id === zoneId);
    const staticGroundStagingZoneId = settings.staticGroundStagingZoneId || zone?.properties?.staticGroundStagingZoneId;
    if (!zone || !staticGroundStagingZoneId) {
      mapNotice.show("Simulation apply blocked: select a static ground staging link first.");
      return { ok: false, error: "NO_STATIC_STAGING_LINK" };
    }
    const assignedAircraft = acs.filter(aircraft => aircraft.assignedStartZoneId === zoneId);
    if (assignedAircraft.length === 0) {
      mapNotice.show("Simulation apply blocked: no aircraft are assigned to this Staging Zone.");
      return { ok: false, error: "NO_ASSIGNED_AIRCRAFT" };
    }
    try {
      await updateGroundStagingZone(staticGroundStagingZoneId, {
        linked_runway_ids: settings.linkedRunwayIds,
        default_loiter_pattern: settings.defaultLoiterPattern,
      });
      const results = await Promise.allSettled(assignedAircraft.map(aircraft => stageGroundAircraft({
        aircraft_id: String(aircraft.fleetEntityId ?? aircraft.id),
        staging_zone_id: staticGroundStagingZoneId,
      })));
      const failures = results
        .map((result, index) => result.status === "rejected" ? `${assignedAircraft[index].name || assignedAircraft[index].id}: ${result.reason?.message || "rejected"}` : null)
        .filter(Boolean);
      const status = await fetchGroundInfrastructure();
      setGroundSites(status.sites ?? []);
      if (failures.length > 0) {
        mapNotice.show(`Simulation apply partial: ${assignedAircraft.length - failures.length}/${assignedAircraft.length} parked. ${failures.join("; ")}`);
        return { ok: false, failures };
      }
      mapNotice.show(`Simulation applied: ${assignedAircraft.length} aircraft parked; no destination selected — default loiter follows takeoff.`);
      return { ok: true, staged: assignedAircraft.length };
    } catch (error) {
      mapNotice.show(`Simulation apply rejected: ${error.message}`);
      return { ok: false, error: error.message };
    }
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
      ? `Allocated ${result.updatedCount} MAVLink system ID${result.updatedCount === 1 ? "" : "s"}; ${result.unavailableCount} aircraft remain unassigned because the 1-255 range is exhausted.`
      : `Allocated ${result.updatedCount} MAVLink system ID${result.updatedCount === 1 ? "" : "s"}.`);
    return { ...result, ok: true };
  };

  // Edit Review Mode (HUD CFG → Editing) — see useDraftEditSession.js. When
  // off (default) each `.applyPatch` is a transparent passthrough to
  // xxxTool.save, i.e. today's immediate-commit behavior, byte-for-byte.
  const routeReview = useDraftEditSession(routeTool.editing, hudConfig.editReviewMode, routeTool.save);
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

  // Deleting a drawing must never route through closeReviewedEditor — a
  // panel's handleDelete calls onDelete(id) then onClose() in the same tick,
  // and onClose's closure still sees THIS render's session.hasChanges (true,
  // from edits made before the delete) since the store removal hasn't
  // re-rendered yet. That popped the "Review Changes" comparison modal for a
  // drawing that had just been deleted — there's nothing left to review or
  // apply, so it must close immediately and unconditionally instead. Also
  // clears any already-open pendingReview for this session so a delete can't
  // leave a stale modal behind either.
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
  const { viewer, mapSource } = useCesiumViewer(
    mapDivRef, hudConfig.mapMode, hudConfig.terrainRegionFilter, zonesById,
    hudConfig.zoomCeiling, hudConfig.preferRegionalTerrain,
  );
  useCesiumFramePerformance(viewer);
  useRuntimeMemoryDiagnostics(viewer, engine);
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
    setEditingRouteId: routeTool.edit,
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

  const handleDisbandSwarm = async () => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.disbandSwarm(selection.selectedRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    selection.clearSelection();
  };

  const handleConfirmSwarmCreate = async (name) => {
    if (selection.selectedRef.current.size < 2) return;
    const result = await engine.formSwarm(selection.selectedRef.current, name);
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
    setDiveTrajectoriesByAircraft(current => {
      const next = new Map(current);
      for (const [aircraftId, rows] of result.trajectoriesByAircraft ?? []) next.set(aircraftId, rows);
      return next;
    });
    mapNotice.show(`Immediate Dive issued · ${diveAngleDeg}°`);
  };

  // Climb — ikinci asama: ClimbAltitudeModal'in onayindan sonra cagrilir
  // (bkz. climbTool'un onPathReady'si, ustteki climbPendingPoints).
  const handleConfirmClimb = async (startAltitudeM, targetAltitudeM) => {
    if (!climbPendingPoints || selection.selectedRef.current.size === 0) {
      setClimbPendingPoints(null);
      return;
    }
    const points = climbPendingPoints;
    setClimbPendingPoints(null);
    const result = await engine.sendClimb(points, selection.selectedRef.current, formationRef.current, targetAltitudeM, missionConstraints);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    selection.clearSelection();
    mapNotice.show(`Climb issued · ${startAltitudeM}m → ${targetAltitudeM}m`);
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
    setHoldCentersByAircraft(current => {
      const next = new Map(current);
      for (const [aircraftId, center] of result.holdCentersByAircraft ?? []) next.set(aircraftId, center);
      return next;
    });
    selection.clearSelection();
    mapNotice.show("Leave Swarm issued");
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

  // TODO(merge): proto's version (cesiumFocusCameraOnPoint/OnGeometry, engine/
  // cesiumCamera.js) used lookAt + a real-terrain-height lookup specifically
  // to work around screenSpaceCameraController.enableCollisionDetection
  // "correcting" a 0-altitude lookAt target into the wrong spot in mountainous
  // terrain. HEAD's later Columbus-only camera work (columbusCamera.js,
  // commit 5498d9db) replaced ALL lookAt/HeadingPitchRange camera paths with
  // rectangle-based `camera.setView` operations, which target a projected
  // extent rather than a 3D eye-relative point — sidestepping that whole bug
  // class by construction rather than working around it. No call site here
  // passes cesiumFocusCameraOnPoint's options (pitch/range/heading), so
  // nothing observable is lost by dropping that param; keeping HEAD's
  // simpler, collision-immune version.
  const focusCameraOnPoint = (coords) => {
    if (!viewer) return;
    focusColumbusPoint(viewer, coords);
  };

  const focusCameraOnGeometry = (coordinates) => {
    if (!viewer) return;
    fitColumbusGeometry(viewer, coordinates);
  };

  const handleCenterAircraft = (coords) => focusCameraOnPoint(coords);

  // Resolves usePointerActions' hoveredShape ({kind, rawId}, tracked whether
  // or not the shape is selected/being edited — see hooks/usePointerActions.js)
  // into what GoToPointButton needs: the shape's FULL coordinate list (so its
  // "Go To" framing fits the whole shape, not just one point) plus the exact
  // same anchor point each layer already computes for that shape's own map
  // label, reused here instead of inventing a second anchor calculation.
  const hoveredShapeGeometry = useMemo(() => {
    if (!hoveredShape) return null;
    if (hoveredShape.kind === "route") {
      const route = renderedRoutes.find(r => r.id === hoveredShape.rawId);
      if (!route?.coordinates?.length) return null;
      return { coordinates: route.coordinates, anchor: route.coordinates[0], label: route.properties?.name || "Route" };
    }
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
  }, [hoveredShape, renderedRoutes, zonesById, renderedMeasurements, hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules]);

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
  useEffect(() => {
    if (!followAircraftId || !viewer) return;
    const recenter = () => {
      const ac = engine.acRef.current.find(a => a?.id === followAircraftId);
      if (!ac || !ac.currentCoords) { setFollowAircraftId(null); return; }
      focusCameraOnPoint(ac.currentCoords);
    };
    // BUG FIX: this used to rely SOLELY on engine.subscribe firing (a
    // telemetry/fleet-change notification) to do the first recenter. An
    // aircraft with no live telemetry yet (e.g. a freshly-imported
    // AWAITING_TELEMETRY/CONFIGURED aircraft — see
    // engine/fleetReconciliation.js) may never fire that notification at
    // all, so "Follow" would flip to its active state but the camera would
    // never actually move. Recenter once immediately on toggle-on, THEN
    // keep recentering on every engine tick for the live-motion case (the
    // comment above this effect explains why that's tick-rate, not
    // throttled).
    recenter();
    return engine.subscribe(recenter);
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
  const activeSwarmGroups = useMemo(() => {
    const aircraftByFleetId = new Map(acs.map(aircraft => [String(aircraft.fleetEntityId ?? aircraft.id), aircraft]));
    return backendSwarmRegistry.swarms.map(record => ({
      id: record.swarm_id,
      swarmId: record.swarm_id,
      label: record.name,
      record,
      members: record.member_ids.map(memberId => aircraftByFleetId.get(String(memberId))).filter(Boolean),
    }));
  }, [acs, backendSwarmRegistry.swarms]);
  const activeSwarmIds = new Set(activeSwarmGroups.map(group => group.swarmId));
  const selectedFleetMemberIds = new Set(acs.filter(aircraft => selection.selectedIds.has(aircraft.id)).map(aircraft => String(aircraft.fleetEntityId ?? aircraft.id)));
  const selectedSwarmIds = new Set(backendSwarmRegistry.swarms
    .filter(record => record.member_ids.some(memberId => selectedFleetMemberIds.has(String(memberId))))
    .map(record => record.swarm_id));
  const showSwarmMonitor = activeSwarmIds.size > 0 || selCount > 0;
  const rightSidebarWidth = rightSidebarCollapsed ? 38 : 282;
  const inspectedAircraftId = unitPopups[unitPopups.length - 1]?.subjectId ?? null;
  const openSwarmIds = new Set(swarmPopups.map(popup => popup.subjectId));
  const previousSingleAcIdRef = useRef(singleAcId);

  const activeSwarmSignature = activeSwarmGroups.map(group => group.swarmId).join(",");
  useEffect(() => {
    const currentSwarmIds = new Set(activeSwarmSignature.split(",").filter(Boolean));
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
      className={`gcs-root ${selCount > 0 ? "has-command-bar" : ""} ${showSwarmMonitor ? "has-right-panel" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${rightSidebarCollapsed ? "right-sidebar-collapsed" : ""} density-${hudConfig.density} accent-${hudConfig.accent} ${gcsClass}`}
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
        showHint={hudConfig.showCommandHint}
        commandCapabilities={engine.commandCapabilities}
        missionCeilingMsl={missionCeilingMsl}
        onMissionCeilingChange={setMissionCeilingMsl}
      />

      <SidePanel
        acs={acs}
        missions={missions}
        selCount={selCount}
        movingCount={movingCount}
        alertCount={alertCount}
        onOpenReport={blackbox.open}
        onSelectMany={selection.selectMany}
        alertLogRef={engine.alertLogRef}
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
        markerTool={{ items: markers, remove: drawingStore.remove }}
        fleetStore={fleetStore}
        fleetValidation={fleetValidation}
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
        onToggleExpander={() => setExpanderOpen(open => !open)}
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
                authoritativeGroups={activeSwarmGroups}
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
        </aside>
      )}

      {swarmPopups.map((popup, index) => {
        const group = activeSwarmGroups.find(candidate => candidate.swarmId === popup.subjectId);
        if (!group) return null;
        const swarmEntity = fleetStore.entities.find(
          entity => entity.type === "swarm" && entity.properties?.backendSwarmId === group.swarmId,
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
              onRename={async (name) => {
                if (!swarmEntity) return;
                const result = await engine.updateSwarmRecord(swarmEntity.id, { name });
                if (result?.ok === false) mapNotice.show(result.error);
              }}
              onSetLeader={async (aircraftId, backup) => {
                if (!swarmEntity) return;
                const result = await engine.setSwarmLeader(swarmEntity.id, aircraftId, backup);
                if (result?.ok === false) mapNotice.show(result.error);
              }}
              onSave={async (properties) => {
                if (!swarmEntity) return;
                const result = await engine.updateSwarmRecord(swarmEntity.id, properties);
                if (result?.ok === false) { mapNotice.show(result.error); return; }
                // GCS/staging are currently UI configuration metadata; all operational
                // swarm identity, membership, name and formation remain backend-owned.
                fleetStore.update(swarmEntity.id, { properties });
              }}
              gcsStations={gcsTool.items}
              startZones={renderedZones.filter(zone => zoneKindOf(zone) === ZONE_KIND.GROUND_START)}
              conflicts={swarmEntity ? (fleetValidation.conflictsBySubjectId[swarmEntity.id] ?? []) : []}
              onRemoveMember={async (aircraftId) => { const result = await engine.removeSwarmMember(aircraftId); if (result?.ok === false) mapNotice.show(result.error); }}
              onDisbandAll={async (aircraftIds) => { const result = await engine.disbandSwarm(aircraftIds); if (result?.ok === false) mapNotice.show(result.error); }}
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

      <div className="map-container">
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
            />
            <GroundInfrastructureLayer
              viewer={viewer}
              sites={groundSites}
              visible={taxiNodePickTool.active || runwayPickTool.active}
              showLabels={layerVisibility.labels}
            />
            <GroundNodePickLayer
              viewer={viewer}
              sites={groundSites}
              mode={taxiNodePickTool.active ? "TAXI_NODE" : runwayPickTool.active ? "RUNWAY" : null}
              airportId={taxiNodePickTool.context?.airportId}
              pickedNodeIds={taxiNodePickTool.pickedNodeIds}
              destinationCandidateIds={taxiNodePickTool.context?.destinationCandidateIds}
              selectableRunwayIds={runwayPickTool.context?.selectableRunwayIds}
              onTaxiNodeClick={taxiNodePickTool.onNodeClick}
              onRunwayClick={runwayPickTool.onRunwayClick}
              onUndo={taxiNodePickTool.undoLast}
              onFinishPicking={taxiNodePickTool.finishPicking}
              onCancel={taxiNodePickTool.active ? taxiNodePickTool.cancel : runwayPickTool.cancel}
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
              initialPoints={routeTool.resumePoints}
            />
            <MissionRouteLayer
              viewer={viewer}
              engine={engine}
              visible={layerVisibility.routes}
              synchronizedRoutes={synchronizedMissionRoutes}
            />
            <GroundOperationRouteLayer
              viewer={viewer}
              aircraft={groundOperationStatus.aircraft}
              visible={layerVisibility.routes}
            />
            <GroundPhaseDrawLayer
              viewer={viewer}
              phase="TAXI"
              active={taxiTool.active}
              onFinish={taxiTool.onFinish}
              onCancel={taxiTool.onCancel}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              initialPoints={taxiTool.resumePoints}
            />
            <GroundPhaseDrawLayer
              viewer={viewer}
              phase="TAKEOFF"
              maxPoints={takeoffTool.maxPoints}
              active={takeoffTool.active}
              onFinish={takeoffTool.onFinish}
              onCancel={takeoffTool.onCancel}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              initialPoints={takeoffTool.resumePoints}
            />
            <GroundPhaseDrawLayer
              viewer={viewer}
              phase="CLIMB"
              active={climbTool.active}
              onFinish={climbTool.onFinish}
              onCancel={climbTool.onCancel}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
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
              onFinish={(kind, coordinates, properties) => {
                // The live ruler preview remains visible while drawing even
                // when the Measurements layer is hidden. Make the completed
                // measurement visible before committing it so it cannot look
                // like it disappeared after the final double-click.
                setHudConfig(prev => ({
                  ...prev,
                  layerVisibility: { ...DEFAULT_LAYER_VISIBILITY, ...prev.layerVisibility, measurements: true },
                }));
                measureTool.onFinish(kind, coordinates, properties);
              }}
              onCancel={measureTool.onCancel}
              visible={layerVisibility.measurements}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              geometryMode={hudConfig.drawingGeometryMode}
              enforceBoundaryRules={hudConfig.enforceDrawingBoundaryRules}
              onInvalid={mapNotice.show}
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
              route={layerVisibility.routes ? routeReview.current : null}
              zone={layerVisibility.zones ? zoneReview.current : null}
              measurement={layerVisibility.measurements ? measureReview.current : null}
              onUpdateRoute={(id, coordinates, options) => routeReview.applyPatch(id, { coordinates }, options)}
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
            />

            <AircraftLayer
              viewer={viewer}
              engine={engine}
              selection={selection}
              swapPreviewIds={swapPreviewIds}
              showTrails={layerVisibility.trails}
              showRouteGuidance={layerVisibility.routeGuidance}
              showClusters={layerVisibility.aircraftClusters}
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

      {climbPendingPoints && (
        <ClimbAltitudeModal
          points={climbPendingPoints}
          selectedAircraft={acs.filter(a => selection.selectedIds.has(a.id))}
          onConfirm={handleConfirmClimb}
          onClose={() => setClimbPendingPoints(null)}
        />
      )}

      {routeTool.pendingRoute && (
        <RouteConfirmModal
          title="CONFIRM ROUTE"
          waypoints={routeTool.pendingRoute}
          selectedAircraft={[...selection.selectedRef.current]}
          onConfirm={routeTool.confirmPendingRoute}
          onContinueEditing={routeTool.continueEditingPendingRoute}
        />
      )}

      {taxiTool.pendingPath && (
        <RouteConfirmModal
          title="CONFIRM TAXI ROUTE"
          waypoints={taxiTool.pendingPath}
          selectedAircraft={[...selection.selectedRef.current]}
          onConfirm={taxiTool.confirmPendingPath}
          onContinueEditing={taxiTool.continueEditingPendingPath}
        />
      )}

      {takeoffTool.pendingPath && (
        <RouteConfirmModal
          title="CONFIRM TAKEOFF"
          waypoints={takeoffTool.pendingPath}
          selectedAircraft={[...selection.selectedRef.current]}
          onConfirm={takeoffTool.confirmPendingPath}
          onContinueEditing={takeoffTool.continueEditingPendingPath}
        />
      )}

      {taxiNodePickTool.pendingSelection && (
        <TaxiRoutePickConfirmModal
          destinationNodeId={taxiNodePickTool.pendingSelection.destination_node_id}
          waypointNodeIds={taxiNodePickTool.pendingSelection.waypoint_node_ids}
          isValidDestination={
            !taxiNodePickTool.context?.destinationCandidateIds
            || taxiNodePickTool.context.destinationCandidateIds.has(taxiNodePickTool.pendingSelection.destination_node_id)
          }
          onConfirm={taxiNodePickTool.confirmPendingSelection}
          onContinueEditing={taxiNodePickTool.continueEditingPendingSelection}
        />
      )}

      {runwayPickTool.pendingSelection && (
        <RunwayPickConfirmModal
          runway={(groundOperationStatus.runways ?? []).find(item => item.runway_id === runwayPickTool.pendingSelection.runway_id)}
          onConfirm={runwayPickTool.confirmPendingSelection}
          onContinueEditing={runwayPickTool.continueEditingPendingSelection}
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
        <ExpanderPanel acs={acs} swarms={backendSwarmRegistry.swarms} routes={renderedRoutes} targets={targetTool.items} markers={markers} groundOperationStatus={groundOperationStatus} mapPick={{ taxi: taxiNodePickTool, takeoff: runwayPickTool, point: pointPickTool, climb: climbHeadingPickTool, route: timelineRouteTool }} onReset={handleResetSimulation} onClose={() => setExpanderOpen(false)}/>
      )}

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

      {routeTool.editing && (
        <RouteDetailsPanel
          route={routeReview.current}
          onSave={routeReview.applyPatch}
          onDelete={(id) => deleteReviewed("route", routeTool.remove, routeTool.closeEditing, id)}
          onClose={() => closeReviewedEditor("route", routeReview, routeTool.closeEditing)}
          selCount={selCount}
          onSendToSelection={routeTool.sendToSelection}
          onRequestPinpoint={pinpoint.request}
          pinpointActiveRef={pinpoint.activeRef}
          onCenterPoint={focusCameraOnPoint}
          onCenterGeometry={focusCameraOnGeometry}
          commandEnabled={engine.commandCapabilities.target}
          onCommandPoint={handleSendSelectedToTarget}
          preflight={routePreflightById[routeReview.current.id] ?? null}
          reviewMode={hudConfig.editReviewMode}
          canUndo={routeReview.canUndo}
          canRedo={routeReview.canRedo}
          onUndo={routeReview.undo}
          onRedo={routeReview.redo}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          datumMode={hudConfig.datumMode}
          pinpointCameraMode={hudConfig.pinpointCameraMode}
          viewer={viewer}
          showElevation={hudConfig.showPointElevation}
        />
      )}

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
          onAssignAircraft={assignAircraftToStagingZone}
          onAssignSwarm={assignSwarmToStagingZone}
          onAutoPlace={(pattern) => autoPlaceStartZone(zoneReview.current.id, pattern)}
          onApplySimulation={(settings) => applyStagingZoneToSimulation(zoneReview.current.id, settings)}
          groundSites={groundSites}
          groundOperationStatus={groundOperationStatus}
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





