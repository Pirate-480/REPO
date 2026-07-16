// components/MapWindow.jsx — GCS v4.0 (Cesium 2.5D)
// İnce orkestratör: gerçek backend motoru (useHybridEngine), seçim (useSelection),
// throttled snapshot (useThrottledSnapshot) ve harita etkileşimi (useMapInteractions)
// hook'larını birleştirir; her çizim aracının (bölge/rota/hedef/ölçüm) kendi mod
// aç/kapa + kaydet/sil/düzenle mantığı kendi hook'unda yaşar (useZoneTool,
// useRouteTool, useTargetTool, useMeasureTool). Cesium viewer'ın kurulumu
// useCesiumViewer'da, tick döngüsü/çarpışma tespiti/marker render'ı ve fare
// yönetimi kendi modüllerinde (engine/, AircraftLayer, MapLasso) yaşıyor.
import { useEffect, useMemo, useRef, useState } from "react";
import * as Cesium from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { latLngToCartesian, groundRenderHeightMeters } from "../engine/cesiumInteraction.js";
import Icon from "./icons/Icon.jsx";

import { useHybridEngine } from "../hooks/useHybridEngine.js";
import { useSelection } from "../hooks/useSelection.js";
import { useThrottledSnapshot } from "../hooks/useThrottledSnapshot.js";
import { useDrawingStore } from "../hooks/useDrawingStore.js";
import { useMapInteractions } from "../hooks/useMapInteractions.js";
import { useCesiumViewer } from "../hooks/useCesiumViewer.js";
import { useInteractionMode } from "../hooks/useInteractionMode.js";
import { useNotice } from "../hooks/useNotice.js";
import { useZoneTool } from "../hooks/useZoneTool.js";
import { useRouteTool } from "../hooks/useRouteTool.js";
import { useOrbitTool } from "../hooks/useOrbitTool.js";
import { useTargetTool } from "../hooks/useTargetTool.js";
import { useMeasureTool } from "../hooks/useMeasureTool.js";
import { useBlackboxReport } from "../hooks/useBlackboxReport.js";
import { useDrawingFileIO } from "../hooks/useDrawingFileIO.js";
import { usePinpointCapture } from "../hooks/usePinpointCapture.js";
import { useDraftEditSession } from "../hooks/useDraftEditSession.js";
import { useStableFilteredList } from "../hooks/useStableFilteredList.js";
import { useVerticalDatum } from "../hooks/useVerticalDatum.js";
import { useMissionTimeline } from "../hooks/useMissionTimeline.js";
import { collectSnapCandidates } from "../engine/snapGeometry.js";
import { analyzeRoutePreflight } from "../engine/routePreflight.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { DEFAULT_LAYER_VISIBILITY, loadHudConfig, saveHudConfig } from "../config/hudConfig.js";
import { operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { buildSwarmGroups, summarizeSwarm } from "../engine/swarmGroups.js";
import { getSwarmColor } from "../engine/swarmColors.js";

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
import OrbitDrawLayer from "./OrbitDrawLayer.jsx";
import TargetLayer    from "./TargetLayer.jsx";
import TargetDetailsPanel from "./TargetDetailsPanel.jsx";
import RouteDetailsPanel from "./RouteDetailsPanel.jsx";
import ZoneDetailsPanel from "./ZoneDetailsPanel.jsx";
import MeasurementDetailsPanel from "./MeasurementDetailsPanel.jsx";
import MeasureLayer   from "./MeasureLayer.jsx";
import MarkerLayer    from "./MarkerLayer.jsx";
import TargetPingLayer from "./TargetPingLayer.jsx";
import MapCommandPanel from "./MapCommandPanel.jsx";
import SwarmSummary   from "./SwarmSummary.jsx";
import ExpanderPanel  from "./ExpanderPanel.jsx";
import TargetGoToButton from "./TargetGoToButton.jsx";
import MarkerGoToButton from "./MarkerGoToButton.jsx";
import RouteSendButton from "./RouteSendButton.jsx";
import RouteGoToButton from "./RouteGoToButton.jsx";
import MissionRouteLayer from "./MissionRouteLayer.jsx";
import DivePredictionLayer from "./DivePredictionLayer.jsx";
import SwarmCentroidLayer from "./SwarmCentroidLayer.jsx";
import DrawingEditHandlesLayer from "./DrawingEditHandlesLayer.jsx";
import PinpointCaptureLayer from "./PinpointCaptureLayer.jsx";
import AirportLayer from "./AirportLayer.jsx";
import AirspaceLayer from "./AirspaceLayer.jsx";
import GraticuleLayer from "./GraticuleLayer.jsx";
import SwarmSwapModal from "./SwarmSwapModal.jsx";
import SwarmCreateModal from "./SwarmCreateModal.jsx";
import EditComparisonModal from "./EditComparisonModal.jsx";

const isMarker = (d) => d.type === "marker";

const AIRCRAFT_COUNT_OPTIONS = [25, 50, 100, 150, 200, 250, 300, 500];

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

export default function MapWindow() {
  //Sistem ayaga kalktiginda kac adet ucan arac olacagini belirler.
  const [aircraftCount, setAircraftCount] = useState(25);
  const drawingStore = useDrawingStore();
  // Tek veri kaynağı: gerçek Python backend'i (bkz. hooks/useHybridEngine.js
  // dosya başı yorumu) — bekleyen filo statik bir roster, dispatch edilen
  // uçaklar gerçek backend mission'ından gelir.
  const engine = useHybridEngine(aircraftCount, drawingStore.drawingsRef);
  const selection = useSelection(engine.acRef);
  const { acs, missions } = useThrottledSnapshot(engine, selection, 200);
  const timeline = useMissionTimeline({
    aircraft: acs,
    missions,
    alertLogRef: engine.alertLogRef,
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
  // Sürüler arası HA yer değiştirme modalı — swapModalSourceId modalın açık
  // olup olmadığını VE başlangıç kaynağını belirler (kaynak modal içinde
  // dropdown'la değiştirilebilir, bkz. SwarmSwapModal.jsx). Kaynak/aday ayrı
  // state'lerde tutulur — AircraftLayer ikisini FARKLI renklerle vurgular
  // (bkz. SwarmSwapModal.jsx#onPreviewChange).
  const [swapModalSourceId, setSwapModalSourceId] = useState(null);
  const [swapPreviewSourceId, setSwapPreviewSourceId] = useState(null);
  const [swapPreviewCandidateId, setSwapPreviewCandidateId] = useState(null);
  // "Sürü Oluştur" onay modalı (bkz. SwarmCreateModal.jsx / eksikler.md #8) —
  // seçim zaten FormationBar'da tutuluyor, burada sadece modalın açık/kapalı
  // durumu tutulur. swarmNames: swarmId → kullanıcının verdiği (opsiyonel)
  // isim — engine.formSwarm rengi/kimliği hâlâ tamamen otomatik atar, bu
  // sadece ekranda "SÜRÜ-N" yerine gösterilecek bir etiket katmanıdır; nadir/
  // kullanıcı-tetiklemeli bir olay olduğundan (30Hz telemetri değil) düz
  // React state yeterli, ref-throttling gerekmez.
  const [swarmCreateOpen, setSwarmCreateOpen] = useState(false);
  const [swarmNames, setSwarmNames] = useState({});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightSidebarCollapsed, setRightSidebarCollapsed] = useState(false);
  // HUD CFG (SidePanel footer) — display density/accent theme + optional-
  // panel visibility + alert severity filter. Density/accent apply as
  // modifier classes on .gcs-root (see index.css); the rest are read
  // directly where they're consumed below.
  const [hudConfig, setHudConfig] = useState(loadHudConfig);
  useEffect(() => saveHudConfig(hudConfig), [hudConfig]);
  // MAP | CAMERA — hangisi büyük (ana alan), hangisi köşede küçük
  const [mainView, setMainView] = useState("MAP");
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

  const zoneTool    = useZoneTool({ drawingStore, interactionMode, toggle, setInteractionMode, notify: mapNotice.show });
  const targetTool  = useTargetTool({ drawingStore, interactionMode, toggle, setInteractionMode });
  const measureTool = useMeasureTool({ drawingStore, interactionMode, measureMode, setMeasureMode, setInteractionMode });
  const routeTool   = useRouteTool({
    drawingStore, interactionMode, toggle, setInteractionMode,
    engine, selection, formationRef, notify: mapNotice.show,
  });
  const orbitTool   = useOrbitTool({
    interactionMode, setInteractionMode,
    engine, selection, formationRef, notify: mapNotice.show,
  });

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
  const renderedMeasurements = useMemo(
    () => measureReview.current
      ? measureTool.items.map(measurement => measurement.id === measureReview.current.id ? measureReview.current : measurement)
      : measureTool.items,
    [measureTool.items, measureReview.current],
  );
  const visibleZones = layerVisibility.zones ? renderedZones : [];
  const visibleRoutes = layerVisibility.routes ? renderedRoutes : [];
  const visibleTargets = layerVisibility.targets ? targetTool.items : [];
  const snapCandidates = useMemo(
    () => collectSnapCandidates({
      routes: renderedRoutes,
      zones: renderedZones,
      targets: targetTool.items,
      markers,
      measurements: renderedMeasurements,
    }),
    [renderedRoutes, renderedZones, targetTool.items, markers, renderedMeasurements],
  );
  const blackbox = useBlackboxReport({ engine });
  const fileIO   = useDrawingFileIO({ drawingStore });
  const mapDivRef = useRef(null);
  const { viewer, mapSource } = useCesiumViewer(mapDivRef);
  const verticalDatum = useVerticalDatum();
  const routePreflightById = useMemo(() => {
    const entries = renderedRoutes.map(route => [
      route.id,
      analyzeRoutePreflight(route, renderedZones, viewer),
    ]);
    return Object.fromEntries(entries);
  }, [renderedRoutes, renderedZones, viewer]);

  // Selected airport (persistent tooltip) — see AirportLayer.jsx. Lives here
  // rather than inside AirportLayer itself so a click routed through
  // useLeftClickTool/useMapInteractions (the same shared pipeline every other
  // clickable map entity goes through) can set it.
  const [selectedAirportId, setSelectedAirportId] = useState(null);

  // ── Harita etkileşim ref'leri (MapLasso) + orta çift-tık/ölçüm menüsü state'i —
  // bkz. hooks/useMapInteractions.js
  const {
    mouseCoord, mouseElevation,
    onTargetRef, onBoxSelectRef, onAircraftClickRef, onAirportClickRef,
    onSelectTargetRef, onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef,
    onMeasurementContextRef, onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef,
    onMarkerGoToClickRef, onRouteGoToClickRef, onClearGoToRef,
    contextMenu, setContextMenu,
    measureContextMenu, setMeasureContextMenu,
    clickedMarkerId, clickedRouteId,
    hoveredTargetId, hoveredMarkerId,
  } = useMapInteractions({
    viewer, engine, selection, formationRef,
    setInteractionMode,
    setEditingTargetId: targetTool.edit,
    setEditingZoneId: zoneTool.edit,
    setEditingRouteId: routeTool.edit,
    setEditingMeasurementId: measureTool.edit,
    setSelectedAirportId,
    onInspectAircraft: inspectAircraft,
    setTargetCoord,
    setExpanderOpen,
  });

  const cursorEllipsoidHeight = mouseCoord && Number.isFinite(mouseElevation)
    ? operatorMslToEllipsoidMeters(mouseElevation, mouseCoord[0], mouseCoord[1])
    : null;

  const selectTool = { active: interactionMode === "SELECT", toggle: () => toggle("SELECT") };

  const handleFormationChange = (mode) => setFormation(mode);

  const handleSendSelectedToTarget = async (coordinate) => {
    if (selection.selectedRef.current.size === 0) return { ok: false };
    const result = await engine.sendToTarget(coordinate, selection.selectedRef.current, formationRef.current);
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
    const result = engine.formSwarm(selection.selectedRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    const newSwarmId = result?.swarmId ?? result;
    if (newSwarmId != null && name) {
      setSwarmNames(prev => ({ ...prev, [newSwarmId]: name }));
    }
    setSwarmCreateOpen(false);
  };

  const handleToggleDive = () => setDiveEnabled(v => !v);

  const handleCircularLoiter = async (radiusMeters) => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendLoiter({ mode: "CIRCULAR", radiusMeters }, selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) {
      mapNotice.show(result.error);
      return;
    }
    mapNotice.show(`Circular loiter updated · ${Math.round(radiusMeters)} m radius`);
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
  // Göster" butonlarının paylaştığı TEK yer. useCesiumViewer.js'in mount-zamanı
  // kurulumuyla AYNI heading=0/pitch=-45°/range=6000 üçlüsü (bilinen-iyi bir
  // çerçeveleme, mevcut zoom/açıyı okumaya çalışmak yerine sabit bir varsayılana
  // sıfırlar — basit ve öngörülebilir). lookAt'ın hemen ardından
  // lookAtTransform(IDENTITY) ZORUNLU — aksi halde kamera kalıcı olarak göreli
  // bir çerçeveye kilitlenir ve MapLasso'nun elle pan matematiği (camera.position
  // += delta, dünya çerçevesi varsayar) bozulur (bkz. useCesiumViewer.js'in bu
  // konudaki ayrıntılı yorumu).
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
  const focusCameraOnPoint = (coords) => {
    if (!viewer) return;
    const groundHeight = groundRenderHeightMeters(viewer, coords) ?? 0;
    viewer.camera.lookAt(
      latLngToCartesian(coords, groundHeight),
      new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-45), 6000)
    );
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  };
  const focusCameraOnGeometry = (coordinates) => {
    if (!viewer) return;
    const points = Array.isArray(coordinates?.[0]) ? coordinates : [coordinates];
    const validPoints = points.filter(point =>
      Array.isArray(point) && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1]))
    );
    if (validPoints.length === 0) return;
    if (validPoints.length === 1) {
      focusCameraOnPoint(validPoints[0]);
      return;
    }

    const positions = validPoints.map(point =>
      latLngToCartesian(point, groundRenderHeightMeters(viewer, point) ?? 0)
    );
    const bounds = Cesium.BoundingSphere.fromPoints(positions);
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    viewer.camera.flyToBoundingSphere(bounds, {
      duration: 0.55,
      offset: new Cesium.HeadingPitchRange(
        0,
        Cesium.Math.toRadians(-45),
        Math.max(1200, bounds.radius * 3.2),
      ),
    });
  };
  const handleCenterAircraft = (coords) => focusCameraOnPoint(coords);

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
    return engine.subscribe(() => {
      const ac = engine.acRef.current.find(a => a?.id === followAircraftId);
      if (!ac || !ac.currentCoords) { setFollowAircraftId(null); return; }
      focusCameraOnPoint(ac.currentCoords);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followAircraftId, viewer, engine]);

  const handleOpenSwapModal = (aircraftId) => {
    setSwapModalSourceId(aircraftId);
    setSwapPreviewSourceId(aircraftId);
    setSwapPreviewCandidateId(null);
  };
  const handleCloseSwapModal = () => {
    setSwapModalSourceId(null);
    setSwapPreviewSourceId(null);
    setSwapPreviewCandidateId(null);
  };
  const handleSwapPreviewChange = (sourceId, candidateId) => {
    setSwapPreviewSourceId(sourceId);
    setSwapPreviewCandidateId(candidateId);
  };
  const handleConfirmSwap = (idA, idB) => {
    engine.swapSwarmMembership(idA, idB);
    handleCloseSwapModal();
  };

  // Canlı filo boyutu değişimi — resetFleet'in AKSİNE hiçbir şeyi (aktif
  // mission'lar, kara kutu, seçim, formasyon modu) silmez, sadece idle
  // roster'ı büyütür/küçültür (bkz. useHybridEngine.js#adjustFleetSize).
  const handleAircraftCountChange = (count) => {
    setAircraftCount(count);
    engine.adjustFleetSize(count);
  };

  useEffect(() => {
    const clockTimer = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(clockTimer);
  }, []);

  const selCount    = selection.selectedIds.size;
  const movingCount = acs.filter(a => a.moving).length;
  const rtbCount    = acs.filter(a => a.rtb).length;
  // Backend'in ürettiği (bkz. kinematik/alarms/ paketi) aktif alarm sayısı —
  // /alarms/{mission_id} zaten SADECE aktif alarmları döndürür (bkz.
  // useHybridEngine.js#alarmsRef), ekstra bir active filtresine gerek yok.
  const alertCount  = engine.alarmsRef.current.length;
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
      className={`gcs-root ${selCount > 0 ? "has-command-bar" : ""} ${showSwarmMonitor ? "has-right-panel" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${rightSidebarCollapsed ? "right-sidebar-collapsed" : ""} density-${hudConfig.density} accent-${hudConfig.accent} ${gcsClass}`}
      onContextMenu={suppressBrowserContextMenu}
    >

      <FormationBar
        selectedIds={selection.selectedIds}
        singleAc={singleAc}
        activeFormation={formation}
        onFormationChange={handleFormationChange}
        onRTB={handleRTB}
        onClear={selection.clearSelection}
        onDisbandSwarm={handleDisbandSwarm}
        onOpenSwarmCreate={() => setSwarmCreateOpen(true)}
        diveEnabled={diveEnabled}
        onToggleDive={handleToggleDive}
        showHint={hudConfig.showCommandHint}
        commandCapabilities={engine.commandCapabilities}
      />

      <SidePanel
        acs={acs}
        missions={missions}
        timeline={timeline}
        selCount={selCount}
        movingCount={movingCount}
        alertCount={alertCount}
        onOpenReport={blackbox.open}
        onSelectMany={selection.selectMany}
        alertLogRef={engine.alertLogRef}
        backendAlarmsRef={engine.alarmsRef}
        aircraftCount={aircraftCount}
        aircraftCountOptions={AIRCRAFT_COUNT_OPTIONS}
        onAircraftCountChange={handleAircraftCountChange}
        wsStatus={engine.wsStatus}
        telemetryUrl={engine.telemetryUrl}
        mavlinkSupport={engine.mavlinkSupport}
        commandCapabilities={engine.commandCapabilities}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(c => !c)}
        onSaveDrawings={fileIO.save}
        onLoadDrawings={fileIO.triggerLoad}
        selectTool={selectTool}
        zoneTool={zoneTool}
        routeTool={routeTool}
        targetTool={targetTool}
        measureTool={measureTool}
        markerTool={{ items: markers, remove: drawingStore.remove }}
        expanderOpen={expanderOpen}
        onToggleExpander={() => setExpanderOpen(o => !o)}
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
        </aside>
      )}

      {swarmPopups.map((popup, index) => {
        const group = activeSwarmGroups.find(candidate => candidate.swarmId === popup.subjectId);
        if (!group) return null;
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
              onMeasurementContextRef={onMeasurementContextRef}
              onCancelToolRef={onCancelToolRef}
              onOpenContextMenuRef={onOpenContextMenuRef}
              onTargetHoverRef={onTargetHoverRef}
              onMarkerGoToClickRef={onMarkerGoToClickRef}
              onRouteGoToClickRef={onRouteGoToClickRef}
              onClearGoToRef={onClearGoToRef}
              acRef={engine.acRef}
              targets={visibleTargets}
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
              onFinish={zoneTool.onFinish}
              onCancel={zoneTool.onCancel}
              visible={layerVisibility.zones}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
              onInvalid={mapNotice.show}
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
            />

            <MarkerLayer viewer={viewer} markers={markers} visible={layerVisibility.markers} showLabels={layerVisibility.labels}/>

            <AirportLayer
              viewer={viewer}
              visible={layerVisibility.airports}
              showLabels={layerVisibility.labels}
              selectedAirportId={selectedAirportId}
              onSelectAirport={setSelectedAirportId}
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
            />

            <AircraftLayer
              viewer={viewer}
              engine={engine}
              selection={selection}
              swapPreviewSourceId={swapPreviewSourceId}
              swapPreviewCandidateId={swapPreviewCandidateId}
              showTrails={layerVisibility.trails}
              showRouteGuidance={layerVisibility.routeGuidance}
              showClusters={layerVisibility.aircraftClusters}
            />

            <MissionRouteLayer viewer={viewer} engine={engine}/>

            <DivePredictionLayer viewer={viewer} engine={engine} selection={selection} enabled={diveEnabled}/>

            <SwarmCentroidLayer viewer={viewer} engine={engine} selection={selection}/>

            <TargetPingLayer viewer={viewer} coord={targetCoord} show={movingCount > 0}/>

            <TargetGoToButton
              viewer={viewer}
              targets={visibleTargets}
              hoveredTargetId={hoveredTargetId}
              hasSelection={selCount > 0}
              commandEnabled={engine.commandCapabilities.target}
              unavailableReason={engine.commandCapabilities.reason}
              onGoTo={(latlng) => onTargetRef.current(latlng)}
            />

            <MarkerGoToButton
              viewer={viewer}
              markers={markers}
              activeMarkerId={hoveredMarkerId ?? clickedMarkerId}
              hasSelection={selCount > 0}
              onGoTo={(latlng) => onTargetRef.current(latlng)}
            />

            <RouteSendButton
              viewer={viewer}
              routes={routeTool.items}
              pendingRouteId={routeTool.pendingSendRouteId}
              onConfirmSend={routeTool.confirmPendingSend}
            />

            <RouteGoToButton
              viewer={viewer}
              routes={routeTool.items}
              activeRouteId={clickedRouteId}
              hasSelection={selCount > 0}
              onGoTo={(waypoints) => {
                routeTool.sendToSelection(waypoints);
                onClearGoToRef.current(); // gönderim tamamlandı — açık kalmış butonu kapat
              }}
            />

            <OrbitDrawLayer
              viewer={viewer}
              active={orbitTool.active}
              center={orbitTool.center}
              mouseCoord={mouseCoord}
              onFinish={orbitTool.onFinish}
              onCancel={orbitTool.onCancel}
            />
          </>
        )}

        <MapCommandPanel
          contextMenu={contextMenu}
          onCloseContextMenu={() => setContextMenu(null)}
          onGoToPoint={(latlng) => onTargetRef.current(latlng)}
          onOrbitHere={(latlng) => orbitTool.start(latlng)}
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
        />

        {hudConfig.showSwarmSummary && <SwarmSummary acs={acs} swarmNames={swarmNames}/>}
      </div>

      {swarmCreateOpen && (
        <SwarmCreateModal
          selectedAircraft={acs.filter(a => selection.selectedIds.has(a.id))}
          onConfirm={handleConfirmSwarmCreate}
          onClose={() => setSwarmCreateOpen(false)}
        />
      )}

      <div className="bottom-bar">
        <div className="bottom-bar__item bottom-bar__item--live">
          <div className="bottom-bar__live-dot"/> LIVE
        </div>
        <div className="bottom-bar__item">TIME: <span>{clock.toLocaleTimeString("en-GB", { hour12: false })}</span></div>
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
                : "GROUND EGM96 / WGS84"}: <span>{
              mouseElevation == null
                ? "—"
                : hudConfig.datumMode === DATUM_DISPLAY_MODE.WGS84
                  ? (cursorEllipsoidHeight == null ? "—" : `${Math.round(cursorEllipsoidHeight)} m`)
                  : hudConfig.datumMode === DATUM_DISPLAY_MODE.EGM96
                    ? `${Math.round(mouseElevation)} m`
                    : `${Math.round(mouseElevation)} / ${cursorEllipsoidHeight == null ? "—" : Math.round(cursorEllipsoidHeight)} m`
            }</span>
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
        {/* Only surfaced when NOT the best-fidelity local tile set (see
            engine/cesiumProviders.js's 3-tier offline fallback chain) — the
            operator should know when they're looking at degraded imagery
            instead of that only ever going to the browser console. */}
        {mapSource.imagery && mapSource.imagery !== "local" && (
          <div className="bottom-bar__item bottom-bar__item--warning" title={
            mapSource.imagery === "online"
              ? "No local map tiles found — showing live online satellite imagery instead."
              : "No local map tiles and no network reachable — showing the low-resolution bundled offline basemap."
          }>
            MAP SRC: <span>{mapSource.imagery === "online" ? "ONLINE (no local tiles)" : "OFFLINE (bundled, low-res)"}</span>
          </div>
        )}
        {(() => {
          // Active-drawing hints stay visible regardless of the HUD CFG toggle
          // (they're functional guidance, not decorative chrome) — only the
          // idle SELECT/pan hint respects "Bottom Bar Hint" visibility.
          const isDrawHint = ["DRAW_ZONE", "DRAW_ROUTE", "DRAW_TARGET", "DRAW_MEASURE"].includes(interactionMode);
          if (!isDrawHint && !hudConfig.showBottomHint) return null;
          const hint = interactionMode === "DRAW_ZONE"
            ? "ZONE DRAWING: Click to add corners | First point or CLOSE ZONE: Finish | BACKSPACE: Undo | ESC: Cancel"
            : interactionMode === "DRAW_ROUTE"
            ? "ROUTE DRAWING: Click to add a waypoint · Double-click to finish · ESC: Cancel"
            : interactionMode === "DRAW_TARGET"
            ? "ADD TARGET: Click a point on the map · ESC: Cancel"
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
        <ExpanderPanel acs={acs} timeline={timeline} onClose={() => setExpanderOpen(false)}/>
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
          onSendSelected={handleSendSelectedToTarget}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          datumMode={hudConfig.datumMode}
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
          onCenterPoint={focusCameraOnPoint}
          preflight={routePreflightById[routeReview.current.id] ?? null}
          reviewMode={hudConfig.editReviewMode}
          canUndo={routeReview.canUndo}
          canRedo={routeReview.canRedo}
          onUndo={routeReview.undo}
          onRedo={routeReview.redo}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          datumMode={hudConfig.datumMode}
        />
      )}

      {zoneTool.editing && (
        <ZoneDetailsPanel
          zone={zoneReview.current}
          onSave={zoneReview.applyPatch}
          onDelete={(id) => deleteReviewed("zone", zoneTool.remove, zoneTool.closeEditing, id)}
          onClose={() => closeReviewedEditor("zone", zoneReview, zoneTool.closeEditing)}
          onRequestPinpoint={pinpoint.request}
          onCenterPoint={focusCameraOnPoint}
          reviewMode={hudConfig.editReviewMode}
          canUndo={zoneReview.canUndo}
          canRedo={zoneReview.canRedo}
          onUndo={zoneReview.undo}
          onRedo={zoneReview.redo}
          onValidationError={mapNotice.show}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          datumMode={hudConfig.datumMode}
        />
      )}

      {measureTool.editing && (
        <MeasurementDetailsPanel
          measurement={measureReview.current}
          onSave={measureReview.applyPatch}
          onDelete={(id) => deleteReviewed("measurement", measureTool.remove, measureTool.closeEditing, id)}
          onClose={() => closeReviewedEditor("measurement", measureReview, measureTool.closeEditing)}
          onRequestPinpoint={pinpoint.request}
          onCenterPoint={focusCameraOnPoint}
          reviewMode={hudConfig.editReviewMode}
          canUndo={measureReview.canUndo}
          canRedo={measureReview.canRedo}
          onUndo={measureReview.undo}
          onRedo={measureReview.redo}
          sidebarWidth={sidebarCollapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
          datumMode={hudConfig.datumMode}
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

      {swapModalSourceId != null && (
        <SwarmSwapModal
          aircraft={acs.filter(a => a.swarmId != null)}
          initialSourceId={swapModalSourceId}
          onPreviewChange={handleSwapPreviewChange}
          onConfirm={handleConfirmSwap}
          onClose={handleCloseSwapModal}
        />
      )}

      <CameraFeed
        displayData={acs}
        big={mainView === "CAMERA"}
        onSwap={() => setMainView(v => v === "CAMERA" ? "MAP" : "CAMERA")}
      />

      <input
        type="file" accept=".json,application/json" ref={fileIO.fileInputRef}
        style={{ display:"none" }} onChange={fileIO.handleFileChange}
      />

      {fileIO.loadError && (
        <div className="error-toast">
          <span className="error-toast__msg"><Icon name="warning" size={13}/> {fileIO.loadError}</span>
          <button className="error-toast__close" onClick={fileIO.clearError}>CLOSE</button>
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
