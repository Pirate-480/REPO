// components/SidePanel.jsx
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import SidebarPopup from "./SidebarPopup.jsx";
import SidebarCollapseButton from "./SidebarCollapseButton.jsx";
// MissionHistoryPanel import intentionally removed while the HISTORY sidebar
// category is disabled (see SYSTEM_CATEGORIES and the "HISTORY" case below) —
// re-add `import MissionHistoryPanel from "./MissionHistoryPanel.jsx";` here
// when restoring it. The component file itself is untouched.
import { measurementLabel } from "./MeasureLayer.jsx";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";
import { BAROMETER_MODE, normalizeQnhHpa } from "../engine/barometer.js";
import { DRAWING_GEOMETRY_MODE } from "../config/drawingGeometry.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import {
  DEFAULT_HUD_CONFIG, DEFAULT_LAYER_VISIBILITY, MAP_MODE, PINPOINT_CAMERA_MODE,
  DEFAULT_ZOOM_CEILING, MIN_ZOOM_CEILING_LEVEL, MAX_ZOOM_CEILING_LEVEL, clampZoomCeilingLevel,
  DEFAULT_CLUSTER_CONFIG, MIN_CLUSTER_CELL_PX, MAX_CLUSTER_CELL_PX,
  MIN_CLUSTER_MIN_COUNT, MAX_CLUSTER_MIN_COUNT, clampClusterCellPx, clampClusterMinCount,
} from "../config/hudConfig.js";
import { IDENTITY_PALETTES } from "../engine/theme.js";
import { parseFleetNumericId } from "../hooks/useFleetAwareEngine.js";
import { ZONE_KIND, ZONE_KIND_DEFAULTS, ZONE_KIND_LABELS, zoneKindOf } from "../config/zoneKinds.js";
import { UI_CONFIG } from "../config/index.js";
import { zoomLevelScaleLabel } from "../engine/imageryPrefetch.js";
import DisclosureSection from "./DisclosureSection.jsx";
import RegionFilterPicker from "./RegionFilterPicker.jsx";
import Icon from "./icons/Icon.jsx";
import FleetBulkControls from "./FleetBulkControls.jsx";
import { computeSwarmCentroid } from "../engine/swarmMath.js";
import { getSwarmColor } from "../engine/swarmColors.js";

const MEASURE_MODES = [
  { id:"LINEAR", label:"Linear", icon:"measure-linear" },
  { id:"AREA",   label:"Area",   icon:"measure-area" },
  { id:"CIRCLE", label:"Circle", icon:"measure-circle" },
];

// Semantic status colors — deliberately the fixed --c-muted/warning/success/
// danger tokens, NOT --c-accent: a connection status should read the same
// (gray=idle, amber=in-progress, green=good, red=bad) no matter which HUD CFG
// accent color the user has picked, the same way --tool-* colors stay fixed too.
const WS_STATUS_META = {
  IDLE:         { color:"var(--c-muted)",   label:"Idle" },
  CONNECTING:   { color:"var(--c-warning)", label:"Connecting…" },
  OPEN:         { color:"var(--c-success)", label:"Connected" },
  RECONNECTING: { color:"var(--c-warning)", label:"Reconnecting…" },
  CLOSED:       { color:"var(--c-danger)",  label:"Disconnected" },
  FAILED:       { color:"var(--c-danger)",  label:"Mission failed" },
};

const DENSITY_OPTIONS = [
  { id:"compact",     label:"Compact",     hint:"Tighter spacing, smaller fonts" },
  { id:"comfortable", label:"Comfortable", hint:"Larger touch targets" },
];
const ACCENT_OPTIONS = [
  { id:"cyan",  color:"#00CCE0" },
  { id:"amber", color:"#E8A830" },
  { id:"green", color:"#4ADE80" },
];

// Route/handle color palette picker — previews each option's 5 phase
// colors (Route/Taxi/Takeoff/Climb/Landing) as a row of mini swatches.
// Derived straight from IDENTITY_PALETTES (engine/theme.js) rather than
// re-typed here, so this list can never drift out of sync with the actual
// colors a palette switch applies.
const PALETTE_OPTIONS = [
  { id: "classic", label: "Classic (default)" },
  { id: "muted", label: "Muted" },
  { id: "highContrast", label: "High-Contrast" },
  { id: "colorblindSafe", label: "Colorblind-Safe" },
  { id: "nightOps", label: "Night Ops" },
].map(o => ({
  ...o,
  swatchColors: [
    IDENTITY_PALETTES[o.id].phaseRoute,
    IDENTITY_PALETTES[o.id].phaseTaxi,
    IDENTITY_PALETTES[o.id].phaseTakeoff,
    IDENTITY_PALETTES[o.id].phaseClimb,
    IDENTITY_PALETTES[o.id].phaseLanding,
  ],
}));

// Route/zone/measurement line + vertex thickness — see
// engine/drawingLineStyle.js's LINE_THICKNESS_SCALES.
const LINE_THICKNESS_OPTIONS = [
  { id: "thin", label: "Thin" },
  { id: "normal", label: "Normal" },
  { id: "thick", label: "Thick" },
];

// Category buttons under the "Assets" section — each opens a portal popup
// (SidebarPopup) listing that category's items. Icon-only in collapsed mode.
const ASSET_CATEGORIES = [
  { id:"ZONES",        label:"Zones",        icon:"poly-shape" },
  { id:"GCS",          label:"GCS",          icon:"hash" },
  // Standalone Ground Ops summary (airborne/staging counts + recent takeoff/
  // landing log) — deliberately its OWN popup, not embedded in "GCS" above
  // (which is the Stations list only): the two answer different questions
  // ("where are my ground stations" vs. "what's happening on the ground
  // right now across the whole fleet") and coupling them meant you could
  // never see one without the other.
  { id:"GCS_DASHBOARD", label:"GCS Dashboard", icon:"chart" },
  { id:"ROUTES",       label:"Routes",       icon:"route" },
  { id:"TARGETS",      label:"Targets",      icon:"target" },
  { id:"MEASUREMENTS", label:"Measurements", icon:"ruler" },
  { id:"MARKERS",      label:"Markers",      icon:"marker-pin" },
  { id:"MISSIONS",     label:"Missions",     icon:"list" },
];
const SYSTEM_CATEGORIES = [
  { id:"LAYERS",  label:"Layers",  icon:"layers" },
  { id:"LOITER",  label:"Loiter",  icon:"orbit" },
  // HISTORY (Mission History / Replay) temporarily disabled — see the
  // matching `case "HISTORY"` below, still intact for restoration. Removing
  // this array entry removes the icon, its tooltip, and its count badge as
  // one unit (categoryRow renders straight off this list) and is also the
  // ONLY path that ever adds "HISTORY" to openPopups (useState([]), not
  // persisted), so the panel cannot open or mount through any other route.
  // Do not confuse this with the UNRELATED "History" tab inside the Fleet
  // Management hub (its own "Recent Activity" audit log, driven by
  // `history`/`fleetHistory` further down this file) — that one stays active.
  { id:"ALERTS",  label:"Alerts",  icon:"warning" },
  { id:"ACTIONS", label:"Actions", icon:"more" },
  { id:"FLEET",   label:"Fleet",   icon:"hash" },
];

export const SIDEBAR_WIDTH = { expanded: 208, collapsed: 38 };
// Shared with AircraftConfigPanel.jsx/GcsDetailsPanel.jsx/ZoneDetailsPanel.jsx's
// own `wide` prop — when one of those opens FROM Fleet Management (see
// MapWindow.jsx's pinFleetHub/gcsEditFromFleet/zoneEditFromFleet), it's sized
// to match this popup's own default width and stacked above it via
// FLEET_CHILD_Z_BOOST, comfortably clear of Fleet's own zIndexBoost (which
// only grows by 1 per popup focus/open — this session realistically never
// gets near 300).
export const FLEET_HUB_WIDTH = 760;
// Wider than the 300px popup default — the dashboard packs a 3-up stat row,
// a per-station list, a staging-zone breakdown, and a searchable/filterable/
// sortable activity log into one popup; 300px forced the filter buttons to
// wrap and the log's timestamp+label to truncate.
const GCS_DASHBOARD_WIDTH = 420;
export const FLEET_CHILD_Z_BOOST = 350;
const HUD_CFG_WIDTH = 300;
// Mirrors SidebarPopup.jsx's own private EDGE_MARGIN/left-position formula —
// needed here so a "docked" secondary popup (e.g. the Layers row detail
// popup) can compute where the PRIMARY popup's right edge actually lands and
// sit immediately next to it, rather than anchoring off the viewport edge.
const POPUP_EDGE_MARGIN = 10;
const clampNum = (value, min, max) => Math.min(Math.max(value, min), max);
const LAYERS_POPUP_WIDTH = 420; // wide enough for the 2-column layer grid
const COLLAPSED_SUBTOOL_BUTTON_SIZE = 28;
const COLLAPSED_SUBTOOL_GAP = 4;
const COLLAPSED_SUBTOOL_PADDING_Y = 10;
const COLLAPSED_SUBTOOL_EDGE_MARGIN = 8;
const POPUP_LAYOUT_STORAGE_KEY = "gcs.sidebar-popup-layouts.v1";
const FLEET_VIEW_STORAGE_KEY = "gcs.fleet-view-mode.v1";

function loadFleetViewMode() {
  if (typeof window === "undefined") return "TABBED";
  return window.localStorage.getItem(FLEET_VIEW_STORAGE_KEY) === "SINGLE" ? "SINGLE" : "TABBED";
}

function loadPopupLayouts() {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(POPUP_LAYOUT_STORAGE_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).flatMap(([id, layout]) => {
      const x = Number(layout?.dragOffset?.x);
      const y = Number(layout?.dragOffset?.y);
      const width = Number(layout?.width);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width)) return [];
      return [[id, { dragOffset: { x, y }, width }]];
    }));
  } catch {
    return {};
  }
}

const LAYER_PRESETS = [
  {
    id: "planning",
    label: "Planning",
    hint: "Routes, zones, labels, measurements",
    visibility: { zones: true, routes: true, targets: true, measurements: true, markers: true, airports: true, airspaces: true, labels: true, trails: false, routeGuidance: true, aircraftClusters: true },
  },
  {
    id: "operations",
    label: "Ops",
    hint: "Live aircraft context and essential geometry",
    visibility: { zones: true, routes: true, targets: true, measurements: false, markers: true, airports: true, airspaces: false, labels: true, trails: true, routeGuidance: true, aircraftClusters: true },
  },
  {
    id: "clean",
    label: "Clean",
    hint: "Minimal map for navigation",
    visibility: { zones: false, routes: true, targets: true, measurements: false, markers: false, airports: false, airspaces: false, labels: false, trails: false, routeGuidance: true, aircraftClusters: false },
  },
];

export default function SidePanel({
  acs, missions = [],
  // Unused while HISTORY is disabled (see SYSTEM_CATEGORIES/getPopupContent
  // above) — MapWindow.jsx still passes this prop, so it's ready to use again
  // the moment the HISTORY case is restored; renamed with the linter's own
  // `_`-prefix convention for an intentionally-unused parameter.
  timeline: _timeline = null,
  selCount, movingCount, alertCount,
  onOpenReport, alertLogRef,
  groundOpsLogRef = null,
  onSelectMany = () => {},
  wsStatus = "IDLE",
  telemetryUrl = "",
  mavlinkSupport = {},
  commandCapabilities = {},
  collapsed = false,
  onToggleCollapse = () => {},
  onSaveDrawings = () => {},
  onLoadDrawings = () => {},
  onSaveFleet = () => {},
  onLoadFleet = () => {},
  onImportAircraftJSON = () => {},
  onDownloadAircraftTemplate = () => {},
  selectTool = {},
  zoneTool = {},
  routeTool = {},
  targetTool = {},
  gcsTool = {},
  measureTool = {},
  taxiTool = {},
  takeoffTool = {},
  climbTool = {},
  landingTool = {},
  markerTool = {},
  expanderOpen = false,
  onToggleExpander = () => {},
  centerOfMassRef = null,
  swarmNames = {},
  hudConfig = DEFAULT_HUD_CONFIG,
  onHudConfigChange = () => {},
  layerVisibility = DEFAULT_LAYER_VISIBILITY,
  onLayerVisibilityChange = () => {},
  onApplyLayerPreset = () => {},
  snapToGeometry = false,
  onSnapToGeometryChange = () => {},
  routePreflightById = {},
  onGoToLocation = () => {},
  onSendRouteToSelection = () => {},
  onStartCircularLoiter = () => {},
  onStartFreeformLoiter = () => {},
  onStopLoiter = () => {},
  fleetStore = null,
  fleetValidation = { conflicts: [], conflictsBySubjectId: {}, severityBySubjectId: {}, counts: { critical: 0, warning: 0, info: 0 } },
  fleetHistory = [],
  onCreateAircraft = () => {},
  onEditAircraft = () => {},
  onEditGcs = () => {},
  onEditZoneFleet = null,
  onCreateGcsFleet = null,
  onCreateStartZoneFleet = null,
  pinFleetHub = false,
  onOpenSwarmCreate = () => {},
  onInspectSwarm = () => {},
  onSelectAircraft = () => {},
  selectedIds = new Set(),
  onToggleAircraftSelection = () => {},
  onBulkUpdateFleet = () => {},
  onBulkDeleteFleet = () => {},
  onAllocateAircraftSystemIds = () => {},
  safetyRules = {},
  onSafetyRulesChange = () => {},
}) {
  // Each tool hook (useZoneTool, useRouteTool, ...) returns a cohesive object;
  // unpacked here to the old flat names so the JSX below stays readable.
  const { active: selectToolActive = false, toggle: onToggleSelectTool = () => {} } = selectTool;
  const {
    items: zones = [], remove: onRemoveZone = () => {}, edit: onEditZone = () => {},
    save: onSaveZone = () => {},
    active: zoneDrawActive = false, toggleDraw: onToggleZoneDraw = () => {},
    pendingKind: zonePendingKind = ZONE_KIND.RESTRICTED,
  } = zoneTool;
  const {
    items: routes = [], remove: onRemoveRoute = () => {}, edit: onEditRoute = () => {},
    active: routeDrawActive = false, toggleDraw: onToggleRouteDraw = () => {},
  } = routeTool;
  const {
    items: targets = [], remove: onRemoveTarget = () => {},
    active: targetDrawActive = false, toggleDraw: onToggleTargetDraw = () => {},
  } = targetTool;
  const {
    items: stations = [], remove: onRemoveGcs = () => {}, save: onSaveGcs = () => {},
    active: gcsDrawActive = false, toggleDraw: onToggleGcsDraw = () => {},
  } = gcsTool;
  const {
    items: measurements = [], remove: onRemoveMeasurement = () => {}, mode: measureMode = "LINEAR",
    active: measureActive = false, toggleDraw: onToggleMeasure = () => {},
  } = measureTool;
  const { items: markers = [], remove: onRemoveMarker = () => {} } = markerTool;
  // Taxi/Takeoff/Climb — draw+dispatch commands reusing useRouteTool.js
  // (bkz. o dosyanin commandType yorumu), "Draw" flyoutunun bir parcasi
  // olarak Route/Zone ile AYNI subtool desenini kullanir; items/remove/edit/
  // sendToSelection routeTool ile AYNI sekilde okunur — Routes popup'i
  // (bkz. ROUTES case) hepsini tek listede, tipe gore bolumlenmis gosterir.
  const {
    items: taxiRoutes = [], remove: onRemoveTaxi = () => {}, edit: onEditTaxi = () => {},
    active: taxiDrawActive = false, toggleDraw: onToggleTaxiDraw = () => {},
    sendToSelection: onSendTaxiToSelection = () => {},
  } = taxiTool;
  const {
    items: takeoffRoutes = [], remove: onRemoveTakeoff = () => {}, edit: onEditTakeoff = () => {},
    active: takeoffDrawActive = false, toggleDraw: onToggleTakeoffDraw = () => {},
    sendToSelection: onSendTakeoffToSelection = () => {},
  } = takeoffTool;
  const {
    items: climbRoutes = [], remove: onRemoveClimb = () => {}, edit: onEditClimb = () => {},
    active: climbDrawActive = false, toggleDraw: onToggleClimbDraw = () => {},
    sendToSelection: onSendClimbToSelection = () => {},
  } = climbTool;
  const {
    items: landingRoutes = [], remove: onRemoveLanding = () => {}, edit: onEditLanding = () => {},
    active: landingDrawActive = false, toggleDraw: onToggleLandingDraw = () => {},
    sendToSelection: onSendLandingToSelection = () => {},
  } = landingTool;

  // Zone/Route/Target/Measurement Details panels are a separate popup system
  // from this component's own openPopups (they're opened by clicking a
  // drawing ON THE MAP, not from the category rail) — the collapsed Ruler/
  // Draw subtool flyout's z-index priority boost below only checked
  // openPopups, so a details panel (always effectively "pinned") still sat
  // underneath the floating subtool flyout instead of the other way around,
  // unlike every other popup in this app.
  const anyDetailsPanelOpen = !!(zoneTool.editing || routeTool.editing || targetTool.editing || measureTool.editing);

  const activeMissions = missions.filter(m => m.status === "ACTIVE");

  // Inline sub-mode row for the Ruler/Draw tools: null | "RULER" | "DRAW".
  const [openFlyout, setOpenFlyout] = useState(null);
  // Several category popups can coexist when pinned. Unpinned popups stay
  // transient so the sidebar does not turn into accidental window clutter.
  const [openPopups, setOpenPopups] = useState([]);
  const [popupLayouts, setPopupLayouts] = useState(loadPopupLayouts);
  // The Layers popup's per-row detail popup: {key, pinned} | null. Its own
  // independent pin/close lifecycle — deliberately NOT stored in openPopups,
  // so it can outlive the main Layers popup being manually unpinned+closed.
  const [layerOptionPopup, setLayerOptionPopup] = useState(null);
  // True only while we auto-pinned the main Layers popup to protect it from
  // outside-click/category-switch while a detail popup is open — tracked
  // separately from the user's own pin choice so closing the last detail
  // popup only un-pins Layers if WE pinned it, not if the user did.
  const [layersAutoPinned, setLayersAutoPinned] = useState(false);
  // Same pattern, for the Fleet Management popup — pinned open for as long
  // as MapWindow reports a popup it spawned (Aircraft Config, or a GCS/Zone
  // editor opened via a Fleet row click specifically — see pinFleetHub prop)
  // is still open on top of it.
  const [fleetAutoPinned, setFleetAutoPinned] = useState(false);
  // Which groupedAssetList group headers (Routes popup: Route/Taxi/Takeoff/
  // Climb) the operator has collapsed — keyed by label, empty by default
  // (every group starts expanded).
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set());
  const toggleGroupCollapsed = (label) => setCollapsedGroups(prev => {
    const next = new Set(prev);
    if (next.has(label)) next.delete(label); else next.add(label);
    return next;
  });
  // Which Routes-popup rows (Route/Taxi/Takeoff/Climb, keyed by drawing id)
  // have their individual waypoints expanded — bkz. renderRouteRow. Separate
  // from collapsedGroups above: that's per-TYPE (Route vs Taxi vs...),
  // this is per-ROUTE (an individual drawn path's own waypoint list).
  // Every waypoint is reachable straight from this popup (click -> camera
  // centers on that one point) independent of ever finding/clicking it on
  // the map, per the "waypoints should also be accessible directly from the
  // Routes popup" requirement.
  const [expandedRouteIds, setExpandedRouteIds] = useState(() => new Set());
  const toggleRouteExpanded = (id) => setExpandedRouteIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // GCS Dashboard's own Recent Activity search/filter/sort — local to this
  // popup (not persisted), reset whenever the panel is closed/reopened is
  // intentionally NOT done here (matches every other popup's own filter/sort
  // state in this file, e.g. none of them reset on close either).
  const [gcsLogSearch, setGcsLogSearch] = useState("");
  const [gcsLogTypeFilter, setGcsLogTypeFilter] = useState("ALL");
  const [gcsLogSortAsc, setGcsLogSortAsc] = useState(false);
  const zCounterRef = useRef(0);
  const rulerButtonRef = useRef(null);
  const drawButtonRef = useRef(null);
  const [collapsedFlyoutTop, setCollapsedFlyoutTop] = useState(null);
  // HUD CFG renders as a dedicated full-height overlay over the sidebar
  // itself (see the JSX near the bottom), not a SidebarPopup instance — it's
  // a settings screen, not a contextual item list.
  const [hudCfgOpen, setHudCfgOpen] = useState(false);

  // If interaction mode resets to NORMAL from outside this panel (right-click
  // cancel, another tool's toggle, etc.), a still-open sub-mode row would show
  // a stale state (e.g. "Draw" sub-modes visible while no draw tool is active).
  useEffect(() => {
    if (!zoneDrawActive && !routeDrawActive && !measureActive && !taxiDrawActive && !takeoffDrawActive && !climbDrawActive && !landingDrawActive) {
      setOpenFlyout(null);
    }
  }, [zoneDrawActive, routeDrawActive, measureActive, taxiDrawActive, takeoffDrawActive, climbDrawActive, landingDrawActive]);

  useEffect(() => {
    if (!collapsed) setCollapsedFlyoutTop(null);
  }, [collapsed]);

  useEffect(() => {
    if (pinFleetHub) {
      setOpenPopups(prev => {
        const fleetEntry = prev.find(p => p.id === "FLEET");
        if (fleetEntry && !fleetEntry.pinned) {
          setFleetAutoPinned(true);
          return prev.map(p => p.id === "FLEET" ? { ...p, pinned: true } : p);
        }
        return prev;
      });
    } else if (fleetAutoPinned) {
      setOpenPopups(prev => prev.map(p => p.id === "FLEET" ? { ...p, pinned: false } : p));
      setFleetAutoPinned(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinFleetHub]);

  useEffect(() => {
    try {
      window.localStorage.setItem(POPUP_LAYOUT_STORAGE_KEY, JSON.stringify(popupLayouts));
    } catch {
      // Private browsing/storage denial should not affect popup interaction.
    }
  }, [popupLayouts]);

  useEffect(() => {
    if (!collapsed || !openFlyout || typeof window === "undefined") return;
    const anchorRef = openFlyout === "RULER" ? rulerButtonRef : drawButtonRef;
    const updateAnchor = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (rect) setCollapsedFlyoutTop(rect.top + rect.height / 2);
    };
    updateAnchor();
    window.addEventListener("resize", updateAnchor);
    return () => window.removeEventListener("resize", updateAnchor);
  }, [collapsed, openFlyout]);

  const handleSelectAll    = () => onSelectMany(acs.map(a => a.id));
  const handleSelectAlarm  = () => onSelectMany(acs.filter(a => a.geofenceAlert || a.collisionAlert).map(a => a.id));
  const handleSelectLowBat = () => onSelectMany(
    acs.filter(a => Number.isFinite(a.battery) && a.battery < 20).map(a => a.id),
  );

  const closeTransientOverlays = () => {
    setOpenPopups(prev => prev.filter(p => p.pinned));
    setHudCfgOpen(false);
  };

  const updateCollapsedFlyoutAnchor = (anchorRef) => {
    if (!collapsed || !anchorRef.current || typeof window === "undefined") return;
    const rect = anchorRef.current.getBoundingClientRect();
    setCollapsedFlyoutTop(rect.top + rect.height / 2);
  };

  const toggleSubtoolFlyout = (id, anchorRef) => {
    closeTransientOverlays();
    updateCollapsedFlyoutAnchor(anchorRef);
    setOpenFlyout(f => f === id ? null : id);
  };

  const handleSelectToolClick = () => { closeTransientOverlays(); setOpenFlyout(null); onToggleSelectTool(); };
  const handleRulerMainClick  = () => toggleSubtoolFlyout("RULER", rulerButtonRef);
  const handleDrawMainClick   = () => toggleSubtoolFlyout("DRAW", drawButtonRef);
  const handleTargetClick     = () => { closeTransientOverlays(); setOpenFlyout(null); onToggleTargetDraw(); };
  const handleGcsClick        = () => { closeTransientOverlays(); setOpenFlyout(null); onToggleGcsDraw(); };
  const handleExpanderClick   = () => { closeTransientOverlays(); setOpenFlyout(null); onToggleExpander(); };
  const handleMeasureSubClick = (id) => { setOpenFlyout(null); onToggleMeasure(id); };
  const handleZoneSubClick    = () => { setOpenFlyout(null); onToggleZoneDraw(ZONE_KIND.RESTRICTED); };
  const handleStartZoneSubClick = () => { setOpenFlyout(null); onToggleZoneDraw(ZONE_KIND.GROUND_START); };
  const handleRouteSubClick   = () => { setOpenFlyout(null); onToggleRouteDraw(); };
  const handleTaxiSubClick    = () => { setOpenFlyout(null); onToggleTaxiDraw(); };
  const handleTakeoffSubClick = () => { setOpenFlyout(null); onToggleTakeoffDraw(); };
  const handleClimbSubClick   = () => { setOpenFlyout(null); onToggleClimbDraw(); };
  const handleLandingSubClick = () => { setOpenFlyout(null); onToggleLandingDraw(); };

  // Opening a popup keeps any PINNED popups around and drops the rest — pin
  // is the escape hatch for "let me compare two of these side by side".
  const openPopup = (id) => {
    setHudCfgOpen(false);
    setOpenFlyout(null);
    zCounterRef.current += 1;
    const z = zCounterRef.current;
    setOpenPopups(prev => {
      if (prev.some(p => p.id === id)) return prev.filter(p => p.id !== id);
      return [...prev.filter(p => p.pinned), { id, pinned: false, z }];
    });
  };
  const closePopup = (id) => setOpenPopups(prev => prev.filter(p => p.id !== id));
  const togglePin = (id) => {
    // A manual pin/unpin on Layers overrides whatever auto-pin bookkeeping
    // was in effect — from now on the user owns that pin state, so closing
    // the detail popup should no longer touch it.
    if (id === "LAYERS") setLayersAutoPinned(false);
    if (id === "FLEET") setFleetAutoPinned(false);
    setOpenPopups(prev => prev.map(p => p.id === id ? { ...p, pinned: !p.pinned } : p));
  };
  const focusPopup = (id) => {
    zCounterRef.current += 1;
    const z = zCounterRef.current;
    setOpenPopups(prev => prev.map(p => p.id === id ? { ...p, z } : p));
  };

  // Opening ANY layer-row detail popup pins the main Layers popup (if open)
  // so it can't be auto-closed while the operator is browsing options; the
  // pin is released again once the last detail popup closes — but only if
  // we were the one who set it (see layersAutoPinned above).
  const openLayerOptionDetail = (key) => {
    setOpenPopups(prev => {
      const layersEntry = prev.find(p => p.id === "LAYERS");
      if (layersEntry && !layersEntry.pinned) {
        setLayersAutoPinned(true);
        return prev.map(p => p.id === "LAYERS" ? { ...p, pinned: true } : p);
      }
      return prev;
    });
    setLayerOptionPopup(prev => (prev && prev.key === key ? prev : { key, pinned: false }));
  };
  const closeLayerOptionDetail = () => {
    setLayerOptionPopup(null);
    // Only release the auto-pin if the region filter popup isn't also
    // relying on it — otherwise closing one child detail popup would drop
    // the pin out from under the other still-open one.
    if (layersAutoPinned && !regionFilterPopup) {
      setOpenPopups(prev => prev.map(p => p.id === "LAYERS" ? { ...p, pinned: false } : p));
      setLayersAutoPinned(false);
    }
  };
  const toggleLayerOptionPin = () => setLayerOptionPopup(prev => prev ? { ...prev, pinned: !prev.pinned } : prev);

  // Region fetch-filter popup ({id, kind: "terrain" | "airport", pinned} |
  // null) — deliberately separate state/routing from layerOptionPopup above
  // rather than folding into LAYER_ROW_DEFS/LayerOptionDetail: those are
  // built around a single boolean visibility toggle, this is a whole nested
  // filter config plus a zone picker, different enough shape that sharing
  // the routing would mean bending both to fit neither well. It DOES mirror
  // layerOptionPopup's own pin-the-parent-Layers-popup behavior though (see
  // openRegionFilter/closeRegionFilter below) — the filter popup itself is a
  // separate portal, so without pinning Layers, clicking inside the filter
  // popup reads as an "outside click" on Layers and closes it out from under
  // the filter popup instead of the other way around.
  const regionFilterPopupIdRef = useRef(0);
  const [regionFilterPopup, setRegionFilterPopup] = useState(null);
  const openRegionFilter = (kind) => {
    const normalizedKind = kind === "airports" ? "airport" : kind;
    setOpenPopups(prev => {
      const layersEntry = prev.find(p => p.id === "LAYERS");
      if (layersEntry && !layersEntry.pinned) {
        setLayersAutoPinned(true);
        return prev.map(p => p.id === "LAYERS" ? { ...p, pinned: true } : p);
      }
      return prev;
    });
    setRegionFilterPopup(prev => {
      if (prev && prev.kind === normalizedKind) return prev;
      regionFilterPopupIdRef.current += 1;
      return { id: regionFilterPopupIdRef.current, kind: normalizedKind, pinned: false };
    });
  };
  const closeRegionFilter = () => {
    setRegionFilterPopup(null);
    if (layersAutoPinned && !layerOptionPopup) {
      setOpenPopups(prev => prev.map(p => p.id === "LAYERS" ? { ...p, pinned: false } : p));
      setLayersAutoPinned(false);
    }
  };
  const toggleRegionFilterPin = () => setRegionFilterPopup(prev => prev ? { ...prev, pinned: !prev.pinned } : prev);
  const toggleHudConfig = () => {
    setOpenPopups(prev => prev.filter(p => p.pinned));
    setOpenFlyout(null);
    setHudCfgOpen(open => !open);
  };
  const runAction = (id, fn) => { fn(); closePopup(id); };
  const rememberPopupLayout = (id, layout) => {
    setPopupLayouts(prev => ({ ...prev, [id]: { ...prev[id], ...layout } }));
  };
  // Accepts a plain patch object OR an updater `(prevHudConfig) => patch` for
  // fields that need to merge against the LATEST config (e.g. alertFilter) —
  // using the `hudConfig` prop directly here would read a stale snapshot if
  // two changes land in the same React batch (e.g. two quick toggle clicks).
  const setHudConfig = (patch) => onHudConfigChange(prev => ({
    ...prev, ...(typeof patch === "function" ? patch(prev) : patch),
  }));

  // Collapsed (44px) rail: icon only. Expanded: icon + visible label text
  // (not relying on hover tooltips to stay legible outdoors).
  const btnCls = (extra = "") => `tool-icon-btn ${!collapsed ? "tool-icon-btn--labeled" : ""} ${extra}`.trim();
  const Label = ({ children }) => !collapsed && <span className="tool-icon-btn__label">{children}</span>;
  const subBtnCls = (active = false) => `subtool-btn ${active ? "active" : ""}`.trim();
  const SubLabel = ({ children }) => !collapsed && <span className="subtool-btn__label">{children}</span>;

  const effectiveLayerVisibility = { ...DEFAULT_LAYER_VISIBILITY, ...layerVisibility };
  const enabledLayerCount = Object.values(effectiveLayerVisibility).filter(Boolean).length;
  // ROUTES badge/count covers all 5 draw kinds sharing the "route"
  // drawingStore type (bkz. ROUTES popup case'inin ayni gruplamasi).
  const allRoutesCount = routes.length + taxiRoutes.length + takeoffRoutes.length + climbRoutes.length + landingRoutes.length;
  const categoryCount = (id) => ({
    ZONES: zones.length, GCS: stations.length, ROUTES: allRoutesCount, TARGETS: targets.length,
    MEASUREMENTS: measurements.length, MARKERS: markers.length,
    MISSIONS: activeMissions.length, LAYERS: enabledLayerCount, LOITER: selCount, ALERTS: alertCount, FLEET: acs.length,
  }[id] ?? null);

  const collapsedSubtoolCount = openFlyout === "RULER" ? MEASURE_MODES.length : 3;
  const collapsedSubtoolHeight =
    COLLAPSED_SUBTOOL_PADDING_Y +
    collapsedSubtoolCount * COLLAPSED_SUBTOOL_BUTTON_SIZE +
    Math.max(0, collapsedSubtoolCount - 1) * COLLAPSED_SUBTOOL_GAP;
  const collapsedSubtoolTop = (() => {
    const fallbackTop = collapsedFlyoutTop ?? 96;
    if (typeof window === "undefined") return Math.max(48, fallbackTop);
    const minTop = COLLAPSED_SUBTOOL_EDGE_MARGIN + collapsedSubtoolHeight / 2;
    const maxTop = Math.max(minTop, window.innerHeight - COLLAPSED_SUBTOOL_EDGE_MARGIN - collapsedSubtoolHeight / 2);
    return Math.min(Math.max(fallbackTop, minTop), maxTop);
  })();

  const categoryRow = (items) => (
    <div className="category-row">
      {items.map(c => (
        <button
          key={c.id}
          className={`category-btn ${openPopups.some(p => p.id === c.id) ? "active" : ""}`}
          onClick={() => openPopup(c.id)}
          title={c.label}
        >
          <Icon name={c.icon} size={12}/>
          <span className="category-btn__label">{c.label}</span>
          {categoryCount(c.id) != null && <span className="category-btn__count">{categoryCount(c.id)}</span>}
        </button>
      ))}
    </div>
  );

  const toolIconRail = (
    <>
      <div className="tool-icon-row">
        <button className={btnCls(selectToolActive ? "active" : "")} data-tool="select" onClick={handleSelectToolClick} title="Select">
          <Icon name="select" size={13}/><Label>Select</Label>
        </button>
        <button
          ref={rulerButtonRef}
          className={btnCls(measureActive ? "active" : "")}
          data-tool="ruler"
          onClick={handleRulerMainClick}
          title="Ruler"
          aria-expanded={openFlyout === "RULER"}
          aria-controls="ruler-subtools"
        >
          <Icon name="ruler" size={13}/><Label>Ruler</Label>
        </button>
        {openFlyout === "RULER" && !collapsed && (
          <div id="ruler-subtools" className="subtool-group" data-tool="ruler">
            {MEASURE_MODES.map(mm => (
              <button
                key={mm.id}
                className={subBtnCls(measureActive && measureMode === mm.id)}
                data-tool="ruler"
                onClick={() => handleMeasureSubClick(mm.id)}
                title={mm.label}
              >
                <Icon name={mm.icon} size={12}/><SubLabel>{mm.label}</SubLabel>
              </button>
            ))}
          </div>
        )}
        <button className={btnCls(targetDrawActive ? "active" : "")} data-tool="target" onClick={handleTargetClick} title="Target">
          <Icon name="target" size={13}/><Label>Target</Label>
        </button>
        <button className={btnCls(gcsDrawActive ? "active" : "")} data-tool="gcs" onClick={handleGcsClick} title="Add Ground Control Station">
          <Icon name="hash" size={13}/><Label>GCS</Label>
        </button>
        <button
          ref={drawButtonRef}
          className={btnCls((zoneDrawActive || routeDrawActive || taxiDrawActive || takeoffDrawActive || climbDrawActive || landingDrawActive) ? "active" : "")}
          data-tool={zoneDrawActive ? "zone" : "route"}
          onClick={handleDrawMainClick}
          title="Draw"
          aria-expanded={openFlyout === "DRAW"}
          aria-controls="draw-subtools"
        >
          <Icon name="draw" size={13}/><Label>Draw</Label>
        </button>
        {openFlyout === "DRAW" && !collapsed && (
          <div id="draw-subtools" className="subtool-group" data-tool={routeDrawActive ? "route" : "zone"}>
            <button className={subBtnCls(zoneDrawActive && zonePendingKind === ZONE_KIND.RESTRICTED)} data-tool="zone" onClick={handleZoneSubClick} title="Draw No-Fly Zone">
              <Icon name="poly-shape" size={12}/><SubLabel>No-Fly Zone</SubLabel>
            </button>
            <button className={subBtnCls(zoneDrawActive && zonePendingKind === ZONE_KIND.GROUND_START)} data-tool="zone" onClick={handleStartZoneSubClick} title="Draw Staging Zone">
              <Icon name="poly-shape" size={12}/><SubLabel>Staging Zone</SubLabel>
            </button>
            <button
              className={subBtnCls(routeDrawActive)}
              data-tool="route"
              onClick={handleRouteSubClick}
              title={selCount === 0 ? "Draw route (saved even without a selection, assign it later)" : "Draw Custom Route"}
            >
              <Icon name="route" size={12}/><SubLabel>Custom Route</SubLabel>
            </button>
            <button
              className={subBtnCls(taxiDrawActive)}
              data-tool="taxi"
              onClick={handleTaxiSubClick}
              title={selCount === 0 ? "Draw taxi path (select aircraft first to dispatch)" : "Draw Taxi Path"}
            >
              <Icon name="route" size={12}/><SubLabel>Taxi</SubLabel>
            </button>
            <button
              className={subBtnCls(takeoffDrawActive)}
              data-tool="takeoff"
              onClick={handleTakeoffSubClick}
              title={selCount === 0 ? "Draw takeoff run: liftoff point, then where cruise altitude is reached (select aircraft first to dispatch)" : "Draw Takeoff Run"}
            >
              <Icon name="route" size={12}/><SubLabel>Takeoff</SubLabel>
            </button>
            <button
              className={subBtnCls(climbDrawActive)}
              data-tool="climb"
              onClick={handleClimbSubClick}
              title={selCount === 0 ? "Draw climb path (select aircraft first to dispatch)" : "Draw Climb Path"}
            >
              <Icon name="chart" size={12}/><SubLabel>Climb</SubLabel>
            </button>
            <button
              className={subBtnCls(landingDrawActive)}
              data-tool="landing"
              onClick={handleLandingSubClick}
              title={selCount === 0 ? "Draw landing approach: descent point(s), then the touchdown point (select aircraft first to dispatch)" : "Draw Landing Approach"}
            >
              <Icon name="route" size={12}/><SubLabel>Landing</SubLabel>
            </button>
          </div>
        )}
        <button className={btnCls(expanderOpen ? "active" : "")} data-tool="expander" onClick={handleExpanderClick} title="Expander — Timeline">
          <Icon name="expander" size={13}/><Label>Expander</Label>
        </button>
      </div>

    </>
  );

  const assetList = (items, render, emptyMsg) => (
    items.length === 0
      ? <div className="flyout-empty">{emptyMsg}</div>
      : <div className="flyout-list">{items.map(render)}</div>
  );

  // Same as assetList, but for a popup covering SEVERAL distinct kinds at
  // once sharing one underlying store type (Routes: plain Route/Taxi/
  // Takeoff/Climb all persist as drawingStore "route" entries, see
  // useRouteTool.js's commandType comment) — one clickable, collapsible
  // header per non-empty group (icon + label + count on the left, a
  // chevron on the right — bkz. collapsedGroups/toggleGroupCollapsed),
  // each followed by its own rows unless collapsed. Falls back to emptyMsg
  // only when EVERY group is empty. Unlike assetList, `items` here are
  // ALREADY-RENDERED rows (each group needs its own onEdit/onRemove/
  // onSendToSelection, so the caller renders per group before handing the
  // JSX in — there's no single shared render function).
  const groupedAssetList = (groups, emptyMsg) => {
    const nonEmpty = groups.filter(g => g.items.length > 0);
    if (nonEmpty.length === 0) return <div className="flyout-empty">{emptyMsg}</div>;
    return (
      <div className="flyout-list">
        {nonEmpty.map(group => {
          const isCollapsed = collapsedGroups.has(group.label);
          return (
            <div key={group.label}>
              <button
                type="button"
                className="flyout-group-title flyout-group-title--collapsible"
                onClick={() => toggleGroupCollapsed(group.label)}
                aria-expanded={!isCollapsed}
                title={isCollapsed ? `Show ${group.label}` : `Hide ${group.label}`}
              >
                <span className="flyout-group-title__lead">
                  {group.icon && (
                    <span style={group.color ? { color: group.color } : undefined}>
                      <Icon name={group.icon} size={11}/>
                    </span>
                  )}
                  <span>{group.label} ({group.items.length})</span>
                </span>
                <Icon name={isCollapsed ? "chevron-down" : "chevron-up"} size={11}/>
              </button>
              {!isCollapsed && group.items}
            </div>
          );
        })}
      </div>
    );
  };

  // Live per-layer counts/breakdowns for the Layers row detail popups — only
  // populated for layers whose source data already lives in this component's
  // scope (airports/airspaces/grid load their own data deep inside their map
  // layer components, so they're left as description-only).
  const layerCounts = {
    zones: zones.length, routes: allRoutesCount, targets: targets.length,
    measurements: measurements.length, markers: markers.length,
    gcs: stations.length, gcsCoverage: stations.length,
    fleetConflicts: fleetValidation.conflicts.length,
  };
  const layerBreakdowns = {
    // Kind split, plus (only when at least one Staging Zone has a capacity
    // set) a distinct "how many are actually full" stat — a piece of
    // content-specific insight no other layer here has an equivalent of,
    // since capacity is a concept unique to Staging Zones.
    zones: (() => {
      const kindCounts = zones.reduce((acc, z) => {
        const label = zoneKindOf(z) === ZONE_KIND.GROUND_START ? "Staging Zones" : "No-Fly Zones";
        acc[label] = (acc[label] ?? 0) + 1;
        return acc;
      }, {});
      const entries = Object.entries(kindCounts);
      const stagingWithCapacity = zones.filter(z => zoneKindOf(z) === ZONE_KIND.GROUND_START && z.properties?.maxAircraftCapacity != null);
      if (stagingWithCapacity.length > 0) {
        const atCapacity = stagingWithCapacity.filter(z =>
          acs.filter(a => a.assignedStartZoneId === z.id).length >= z.properties.maxAircraftCapacity).length;
        entries.push(["At/Over Capacity", `${atCapacity} of ${stagingWithCapacity.length}`]);
      }
      return entries;
    })(),
    targets: Object.entries(targets.reduce((acc, t) => {
      const level = TARGET_IMPORTANCE_LEVELS.find(l => l.id === t.properties?.importance);
      const label = level?.label ?? "Unclassified";
      acc[label] = (acc[label] ?? 0) + 1;
      return acc;
    }, {})),
    measurements: Object.entries(measurements.reduce((acc, m) => {
      const label = MEASURE_MODES.find(mode => mode.id === m.properties?.kind)?.label ?? m.properties?.kind ?? "Other";
      acc[label] = (acc[label] ?? 0) + 1;
      return acc;
    }, {})),
    // Designation x state — the two dimensions that actually distinguish one
    // GCS from another operationally.
    gcs: Object.entries(stations.reduce((acc, g) => {
      const designation = g.properties?.designation === "BACKUP" ? "Backup" : "Primary";
      const state = g.properties?.operationalState === "INACTIVE" ? "Inactive" : "Active";
      const label = `${designation} · ${state}`;
      acc[label] = (acc[label] ?? 0) + 1;
      return acc;
    }, {})),
    // Severity is the one dimension that actually matters for a conflicts
    // layer — count/kind breakdowns (as used elsewhere) don't apply since
    // every entry here already IS a single flat list of findings.
    fleetConflicts: Object.entries(fleetValidation.counts || {})
      .filter(([, value]) => value > 0)
      .map(([severity, value]) => [severity.charAt(0).toUpperCase() + severity.slice(1), value]),
  };
  layerBreakdowns.gcsCoverage = layerBreakdowns.gcs;
  // Raw entity arrays behind the Layers detail popup's "Jump to" preview
  // list (see LAYER_ITEM_ADAPTERS) — same scope restriction as layerCounts
  // above, hence no entry for airports/airspaces/grid.
  const layerRowSources = {
    zones, routes, targets, measurements, markers, gcs: stations, gcsCoverage: stations,
  };

  // Returns { title, body } for the active popup id.
  const getPopupContent = (id) => {
    switch (id) {
      case "ZONES": {
        // Grouped by zoneKind (bkz. config/zoneKinds.js) the same way the
        // Routes popup groups by commandType — each kind's own icon/color
        // already exists there (ZONE_KIND_DEFAULTS), so the group header
        // matches the kind's map color for free. The per-row " · Staging
        // Zone" suffix the old flat list needed is gone: the group heading
        // already says which kind these are.
        const renderZoneRow = (z) => {
          const locked = !!z.properties?.locked;
          return (
            <AssetRow key={z.id}
              swatch={z.properties.color}
              title={z.properties.name || z.id.replace("zone-", "ZONE-")}
              meta={`${z.coordinates.length} pts${locked ? " · Locked" : ""}`}
              onClick={() => onEditZone(z.id)}
              onDelete={() => onRemoveZone(z.id)}
              actions={[
                {
                  // "Lock down" a zone so selecting the aircraft parked
                  // inside/near it (click or box-select) no longer ALSO
                  // selects/opens the zone itself by mistake — see
                  // useLeftClickTool.js's isZoneLocked guards. The zone
                  // stays fully visible and its aircraft still select
                  // normally; only its OWN click/box selection is skipped
                  // until unlocked again from here.
                  icon: locked ? "lock" : "lock-open",
                  active: locked,
                  title: locked
                    ? "Unlock (allow selecting this zone on the map again)"
                    : "Lock (skip this zone when selecting aircraft near/inside it)",
                  onClick: () => onSaveZone(z.id, { properties: { locked: !locked } }),
                },
                { icon: "locate", title: "Go to location", onClick: () => onGoToLocation(z.coordinates) },
              ]}
            />
          );
        };
        return { title: "Zones", body: groupedAssetList(
          Object.values(ZONE_KIND).map(kind => ({
            label: ZONE_KIND_LABELS[kind],
            icon: ZONE_KIND_DEFAULTS[kind].icon,
            color: ZONE_KIND_DEFAULTS[kind].color,
            items: zones.filter(z => zoneKindOf(z) === kind).map(renderZoneRow),
          })),
        "No zones drawn yet.") };
      }
      case "GCS": {
        return { title: "Ground Control Stations", body: assetList(stations, g => {
          const gcsLocked = !!g.properties?.locked;
          return (
            <AssetRow key={g.id}
              title={g.properties.callsign || g.properties.name || g.id.toUpperCase()}
              meta={`${g.properties.operationalState || "ACTIVE"} - ${g.properties.designation || "PRIMARY"}${gcsLocked ? " · Locked" : ""}`}
              onClick={() => onEditGcs(g.id)}
              onDelete={() => onRemoveGcs(g.id)}
              actions={[
                // Same "lock down" idea as the Zones popup (see
                // useLeftClickTool.js's isHitLocked) — clicking near an
                // aircraft parked next to a GCS marker no longer opens this
                // station's own popup by mistake while it's locked.
                {
                  icon: gcsLocked ? "lock" : "lock-open",
                  active: gcsLocked,
                  title: gcsLocked
                    ? "Unlock (allow selecting this station on the map again)"
                    : "Lock (skip this station when selecting aircraft near it)",
                  onClick: () => onSaveGcs(g.id, { properties: { locked: !gcsLocked } }),
                },
                { icon: "locate", title: "Go to location", onClick: () => onGoToLocation(g.position) },
              ]}
            />
          );
        }, "No GCS locations placed yet.") };
      }
      case "GCS_DASHBOARD": {
        // Standalone Ground Ops summary — "GCS should hold the information
        // of takeoffs/landings... how many aircraft parked at staging vs in
        // the sky". Deliberately its OWN popup (see ASSET_CATEGORIES'
        // GCS_DASHBOARD entry), independent of the Stations list above.
        // fleetStatus (engine/fleetReconciliation.js#mergeFleetAircraft)
        // already distinguishes a live/dispatched aircraft ("CONNECTED",
        // receiving real telemetry from an active mission — "UNCONFIGURED"
        // is the same live-telemetry case for an aircraft with no fleet
        // match) from an idle one ("CONFIGURED"/"AWAITING_TELEMETRY") — no
        // new position/zone-membership computation needed, this is exactly
        // "airborne" for this purpose. assignedStartZoneId is the SAME
        // field the Zones popup's own capacity check already uses.
        const isAirborne = (a) => a.fleetStatus === "CONNECTED" || a.fleetStatus === "UNCONFIGURED";
        const airborneCount = acs.filter(isAirborne).length;
        const startZones = zones.filter(z => zoneKindOf(z) === ZONE_KIND.GROUND_START);
        const stagingByZone = startZones.map(z => ({
          id: z.id,
          name: z.properties?.name || z.id.replace("zone-", "ZONE-"),
          count: acs.filter(a => !isAirborne(a) && a.assignedStartZoneId === z.id).length,
          capacity: z.properties?.maxAircraftCapacity ?? null,
          coordinates: z.coordinates,
          locked: !!z.properties?.locked,
        }));
        const unassignedParkedCount = acs.filter(a => !isAirborne(a) && !a.assignedStartZoneId && a.fleetStatus !== "DISABLED").length;
        const totalStagedCount = stagingByZone.reduce((sum, z) => sum + z.count, 0) + unassignedParkedCount;
        const GROUND_OPS_EVENT_LABEL = { TAKEOFF_ISSUED: "Takeoff", LANDING_ISSUED: "Landing", LANDED: "Landed" };

        // Recent Activity — search (aircraft id or event label) + type
        // filter, applied BEFORE capping to the last 15 so a search can
        // reach further back than the default "most recent 15" would show;
        // sort toggle only reorders those 15, it doesn't change WHICH 15
        // match (bkz. useBackendTelemetryEngine.js#groundOpsLogRef, session-
        // local, capped at MAX_GROUND_OPS_LOG_ENTRIES=200 — not a persisted
        // history).
        const gcsLogSearchLower = gcsLogSearch.trim().toLowerCase();
        const logMatches = (entry) => {
          if (gcsLogTypeFilter !== "ALL" && entry.type !== gcsLogTypeFilter) return false;
          if (!gcsLogSearchLower) return true;
          const label = (GROUND_OPS_EVENT_LABEL[entry.type] ?? entry.type).toLowerCase();
          return label.includes(gcsLogSearchLower) || entry.aircraftIds.some(id => String(id).includes(gcsLogSearchLower));
        };
        const filteredLog = (groundOpsLogRef?.current ?? []).filter(logMatches);
        const recentMatches = filteredLog.slice(-15);
        const recentLog = gcsLogSortAsc ? recentMatches : [...recentMatches].reverse();
        const totalLogCount = groundOpsLogRef?.current?.length ?? 0;

        const stationsCollapsed = collapsedGroups.has("GCS_DASHBOARD_STATIONS");
        const stagingCollapsed = collapsedGroups.has("GCS_DASHBOARD_STAGING");
        const logCollapsed = collapsedGroups.has("GCS_DASHBOARD_LOG");
        // Every section header now carries the SAME two things — a leading
        // icon (matching that section's own sidebar/popup iconography, so
        // it's scannable at a glance) and a count badge (previously only
        // Stations/Recent Activity had one; Staging Zones had neither) —
        // one consistent visual language across the whole popup instead of
        // three ad hoc header styles.
        const sectionHeader = (label, key, icon, count = null) => (
          <button
            type="button"
            className="flyout-group-title flyout-group-title--collapsible"
            onClick={() => toggleGroupCollapsed(key)}
            aria-expanded={!collapsedGroups.has(key)}
          >
            <span className="flyout-group-title__lead">
              <Icon name={icon} size={12}/>
              <span>{label}</span>
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {count != null && count > 0 && <span className="category-btn__count">{count}</span>}
              <Icon name={collapsedGroups.has(key) ? "chevron-down" : "chevron-up"} size={11}/>
            </span>
          </button>
        );

        return { title: "GCS Dashboard", width: GCS_DASHBOARD_WIDTH, body: (
          <>
            <div style={{ display: "flex", gap: 6, padding: "8px 8px 0" }}>
              <div className="gcs-stat-tile">
                <span className="gcs-stat-tile__val">{airborneCount}</span>
                <span className="gcs-stat-tile__label">Airborne</span>
              </div>
              <div className="gcs-stat-tile">
                <span className="gcs-stat-tile__val">{totalStagedCount}</span>
                <span className="gcs-stat-tile__label">Staged</span>
              </div>
              <div className="gcs-stat-tile">
                <span className="gcs-stat-tile__val">{airborneCount + totalStagedCount}</span>
                <span className="gcs-stat-tile__label">Total</span>
              </div>
            </div>

            {sectionHeader("Stations", "GCS_DASHBOARD_STATIONS", "hash", stations.length)}
            {!stationsCollapsed && (
              <div style={{ padding: "0 8px" }}>
                {assetList(stations, g => {
                  const gcsLocked = !!g.properties?.locked;
                  return (
                    <AssetRow key={g.id}
                      title={g.properties.callsign || g.properties.name || g.id.toUpperCase()}
                      meta={`${g.properties.operationalState || "ACTIVE"} - ${g.properties.designation || "PRIMARY"}${gcsLocked ? " · Locked" : ""}`}
                      onClick={() => onEditGcs(g.id)}
                      onDelete={() => onRemoveGcs(g.id)}
                      actions={[
                        // Same lock toggle as the standalone GCS (Stations)
                        // popup — kept in sync here too, since this is the
                        // dashboard the user is most likely already looking
                        // at when locking a station to avoid selecting it
                        // by mistake while box-selecting nearby aircraft.
                        {
                          icon: gcsLocked ? "lock" : "lock-open",
                          active: gcsLocked,
                          title: gcsLocked
                            ? "Unlock (allow selecting this station on the map again)"
                            : "Lock (skip this station when selecting aircraft near it)",
                          onClick: () => onSaveGcs(g.id, { properties: { locked: !gcsLocked } }),
                        },
                        { icon: "locate", title: "Go to location", onClick: () => onGoToLocation(g.position) },
                      ]}
                    />
                  );
                }, "No GCS locations placed yet.")}
              </div>
            )}

            {sectionHeader("Staging Zones", "GCS_DASHBOARD_STAGING", "zone-staging", stagingByZone.length)}
            {!stagingCollapsed && (
              <div style={{ padding: "0 8px" }}>
                {stagingByZone.length === 0 && unassignedParkedCount === 0 && (
                  <div className="swarm-create__member-battery" style={{ padding: "4px 0" }}>No staging zones drawn yet.</div>
                )}
                {stagingByZone.map(z => (
                  <div className="report-row" key={z.id}>
                    <span className="report-row__label">{z.name}{z.locked ? " · Locked" : ""}</span>
                    <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span className="report-row__val">{z.count}{z.capacity != null ? ` / ${z.capacity}` : ""}</span>
                      <button
                        type="button"
                        className={`asset-row__action ${z.locked ? "active" : ""}`.trim()}
                        style={{ padding: "0 5px" }}
                        title={z.locked
                          ? "Unlock (allow selecting this zone on the map again)"
                          : "Lock (skip this zone when selecting aircraft near/inside it)"}
                        onClick={() => onSaveZone(z.id, { properties: { locked: !z.locked } })}
                      >
                        <Icon name={z.locked ? "lock" : "lock-open"} size={11}/>
                      </button>
                      <button
                        type="button"
                        className="asset-row__action"
                        style={{ padding: "0 5px" }}
                        title="Go to zone"
                        onClick={() => onGoToLocation(z.coordinates)}
                      >
                        <Icon name="locate" size={11}/>
                      </button>
                    </span>
                  </div>
                ))}
                {unassignedParkedCount > 0 && (
                  <div className="report-row">
                    <span className="report-row__label">Parked (no staging zone)</span>
                    <span className="report-row__val">{unassignedParkedCount}</span>
                  </div>
                )}
              </div>
            )}

            {sectionHeader("Recent Activity", "GCS_DASHBOARD_LOG", "chart", totalLogCount)}
            {!logCollapsed && (
              <div style={{ padding: "0 8px" }}>
                {totalLogCount === 0 ? (
                  <div className="swarm-create__member-battery" style={{ padding: "4px 0" }}>No takeoffs or landings yet this session.</div>
                ) : (
                  <>
                    <input
                      className="context-menu__input"
                      type="text"
                      placeholder="Search by aircraft id…"
                      value={gcsLogSearch}
                      onChange={e => setGcsLogSearch(e.target.value)}
                      style={{ marginBottom: 6 }}
                    />
                    <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
                      {[["ALL", "All"], ["TAKEOFF_ISSUED", "Takeoff"], ["LANDING_ISSUED", "Landing"], ["LANDED", "Landed"]].map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          className={`btn subtle small${gcsLogTypeFilter === value ? " active" : ""}`}
                          onClick={() => setGcsLogTypeFilter(value)}
                        >
                          {label}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="btn subtle small"
                        style={{ marginLeft: "auto" }}
                        title={gcsLogSortAsc ? "Oldest first" : "Newest first"}
                        onClick={() => setGcsLogSortAsc(v => !v)}
                      >
                        <Icon name={gcsLogSortAsc ? "chevron-up" : "chevron-down"} size={11}/>
                      </button>
                    </div>
                    {recentLog.length === 0 ? (
                      <div className="swarm-create__member-battery" style={{ padding: "4px 0" }}>No matching activity.</div>
                    ) : recentLog.map((entry, i) => (
                      <div className="report-row" key={i}>
                        <span className="report-row__label">
                          <time>{new Date(entry.at).toLocaleTimeString("en-GB", { hour12: false })}</time> {GROUND_OPS_EVENT_LABEL[entry.type] ?? entry.type}
                        </span>
                        <span className="report-row__val">{entry.aircraftIds.length} UAV{entry.aircraftIds.length > 1 ? "s" : ""}</span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </>
        ) };
      }
      case "ROUTES": {
        // Route/Taxi/Takeoff/Climb all persist as drawingStore "route"
        // entries (bkz. useRouteTool.js'in commandType yorumu) — each drawn
        // via its own tool instance, so each needs its OWN onEdit/onRemove/
        // onSendToSelection here, grouped under its own heading rather than
        // mixed into one undifferentiated list.
        const renderRouteRow = (r, { onEdit, onRemove, onSendToSelection, idPrefix }) => {
          const preflight = routePreflightById[r.id];
          const warningCount = preflight?.warnings?.length ?? 0;
          const meta = `${r.coordinates.length} pts${warningCount ? ` · ${warningCount} warning${warningCount > 1 ? "s" : ""}` : ""}`;
          const isExpanded = expandedRouteIds.has(r.id);
          return (
            <div key={r.id}>
              <AssetRow
                title={r.properties.name || r.id.replace("route-", `${idPrefix}-`)}
                meta={meta}
                onClick={() => onEdit(r.id)}
                onDelete={() => onRemove(r.id)}
                actions={[
                  {
                    icon: isExpanded ? "chevron-up" : "chevron-down",
                    title: isExpanded ? "Hide waypoints" : "Show waypoints",
                    active: isExpanded,
                    onClick: () => toggleRouteExpanded(r.id),
                  },
                  { icon: "locate", title: "Go to location", onClick: () => onGoToLocation(r.coordinates) },
                  selCount > 0 && {
                    icon: "plane-send",
                    title: `Send ${selCount} selected UAV${selCount > 1 ? "s" : ""} to this route`,
                    onClick: () => onSendToSelection(r.coordinates),
                  },
                ].filter(Boolean)}
              />
              {isExpanded && (
                <div className="flyout-sublist">
                  {r.coordinates.map((point, i) => (
                    <div
                      key={i}
                      className="asset-row asset-row--sub"
                      onClick={() => { onEdit(r.id); onGoToLocation(point); }}
                      title="Open this route and center the camera on this waypoint"
                    >
                      <div className="asset-row__body asset-row__body--clickable">
                        <span className="asset-row__main">
                          <span className="asset-row__title">Point {i + 1}</span>
                          <span className="asset-row__meta">{point[0].toFixed(5)}, {point[1].toFixed(5)}</span>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        };
        // Same colors as the map lines themselves (bkz.
        // engine/routeDrawStyle.js's COMMAND_TYPE_STYLE) — routed through the
        // matching CSS custom property instead of a locally re-typed hex
        // literal, so this swatch can't drift out of sync with the map line
        // it represents.
        return { title: "Routes", body: groupedAssetList([
          {
            label: "Route", icon: "route", color: "var(--c-phase-route)", items: routes,
            render: r => renderRouteRow(r, { onEdit: onEditRoute, onRemove: onRemoveRoute, onSendToSelection: onSendRouteToSelection, idPrefix: "ROUTE" }),
          },
          {
            label: "Taxi", icon: "route", color: "var(--c-phase-taxi)", items: taxiRoutes,
            render: r => renderRouteRow(r, { onEdit: onEditTaxi, onRemove: onRemoveTaxi, onSendToSelection: onSendTaxiToSelection, idPrefix: "TAXI" }),
          },
          {
            label: "Takeoff", icon: "route", color: "var(--c-phase-takeoff)", items: takeoffRoutes,
            render: r => renderRouteRow(r, { onEdit: onEditTakeoff, onRemove: onRemoveTakeoff, onSendToSelection: onSendTakeoffToSelection, idPrefix: "TAKEOFF" }),
          },
          {
            label: "Climb", icon: "route", color: "var(--c-phase-climb)", items: climbRoutes,
            render: r => renderRouteRow(r, { onEdit: onEditClimb, onRemove: onRemoveClimb, onSendToSelection: onSendClimbToSelection, idPrefix: "CLIMB" }),
          },
          {
            label: "Landing", icon: "route", color: "var(--c-phase-landing)", items: landingRoutes,
            render: r => renderRouteRow(r, { onEdit: onEditLanding, onRemove: onRemoveLanding, onSendToSelection: onSendLandingToSelection, idPrefix: "LANDING" }),
          },
        ].map(g => ({ ...g, items: g.items.map(g.render) })), "No routes drawn yet.") };
      }
      case "LAYERS":
        return { title: "Layers", width: LAYERS_POPUP_WIDTH, body: (
          <LayerManager
            visibility={effectiveLayerVisibility}
            onChange={(key, value) => onLayerVisibilityChange({ ...effectiveLayerVisibility, [key]: value })}
            presets={LAYER_PRESETS}
            onApplyPreset={(preset) => onApplyLayerPreset({ ...DEFAULT_LAYER_VISIBILITY, ...preset.visibility })}
            snapToGeometry={snapToGeometry}
            onSnapToGeometryChange={onSnapToGeometryChange}
            counts={layerCounts}
            activeDetailKey={layerOptionPopup?.key ?? null}
            activeRegionFilterKind={regionFilterPopup?.kind ?? null}
            onOpenDetail={openLayerOptionDetail}
            onOpenRegionFilter={openRegionFilter}
            terrainFilterEnabled={hudConfig.terrainRegionFilter?.enabled ?? false}
            terrainFilterCount={(hudConfig.terrainRegionFilter?.presetIds?.length ?? 0) + (hudConfig.terrainRegionFilter?.customAreaIds?.length ?? 0)}
            airportFilterEnabled={hudConfig.airportRegionFilter?.enabled ?? false}
            airportFilterCount={(hudConfig.airportRegionFilter?.presetIds?.length ?? 0) + (hudConfig.airportRegionFilter?.customAreaIds?.length ?? 0)}
          />
        ) };
      case "LOITER":
        return { title: "Loiter Control", body: (
          <LoiterControl
            selectedCount={selCount}
            routes={routes}
            commandEnabled={Boolean(commandCapabilities.loiter)}
            commandUnavailableReason={commandCapabilities.reason}
            onStartCircular={onStartCircularLoiter}
            onStartFreeform={onStartFreeformLoiter}
            onStop={onStopLoiter}
          />
        ) };
      case "TARGETS":
        return { title: "Targets", body: assetList(targets, t => {
          const level = TARGET_IMPORTANCE_LEVELS.find(l => l.id === t.properties.importance);
          return (
            <AssetRow key={t.id}
              swatch={t.properties.color}
              title={t.properties.name || t.id}
              meta={level?.label ?? "—"}
              onClick={() => onGoToLocation(t.coordinates)}
              onDelete={() => onRemoveTarget(t.id)}
              actions={[{ icon: "locate", title: "Go to location", onClick: () => onGoToLocation(t.coordinates) }]}
            />
          );
        }, "No targets marked yet.") };
      case "MEASUREMENTS": {
        // Grouped by properties.kind (LINEAR/AREA/CIRCLE — bkz. MEASURE_MODES
        // above) the same way the Routes popup groups by commandType. Unlike
        // Route/Taxi/Takeoff/Climb, MeasureLayer.jsx doesn't color-differentiate
        // by kind on the map (one MEASURE_COLOR for all three), so every group
        // here shares that same color — kept as plain CSS hex rather than
        // importing MeasureLayer.jsx's Cesium.Color version.
        const renderMeasurementRow = (m) => (
          <AssetRow key={m.id}
            title={m.id.replace("measurement-", "MEASURE-")}
            meta={measurementLabel(m, hudConfig.drawingGeometryMode, hudConfig.enforceDrawingBoundaryRules)}
            onClick={() => onGoToLocation(m.coordinates)}
            onDelete={() => onRemoveMeasurement(m.id)}
            actions={[{ icon: "locate", title: "Go to location", onClick: () => onGoToLocation(m.coordinates) }]}
          />
        );
        const knownKinds = new Set(MEASURE_MODES.map(mm => mm.id));
        return { title: "Measurements", body: groupedAssetList([
          ...MEASURE_MODES.map(mm => ({
            label: mm.label, icon: mm.icon, color: "#ff9d00",
            items: measurements.filter(m => m.properties?.kind === mm.id).map(renderMeasurementRow),
          })),
          {
            label: "Other", icon: "ruler", color: "#ff9d00",
            items: measurements.filter(m => !knownKinds.has(m.properties?.kind)).map(renderMeasurementRow),
          },
        ], "No measurements yet.") };
      }
      case "MARKERS":
        return { title: "Markers", body: assetList(markers, mk => (
          <AssetRow key={mk.id}
            title={mk.properties.label || mk.id.replace("marker-", "MARKER-")}
            onClick={() => onGoToLocation(mk.coordinates)}
            onDelete={() => onRemoveMarker(mk.id)}
            actions={[{ icon: "locate", title: "Go to location", onClick: () => onGoToLocation(mk.coordinates) }]}
          />
        ), "No markers placed yet.") };
      case "MISSIONS":
        return { title: "Missions", body: assetList(activeMissions, m => (
          <div key={m.id} className="mission-item clickable" onClick={() => onGoToLocation(m.target)}>
            <div className="mission-item__header">
              <span className="mission-item__name">MISSION-{m.id}</span>
              <span className="mission-item__count">{m.aircraftCount} aircraft</span>
            </div>
            <div className="mission-item__sub">{m.target[0].toFixed(4)}, {m.target[1].toFixed(4)}</div>
            <div className="mission-item__progress-bar">
              <div className="mission-item__progress-fill" style={{ width:`${Math.round(m.progress * 100)}%` }}/>
            </div>
            <div className="mission-item__footer">
              <span>{Math.round(m.progress * 100)}%</span>
              <span>ETA: {formatEta(m.etaSeconds)}</span>
            </div>
          </div>
        ), "No active missions.") };
      case "ALERTS":
        return { title: "Alerts", body: <AlertStrip logRef={alertLogRef} full max={50} filter={hudConfig.alertFilter}/> };
      case "HISTORY":
        // Unreachable while the SYSTEM_CATEGORIES entry above stays removed —
        // kept intact (not deleted) so the feature can be restored by
        // un-commenting that one array entry, with no other change needed.
        // Callers destructure {title, body, width} directly (no null-check),
        // so this returns an empty object rather than null/undefined.
        return {};
      case "ACTIONS": {
        // Perf fix — these two used to be unconditional top-level consts,
        // recomputed via a full acs.filter() pass on EVERY SidePanel render
        // (up to 5Hz, for the whole session) even though they're only ever
        // displayed here, inside this one popup. Moved into getPopupContent
        // so they only run when this specific case actually executes (i.e.
        // only while the Actions popup is open — see openPopups.map below).
        const alarmedCount = acs.filter(a => a.geofenceAlert || a.collisionAlert).length;
        const lowBatCount = acs.filter(a => Number.isFinite(a.battery) && a.battery < 20).length;
        return { title: "Actions", body: (
          <div className="flyout-list" style={{ padding: 4 }}>
            <button className="sidebar-popup__item" onClick={() => runAction("ACTIONS", handleSelectAll)}>
              <Icon name="checkall" size={12}/> Select All <span className="sidebar-popup__meta">{acs.length}</span>
            </button>
            <button className="sidebar-popup__item" onClick={() => runAction("ACTIONS", handleSelectAlarm)}>
              <Icon name="warning" size={12}/> Select Alarmed <span className="sidebar-popup__meta">{alarmedCount}</span>
            </button>
            <button className="sidebar-popup__item" onClick={() => runAction("ACTIONS", handleSelectLowBat)}>
              <Icon name="battery-low" size={12}/> Select Low Battery <span className="sidebar-popup__meta">{lowBatCount}</span>
            </button>
            <div className="sidebar-popup__divider"/>
            <button className="sidebar-popup__item" onClick={() => runAction("ACTIONS", onOpenReport)}>
              <Icon name="blackbox" size={12}/> Black Box Report
            </button>
            <button className="sidebar-popup__item" onClick={() => runAction("ACTIONS", onSaveDrawings)}>
              <Icon name="save" size={12}/> Save Drawings
            </button>
            <button className="sidebar-popup__item" onClick={() => runAction("ACTIONS", onLoadDrawings)}>
              <Icon name="load" size={12}/> Load Drawings
            </button>
          </div>
        ) };
      }
      case "FLEET":
        return { title: "Fleet Management", width: FLEET_HUB_WIDTH, body: (
          <div className="flyout-list">
            <OperationalFeedBadge
              wsStatus={wsStatus}
              telemetryUrl={telemetryUrl}
              mavlinkSupport={mavlinkSupport}
              commandCapabilities={commandCapabilities}
            />

            <div className="stat-grid stat-grid--flyout">
              <div className="stat-card">
                <div className="stat-card__label">Total</div>
                <div className="stat-card__value accent">{acs.length}</div>
              </div>
              <div className={`stat-card ${selCount > 0 ? "danger" : ""}`}>
                <div className="stat-card__label">Selected</div>
                <div className={`stat-card__value ${selCount > 0 ? "danger" : ""}`}>{selCount}</div>
              </div>
              <div className={`stat-card ${movingCount > 0 ? "warning" : "success"}`}>
                <div className="stat-card__label">En Route</div>
                <div className={`stat-card__value ${movingCount > 0 ? "warning" : "success"}`}>{movingCount}</div>
              </div>
              <div className={`stat-card ${alertCount > 0 ? "danger" : ""}`}>
                <div className="stat-card__label">Alerts</div>
                <div className={`stat-card__value ${alertCount > 0 ? "danger" : ""}`}>{alertCount}</div>
              </div>
            </div>

            <CenterOfMassStat acs={acs} centerOfMassRef={centerOfMassRef} swarmNames={swarmNames}/>

            <FleetHubSection
              acs={acs}
              stations={stations}
              zones={zones}
              fleetStore={fleetStore}
              validation={fleetValidation}
              history={fleetHistory}
              onSaveFleet={onSaveFleet}
              onLoadFleet={onLoadFleet}
              onImportAircraftJSON={onImportAircraftJSON}
              onDownloadAircraftTemplate={onDownloadAircraftTemplate}
              onCreateAircraft={onCreateAircraft}
              onEditAircraft={onEditAircraft}
              onRemoveGcs={onRemoveGcs}
              onEditGcs={onEditGcs}
              onToggleGcsDraw={onCreateGcsFleet ?? onToggleGcsDraw}
              onOpenSwarmCreate={onOpenSwarmCreate}
              onInspectSwarm={onInspectSwarm}
              onSelectAircraft={onSelectAircraft}
              onGoToLocation={onGoToLocation}
              selCount={selCount}
              onToggleStartZoneDraw={onCreateStartZoneFleet ? () => { setOpenFlyout(null); onCreateStartZoneFleet(); } : handleStartZoneSubClick}
              onEditZone={onEditZoneFleet ?? onEditZone}
              selectedIds={selectedIds}
              onToggleAircraftSelection={onToggleAircraftSelection}
              onBulkUpdateFleet={onBulkUpdateFleet}
              onBulkDeleteFleet={onBulkDeleteFleet}
              onAllocateAircraftSystemIds={onAllocateAircraftSystemIds}
              safetyRules={safetyRules}
              onSafetyRulesChange={onSafetyRulesChange}
            />
          </div>
        ) };
      default:
        return { title: "", body: null };
    }
  };

  const collapsedSubtools = collapsed && openFlyout && typeof document !== "undefined"
    ? createPortal(
      <div
        className={`collapsed-subtools collapsed-subtools--${openFlyout.toLowerCase()} ${(openPopups.some(p => p.pinned) || anyDetailsPanelOpen) ? "collapsed-subtools--priority" : ""}`}
        style={{
          left: SIDEBAR_WIDTH.collapsed + 6,
          top: collapsedSubtoolTop,
        }}
        role="toolbar"
        aria-label={`${openFlyout === "RULER" ? "Ruler" : "Draw"} subtools`}
      >
        {openFlyout === "RULER" && MEASURE_MODES.map(mm => (
          <button
            key={mm.id}
            className={`collapsed-subtool-btn ${measureActive && measureMode === mm.id ? "active" : ""}`.trim()}
            data-tool="ruler"
            onClick={() => handleMeasureSubClick(mm.id)}
            title={mm.label}
            aria-label={mm.label}
          >
            <Icon name={mm.icon} size={13}/>
          </button>
        ))}
        {openFlyout === "DRAW" && (
          <>
            <button
              className={`collapsed-subtool-btn ${zoneDrawActive && zonePendingKind === ZONE_KIND.RESTRICTED ? "active" : ""}`.trim()}
              data-tool="zone"
              onClick={handleZoneSubClick}
              title="Draw No-Fly Zone"
              aria-label="Draw No-Fly Zone"
            >
              <Icon name="poly-shape" size={13}/>
            </button>
            <button
              className={`collapsed-subtool-btn ${zoneDrawActive && zonePendingKind === ZONE_KIND.GROUND_START ? "active" : ""}`.trim()}
              data-tool="zone"
              onClick={handleStartZoneSubClick}
              title="Draw Staging Zone"
              aria-label="Draw Staging Zone"
            >
              <Icon name="poly-shape" size={13}/>
            </button>
            <button
              className={`collapsed-subtool-btn ${routeDrawActive ? "active" : ""}`.trim()}
              data-tool="route"
              onClick={handleRouteSubClick}
              title={selCount === 0 ? "Draw route (saved even without a selection, assign it later)" : "Draw Custom Route"}
              aria-label="Draw Custom Route"
            >
              <Icon name="route" size={13}/>
            </button>
            <button
              className={`collapsed-subtool-btn ${taxiDrawActive ? "active" : ""}`.trim()}
              data-tool="taxi"
              onClick={handleTaxiSubClick}
              title="Draw Taxi Path"
              aria-label="Draw Taxi Path"
            >
              <Icon name="route" size={13}/>
            </button>
            <button
              className={`collapsed-subtool-btn ${takeoffDrawActive ? "active" : ""}`.trim()}
              data-tool="takeoff"
              onClick={handleTakeoffSubClick}
              title="Draw Takeoff Run"
              aria-label="Draw Takeoff Run"
            >
              <Icon name="route" size={13}/>
            </button>
            <button
              className={`collapsed-subtool-btn ${climbDrawActive ? "active" : ""}`.trim()}
              data-tool="climb"
              onClick={handleClimbSubClick}
              title="Draw Climb Path"
              aria-label="Draw Climb Path"
            >
              <Icon name="chart" size={13}/>
            </button>
            <button
              className={`collapsed-subtool-btn ${landingDrawActive ? "active" : ""}`.trim()}
              data-tool="landing"
              onClick={handleLandingSubClick}
              title="Draw Landing Approach"
              aria-label="Draw Landing Approach"
            >
              <Icon name="route" size={13}/>
            </button>
          </>
        )}
      </div>,
      document.body
    )
    : null;

  return (
    <aside className={`side-panel ${collapsed ? "side-panel--collapsed" : ""}`}>
      <div className="side-panel__header">
        {!collapsed && (
          <div>
            <div className="side-panel__logo">GCS — v4.0</div>
            <div className="side-panel__title">Tactical Swarm Command</div>
          </div>
        )}
        <SidebarCollapseButton
          direction={collapsed ? "right" : "left"}
          label={collapsed ? "Expand left sidebar" : "Collapse left sidebar"}
          onClick={onToggleCollapse}
        />
      </div>

      <div className="side-panel__body">
        <div className="sidebar-section">
          {toolIconRail}
        </div>

        <div className="sidebar-section">
          {!collapsed && <div className="sidebar-section__title">Assets</div>}
          {categoryRow(ASSET_CATEGORIES)}
        </div>

        <div className="sidebar-section">
          {!collapsed && <div className="sidebar-section__title">System</div>}
          {categoryRow(SYSTEM_CATEGORIES)}
        </div>
      </div>

      <div className="side-panel__footer">
        <button
          className={`category-btn ${hudCfgOpen ? "active" : ""}`}
          onClick={toggleHudConfig}
          title="HUD Configuration"
        >
          <Icon name="settings" size={12}/>
          <span className="category-btn__label">HUD CFG</span>
        </button>
      </div>

      {openPopups.map((p, i) => {
        const { title, body, width } = getPopupContent(p.id);
        return (
          <SidebarPopup
            key={p.id}
            sidebarWidth={hudCfgOpen ? HUD_CFG_WIDTH : collapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded}
            stackIndex={i}
            title={title}
            pinned={p.pinned}
            onTogglePin={() => togglePin(p.id)}
            onClose={() => closePopup(p.id)}
            onFocus={() => focusPopup(p.id)}
            zIndexBoost={p.z}
            isActive={p.z === Math.max(...openPopups.map(popup => popup.z))}
            layout={!hudConfig.rememberPopupPositions ? null
              : p.id === "FLEET" && popupLayouts[p.id]
                ? { ...popupLayouts[p.id], width: Math.max(640, popupLayouts[p.id].width) }
                : popupLayouts[p.id]}
            onLayoutChange={(layout) => { if (hudConfig.rememberPopupPositions) rememberPopupLayout(p.id, layout); }}
            width={width}
          >
            {body}
          </SidebarPopup>
        );
      })}

      {layerOptionPopup && (() => {
        const [key, label, hint, icon] = LAYER_ROW_DEFS.find(([k]) => k === layerOptionPopup.key) ?? [layerOptionPopup.key, layerOptionPopup.key, "", "layers"];
        const categoryPopupId = LAYER_ROW_CATEGORY_POPUP[key];

        // Dock immediately to the right of the MAIN Layers popup itself —
        // not the viewport/right-sidebar edge. Replicates SidebarPopup's own
        // left-position formula for the Layers popup instance to find its
        // real on-screen right edge (position + drag offset + resize width),
        // then hands that off as this popup's `sidebarWidth` baseline (with
        // the default left anchor) so it sits flush against it. SidebarPopup's
        // own viewport clamp still applies on top of this, so it can never
        // push this popup off-screen even if Layers is dragged near the edge.
        const mainSidebarWidth = hudCfgOpen ? HUD_CFG_WIDTH : collapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded;
        const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
        const layersStackIndex = Math.max(0, openPopups.findIndex(p => p.id === "LAYERS"));
        const layersLayout = popupLayouts.LAYERS;
        const layersWidth = clampNum(
          layersLayout?.width ?? LAYERS_POPUP_WIDTH,
          240, Math.max(240, viewportWidth - POPUP_EDGE_MARGIN * 2),
        );
        const layersRawLeft = mainSidebarWidth + layersStackIndex * 18 + (layersLayout?.dragOffset?.x ?? 0);
        const layersLeft = clampNum(layersRawLeft, POPUP_EDGE_MARGIN, Math.max(POPUP_EDGE_MARGIN, viewportWidth - layersWidth - POPUP_EDGE_MARGIN));
        const dockedSidebarWidth = layersLeft + layersWidth + 8;

        const rawItems = layerRowSources[key];
        const adapter = LAYER_ITEM_ADAPTERS[key];
        const previewItems = rawItems && adapter ? rawItems.map(adapter) : null;

        const isolateLayer = () => {
          const next = {};
          for (const [rowKey] of LAYER_ROW_DEFS) next[rowKey] = rowKey === key;
          onLayerVisibilityChange({ ...effectiveLayerVisibility, ...next });
        };

        // Measurements are scratch/temporary by nature (unlike zones/routes,
        // which are persistent planning assets) — a bulk "clear all" is a
        // genuinely useful action here that would be dangerous to offer on
        // any other layer, so it's wired up for this key only.
        const clearAllMeasurements = key === "measurements" && measurements.length > 0
          ? () => measurements.forEach(m => onRemoveMeasurement(m.id))
          : null;

        return (
          <SidebarPopup
            key={`layer-detail-${key}`}
            sidebarWidth={dockedSidebarWidth}
            stackIndex={0}
            title={label}
            pinned={layerOptionPopup.pinned}
            onTogglePin={toggleLayerOptionPin}
            onClose={closeLayerOptionDetail}
            onFocus={() => {}}
            zIndexBoost={500}
            isActive
            width={300}
          >
            <LayerOptionDetail
              label={label}
              hint={hint}
              icon={icon}
              checked={effectiveLayerVisibility[key] !== false}
              onChange={(value) => onLayerVisibilityChange({ ...effectiveLayerVisibility, [key]: value })}
              count={layerCounts[key]}
              breakdown={layerBreakdowns[key]}
              items={previewItems}
              onGoToItem={onGoToLocation}
              onOpenCategory={categoryPopupId ? () => openPopup(categoryPopupId) : null}
              onIsolate={isolateLayer}
              onClearAll={clearAllMeasurements}
              clearAllLabel="Clear all Measurements"
              onResetDefault={() => onLayerVisibilityChange({ ...effectiveLayerVisibility, [key]: DEFAULT_LAYER_VISIBILITY[key] })}
            />
          </SidebarPopup>
        );
      })()}

      {regionFilterPopup && (() => {
        // Same dock-flush-against-Layers-popup positioning as the
        // layerOptionPopup block above — duplicated rather than hoisted
        // out to a shared value, to keep this fix isolated from that
        // already-working block rather than risk it too.
        const mainSidebarWidth = hudCfgOpen ? HUD_CFG_WIDTH : collapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.expanded;
        const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
        const layersStackIndex = Math.max(0, openPopups.findIndex(p => p.id === "LAYERS"));
        const layersLayout = popupLayouts.LAYERS;
        const layersWidth = clampNum(
          layersLayout?.width ?? LAYERS_POPUP_WIDTH,
          240, Math.max(240, viewportWidth - POPUP_EDGE_MARGIN * 2),
        );
        const layersRawLeft = mainSidebarWidth + layersStackIndex * 18 + (layersLayout?.dragOffset?.x ?? 0);
        const layersLeft = clampNum(layersRawLeft, POPUP_EDGE_MARGIN, Math.max(POPUP_EDGE_MARGIN, viewportWidth - layersWidth - POPUP_EDGE_MARGIN));
        const dockedSidebarWidth = layersLeft + layersWidth + 8;

        return (
          <SidebarPopup
            key={regionFilterPopup.id}
            sidebarWidth={dockedSidebarWidth}
            stackIndex={0}
            title={regionFilterPopup.kind === "terrain" ? "Terrain Filtering" : "Airport Filtering"}
            pinned={regionFilterPopup.pinned}
            onTogglePin={toggleRegionFilterPin}
            onClose={closeRegionFilter}
            onFocus={() => {}}
            zIndexBoost={500}
            isActive
            width={320}
          >
            <RegionFilterPicker
              filter={regionFilterPopup.kind === "terrain" ? hudConfig.terrainRegionFilter : hudConfig.airportRegionFilter}
              onChange={(next) => setHudConfig(
                regionFilterPopup.kind === "terrain" ? { terrainRegionFilter: next } : { airportRegionFilter: next },
              )}
              zones={zones}
            />
          </SidebarPopup>
        );
      })()}

      {hudCfgOpen && (
        <HudConfigOverlay
          hudConfig={hudConfig}
          setHudConfig={setHudConfig}
          onClose={() => setHudCfgOpen(false)}
        />
      )}

      {collapsedSubtools}
    </aside>
  );
}

function HudConfigOverlay({ hudConfig, setHudConfig, onClose }) {
  const [rulesInfoOpen, setRulesInfoOpen] = useState(false);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (typeof document === "undefined") return null;

  // Portal to <body> (position:fixed in CSS) rather than rendering inline —
  // .side-panel has overflow:hidden for its own scroll area, which would
  // clip this overlay's right edge whenever it's wider than a COLLAPSED
  // sidebar (it deliberately always opens at a comfortable 300px regardless
  // of the rail's current collapsed/expanded width).
  return createPortal(
    <div className="hud-cfg-overlay">
      <div className="hud-cfg-overlay__header">
        <span className="hud-cfg-overlay__title">
          <Icon name="settings" size={13}/> HUD Configuration
        </span>
        <button className="hud-cfg-overlay__close" onClick={onClose} title="Close (Esc)">
          <Icon name="close" size={13}/>
        </button>
      </div>

      <div className="hud-cfg-overlay__body">
        <HudConfigSection title="Display Density">
          <div className="hud-density-grid">
            {DENSITY_OPTIONS.map(o => (
              <button key={o.id} type="button"
                className={`hud-density-option ${hudConfig.density === o.id ? "active" : ""}`}
                onClick={() => setHudConfig({ density: o.id })}
              >
                <span className="hud-density-option__label">{o.label}</span>
                <span className="hud-density-option__hint">{o.hint}</span>
              </button>
            ))}
          </div>
        </HudConfigSection>

        <HudConfigSection title="Accent Color">
          <div className="hud-accent-row">
            {ACCENT_OPTIONS.map(o => (
              <button key={o.id} type="button"
                className={`hud-accent-option ${hudConfig.accent === o.id ? "active" : ""}`}
                onClick={() => setHudConfig({ accent: o.id })}
              >
                <span className="hud-accent-option__swatch" style={{ "--swatch-color": o.color }}/>
                <span className="hud-accent-option__label">{o.id}</span>
              </button>
            ))}
          </div>
        </HudConfigSection>

        <HudConfigSection title="Route/Handle Color Palette">
          <div className="hud-palette-row">
            {PALETTE_OPTIONS.map(o => (
              <button key={o.id} type="button"
                className={`hud-palette-option ${hudConfig.colorPalette === o.id ? "active" : ""}`}
                onClick={() => setHudConfig({ colorPalette: o.id })}
              >
                <span className="hud-palette-option__swatches">
                  {o.swatchColors.map((color, index) => (
                    <span key={index} className="hud-palette-option__swatch" style={{ background: color }}/>
                  ))}
                </span>
                <span className="hud-palette-option__label">{o.label}</span>
              </button>
            ))}
          </div>
        </HudConfigSection>

        <HudConfigSection title="Line Thickness">
          <div className="hud-barometer-modes" role="group" aria-label="Route/zone/measurement line thickness">
            {LINE_THICKNESS_OPTIONS.map(o => (
              <button key={o.id} type="button"
                className={`hud-barometer-mode ${hudConfig.lineThickness === o.id ? "active" : ""}`}
                onClick={() => setHudConfig({ lineThickness: o.id })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </HudConfigSection>

        <HudConfigSection title="Panel Visibility">
          <ToggleRow label="Swarm Summary" hint="Top-right fleet roster card"
            checked={hudConfig.showSwarmSummary} onChange={v => setHudConfig({ showSwarmSummary: v })}/>
          <ToggleRow label="Command Bar Hint" hint="Middle-click hint in the top bar"
            checked={hudConfig.showCommandHint} onChange={v => setHudConfig({ showCommandHint: v })}/>
          <ToggleRow label="Bottom Bar Hint" hint="Interaction hint in the footer"
            checked={hudConfig.showBottomHint} onChange={v => setHudConfig({ showBottomHint: v })}/>
          <ToggleRow label="Compass & Zoom" hint="Top-left orientation compass and zoom-level readout"
            checked={hudConfig.showMapOrientationHud} onChange={v => setHudConfig({ showMapOrientationHud: v })}/>
        </HudConfigSection>

        <HudConfigSection title="Editing">
          <ToggleRow label="Edit Review Mode" hint="Zone/route/measurement edits are staged with undo/redo — an old-vs-new comparison opens before applying. Off: edits save immediately, as before."
            checked={hudConfig.editReviewMode} onChange={v => setHudConfig({ editReviewMode: v })}/>
        </HudConfigSection>

        <HudConfigSection title="Drawing & Ruler">
          <div className="hud-cfg-control-label">Geometry Mode</div>
          <div className="hud-barometer-modes hud-barometer-modes--two" role="group" aria-label="Drawing and ruler geometry">
            {[
              { id: DRAWING_GEOMETRY_MODE.TERRAIN, label: "Terrain" },
              { id: DRAWING_GEOMETRY_MODE.LEGACY, label: "Legacy" },
            ].map(option => (
              <button
                key={option.id}
                type="button"
                className={`hud-barometer-mode ${hudConfig.drawingGeometryMode === option.id ? "active" : ""}`}
                onClick={() => setHudConfig({ drawingGeometryMode: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="hud-cfg-control-label">Boundary Rules</div>
          <div className="hud-barometer-modes hud-barometer-modes--two" role="group" aria-label="Drawing boundary rules">
            {[
              { id: true, label: "Rules On" },
              { id: false, label: "Rules Off" },
            ].map(option => (
              <button
                key={String(option.id)}
                type="button"
                className={`hud-barometer-mode ${hudConfig.enforceDrawingBoundaryRules === option.id ? "active" : ""}`}
                onClick={() => setHudConfig({ enforceDrawingBoundaryRules: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="hud-cfg-control-label">Pin on Map Camera</div>
          <div className="hud-barometer-modes hud-barometer-modes--two" role="group" aria-label="Pin on map camera behavior">
            {[
              { id: PINPOINT_CAMERA_MODE.CONTEXT, label: "Context Pin" },
              { id: PINPOINT_CAMERA_MODE.FOCUS, label: "Focused Pin" },
            ].map(option => (
              <button
                key={option.id}
                type="button"
                className={`hud-barometer-mode ${hudConfig.pinpointCameraMode === option.id ? "active" : ""}`}
                onClick={() => setHudConfig({ pinpointCameraMode: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="hud-cfg-inline-note">
            <span>Context Pin keeps the whole shape in view; Focused Pin jumps to the selected point.</span>
            <button
              type="button"
              className="hud-cfg-info-link"
              onClick={() => setRulesInfoOpen(open => !open)}
              aria-expanded={rulesInfoOpen}
            >
              {rulesInfoOpen ? "Hide rules" : "More info"}
            </button>
          </div>
          {rulesInfoOpen && (
            <div className="hud-cfg-rules-info">
              <div><b>Terrain</b><span>Allows a boundary to cross itself — each enclosed lobe (e.g. a bowtie or star shape) is filled and measured separately instead of being rejected.</span></div>
              <div><b>Legacy</b><span>Requires a simple boundary that never crosses itself; a self-crossing shape is rejected instead of being split into lobes.</span></div>
              <div><b>Rules On</b><span>Keeps zone boundaries valid while editing: enough points, finite coordinates, and an enclosed usable area.</span></div>
              <div><b>Rules Off</b><span>Only requires enough valid points to render, so experimental or crossing boundaries can still be drawn.</span></div>
              <div className="hud-cfg-rules-info__note">Every shape always follows real terrain elevation and stays pinned to the ground in both Terrain and Legacy — this setting only changes how self-crossing boundaries are handled. Switching it (or Boundary Rules) can hide an existing self-crossing zone or area measurement from the map; it still exists in your Zones/Measurements list.</div>
            </div>
          )}
          <ToggleRow label="Show Point Elevation" hint="On: a live ground-elevation readout appears next to the point you're placing while drawing a zone/route/ruler, and each saved point's elevation shows in its details popup. Off: no elevation readout anywhere in drawing/editing — points show only lat/lng."
            checked={hudConfig.showPointElevation} onChange={v => setHudConfig({ showPointElevation: v })}/>
        </HudConfigSection>

        <HudConfigSection title="Popups">
          <ToggleRow label="Remember Popup Positions" hint="On: a dragged/resized popup reopens where you last left it. Off (default): every popup always opens at its default position."
            checked={hudConfig.rememberPopupPositions} onChange={v => setHudConfig({ rememberPopupPositions: v })}/>
        </HudConfigSection>

        <HudConfigSection title="Altitude Datum">
          <div className="hud-barometer-modes" role="group" aria-label="Altitude datum display">
            {[
              { id: DATUM_DISPLAY_MODE.WGS84, label: "WGS84" },
              { id: DATUM_DISPLAY_MODE.EGM96, label: "EGM96" },
              { id: DATUM_DISPLAY_MODE.COMBINED, label: "Combined" },
            ].map(option => (
              <button
                key={option.id}
                type="button"
                className={`hud-barometer-mode ${hudConfig.datumMode === option.id ? "active" : ""}`}
                onClick={() => setHudConfig({ datumMode: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="hud-cfg-inline-note">
            The map renders WGS84 ellipsoid height internally. EGM96 changes operator readouts; Combined shows both references.
          </div>
        </HudConfigSection>

        <HudConfigSection title="Map Source">
          <div className="hud-barometer-modes" role="group" aria-label="Map source mode">
            {[
              { id: MAP_MODE.AUTO, label: "Auto" },
              { id: MAP_MODE.ONLINE, label: "Online" },
              { id: MAP_MODE.OFFLINE, label: "Offline" },
            ].map(option => (
              <button
                key={option.id}
                type="button"
                className={`hud-barometer-mode ${hudConfig.mapMode === option.id ? "active" : ""}`}
                onClick={() => setHudConfig({ mapMode: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="hud-cfg-inline-note">
            Auto uses local tiles/terrain when present and the network otherwise. Online forces live satellite imagery and online global terrain. Offline never contacts the network — local tiles/terrain or the bundled low-resolution basemap only. Attribution is shown only while an online source is actually in use.
          </div>
        </HudConfigSection>

        <HudConfigSection title="Terrain Coverage">
          <FetchPolicySummary hudConfig={hudConfig}/>

          <div className="hud-cfg-control-label">Terrain Source</div>
          <div className="hud-barometer-modes" role="group" aria-label="Terrain coverage preference">
            {[
              { id: true, label: "Regional + Global" },
              { id: false, label: "Global Only" },
            ].map(option => (
              <button
                key={String(option.id)}
                type="button"
                className={`hud-barometer-mode ${hudConfig.preferRegionalTerrain === option.id ? "active" : ""}`}
                onClick={() => setHudConfig({ preferRegionalTerrain: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="hud-cfg-inline-note">
            Regional + Global (default) uses the high-detail Turkey regional mesh where it's configured, falling back to global terrain elsewhere. Global Only skips the regional mesh everywhere, even inside its own coverage area — fewer distinct sources to fetch from, at reduced detail over Turkey.
          </div>

          <ToggleRow label="Zoom Ceiling" hint="On: caps how much detail terrain, imagery, and airport tiles will ever fetch, everywhere, regardless of camera distance — an independent limit from the region filters above (which restrict WHERE data is fetched, not HOW detailed). Off (default): no cap."
            checked={hudConfig.zoomCeiling?.enabled ?? false}
            onChange={v => setHudConfig(prev => ({ zoomCeiling: { ...DEFAULT_HUD_CONFIG.zoomCeiling, ...prev.zoomCeiling, enabled: v } }))}/>
          <label className="hud-barometer-field">
            <span>
              <strong>Maximum detail level</strong>
              <small>{MIN_ZOOM_CEILING_LEVEL}-{MAX_ZOOM_CEILING_LEVEL}, lower is coarser</small>
            </span>
            <span className="hud-barometer-input-wrap">
              <input
                type="number"
                min={MIN_ZOOM_CEILING_LEVEL}
                max={MAX_ZOOM_CEILING_LEVEL}
                step="1"
                value={hudConfig.zoomCeiling?.maxLevel ?? DEFAULT_ZOOM_CEILING.maxLevel}
                disabled={!hudConfig.zoomCeiling?.enabled}
                onChange={event => {
                  const maxLevel = clampZoomCeilingLevel(event.target.value);
                  setHudConfig(prev => ({ zoomCeiling: { ...DEFAULT_HUD_CONFIG.zoomCeiling, ...prev.zoomCeiling, maxLevel } }));
                }}
              />
              <span>level</span>
            </span>
          </label>
          <div className="hud-zoom-ceiling__slider-row">
            <input
              type="range"
              className="hud-zoom-ceiling__slider"
              min={MIN_ZOOM_CEILING_LEVEL}
              max={MAX_ZOOM_CEILING_LEVEL}
              step="1"
              value={hudConfig.zoomCeiling?.maxLevel ?? DEFAULT_ZOOM_CEILING.maxLevel}
              disabled={!hudConfig.zoomCeiling?.enabled}
              onChange={event => {
                const maxLevel = clampZoomCeilingLevel(event.target.value);
                setHudConfig(prev => ({ zoomCeiling: { ...DEFAULT_HUD_CONFIG.zoomCeiling, ...prev.zoomCeiling, maxLevel } }));
              }}
            />
            <span className="hud-zoom-ceiling__scale-label">
              ≈ {zoomLevelScaleLabel(hudConfig.zoomCeiling?.maxLevel ?? DEFAULT_ZOOM_CEILING.maxLevel)} scale
            </span>
          </div>
        </HudConfigSection>

        <HudConfigSection title="Aircraft Clustering">
          <div className="hud-cfg-inline-note">
            Controls when nearby aircraft merge into a single "N aircraft" badge instead of overlapping individual icons — see the Traffic Clusters layer toggle (Layers popup) to turn clustering on/off entirely. There's no single right default: a larger cell size clusters more eagerly (fewer individual icons visible when zoomed out), a higher minimum count keeps small groups as individual icons longer.
          </div>
          <label className="hud-barometer-field">
            <span>
              <strong>Cluster cell size</strong>
              <small>{MIN_CLUSTER_CELL_PX}-{MAX_CLUSTER_CELL_PX}px, larger clusters more eagerly</small>
            </span>
            <span className="hud-barometer-input-wrap">
              <input
                type="number"
                min={MIN_CLUSTER_CELL_PX}
                max={MAX_CLUSTER_CELL_PX}
                step="1"
                value={hudConfig.clustering?.cellPx ?? DEFAULT_CLUSTER_CONFIG.cellPx}
                onChange={event => {
                  const cellPx = clampClusterCellPx(event.target.value);
                  setHudConfig(prev => ({ clustering: { ...DEFAULT_CLUSTER_CONFIG, ...prev.clustering, cellPx } }));
                }}
              />
              <span>px</span>
            </span>
          </label>
          <input
            type="range"
            className="hud-zoom-ceiling__slider"
            min={MIN_CLUSTER_CELL_PX}
            max={MAX_CLUSTER_CELL_PX}
            step="1"
            value={hudConfig.clustering?.cellPx ?? DEFAULT_CLUSTER_CONFIG.cellPx}
            onChange={event => {
              const cellPx = clampClusterCellPx(event.target.value);
              setHudConfig(prev => ({ clustering: { ...DEFAULT_CLUSTER_CONFIG, ...prev.clustering, cellPx } }));
            }}
          />
          <label className="hud-barometer-field">
            <span>
              <strong>Minimum aircraft to cluster</strong>
              <small>{MIN_CLUSTER_MIN_COUNT}-{MAX_CLUSTER_MIN_COUNT} aircraft</small>
            </span>
            <span className="hud-barometer-input-wrap">
              <input
                type="number"
                min={MIN_CLUSTER_MIN_COUNT}
                max={MAX_CLUSTER_MIN_COUNT}
                step="1"
                value={hudConfig.clustering?.minCount ?? DEFAULT_CLUSTER_CONFIG.minCount}
                onChange={event => {
                  const minCount = clampClusterMinCount(event.target.value);
                  setHudConfig(prev => ({ clustering: { ...DEFAULT_CLUSTER_CONFIG, ...prev.clustering, minCount } }));
                }}
              />
              <span>aircraft</span>
            </span>
          </label>
          <input
            type="range"
            className="hud-zoom-ceiling__slider"
            min={MIN_CLUSTER_MIN_COUNT}
            max={MAX_CLUSTER_MIN_COUNT}
            step="1"
            value={hudConfig.clustering?.minCount ?? DEFAULT_CLUSTER_CONFIG.minCount}
            onChange={event => {
              const minCount = clampClusterMinCount(event.target.value);
              setHudConfig(prev => ({ clustering: { ...DEFAULT_CLUSTER_CONFIG, ...prev.clustering, minCount } }));
            }}
          />
        </HudConfigSection>

        <HudConfigSection title="Barometer">
          <div className="hud-barometer-modes" role="group" aria-label="Barometer mode">
            {[
              { id: BAROMETER_MODE.AUTO_QNH, label: "Auto QNH" },
              { id: BAROMETER_MODE.MANUAL_QNH, label: "Manual" },
              { id: BAROMETER_MODE.STANDARD, label: "STD" },
            ].map(option => (
              <button
                key={option.id}
                type="button"
                className={`hud-barometer-mode ${hudConfig.barometer?.mode === option.id ? "active" : ""}`}
                onClick={() => setHudConfig(prev => ({
                  barometer: { ...DEFAULT_HUD_CONFIG.barometer, ...prev.barometer, mode: option.id },
                }))}
              >
                {option.label}
              </button>
            ))}
          </div>
          <label className="hud-barometer-field">
            <span>
              <strong>QNH setting</strong>
              <small>{hudConfig.barometer?.mode === BAROMETER_MODE.STANDARD ? "Standard pressure" : "Sea-level pressure"}</small>
            </span>
            <span className="hud-barometer-input-wrap">
              <input
                type="number"
                min="870"
                max="1085"
                step="0.01"
                value={(hudConfig.barometer?.mode === BAROMETER_MODE.STANDARD
                  ? 1013.25
                  : hudConfig.barometer?.mode === BAROMETER_MODE.AUTO_QNH
                    ? hudConfig.barometer?.autoQnhHpa
                    : hudConfig.barometer?.qnhHpa) ?? 1013.25}
                disabled={hudConfig.barometer?.mode !== BAROMETER_MODE.MANUAL_QNH}
                onChange={event => {
                  const qnhHpa = normalizeQnhHpa(event.target.value);
                  setHudConfig(prev => ({
                    barometer: { ...DEFAULT_HUD_CONFIG.barometer, ...prev.barometer, qnhHpa },
                  }));
                }}
              />
              <span>hPa</span>
            </span>
          </label>
          <div className="hud-cfg-inline-note">
            Auto QNH follows the active weather reference. STD uses 1013.25 hPa.
          </div>
        </HudConfigSection>

        <HudConfigSection title="Alert Filters">
          <ToggleRow label="Info"
            checked={hudConfig.alertFilter.info} onChange={v => setHudConfig(prev => ({ alertFilter: { ...prev.alertFilter, info: v } }))}/>
          <ToggleRow label="Warning"
            checked={hudConfig.alertFilter.warning} onChange={v => setHudConfig(prev => ({ alertFilter: { ...prev.alertFilter, warning: v } }))}/>
          <ToggleRow label="Critical"
            checked={hudConfig.alertFilter.danger} onChange={v => setHudConfig(prev => ({ alertFilter: { ...prev.alertFilter, danger: v } }))}/>
        </HudConfigSection>
      </div>
    </div>,
    document.body
  );
}

function HudConfigSection({ title, children }) {
  return (
    <DisclosureSection
      title={title}
      className="hud-cfg-block"
      toggleClassName="hud-cfg-block__title"
      contentClassName="hud-cfg-block__content"
    >
      {children}
    </DisclosureSection>
  );
}

function LoiterControl({
  selectedCount,
  routes,
  commandEnabled,
  commandUnavailableReason,
  onStartCircular,
  onStartFreeform,
  onStop,
}) {
  const [radiusMeters, setRadiusMeters] = useState(1000);
  const [routeId, setRouteId] = useState("");
  const selectedRoute = routes.find(route => route.id === routeId) ?? routes[0] ?? null;
  const canCommand = selectedCount > 0 && commandEnabled;

  const updateRadius = (value) => {
    const number = Number(value);
    if (Number.isFinite(number)) setRadiusMeters(Math.max(50, Math.min(50_000, number)));
  };

  const selectionState = canCommand ? "ready" : !commandEnabled ? "unavailable" : "empty";

  return (
    <div className="loiter-control">
      <div className={`loiter-control__selection loiter-control__selection--${selectionState}`}>
        <Icon name="plane-send" size={13}/>
        {canCommand
          ? `${selectedCount} aircraft selected`
          : !commandEnabled
            ? commandUnavailableReason || "MAVLink command link unavailable"
            : "Select aircraft to command a loiter"}
      </div>

      <section className="loiter-control__section">
        <div className="loiter-control__heading"><Icon name="orbit" size={12}/> Circular Orbit</div>
        <div className="loiter-control__hint">Centered on the selected group at command time.</div>
        <div className="loiter-control__label">Radius</div>
        <span className="loiter-control__number">
          <input
            type="number"
            min="50"
            max="50000"
            step="50"
            value={radiusMeters}
            onChange={event => updateRadius(event.target.value)}
          />
          <small>m</small>
        </span>
        <input
          className="loiter-control__range"
          type="range"
          min="50"
          max="10000"
          step="50"
          value={Math.min(radiusMeters, 10000)}
          onChange={event => updateRadius(event.target.value)}
          aria-label="Circular loiter radius"
        />
        <button className="loiter-control__primary" disabled={!canCommand} onClick={() => onStartCircular(radiusMeters)}>
          Start / Update Circular Orbit
        </button>
      </section>

      <div className="sidebar-popup__divider"/>

      <section className="loiter-control__section">
        <div className="loiter-control__heading"><Icon name="route" size={12}/> Freeform Loop</div>
        <div className="loiter-control__hint">Continuously cycles a saved route, including its final-to-first leg.</div>
        <div className="loiter-control__label">Route</div>
        <select value={selectedRoute?.id ?? ""} onChange={event => setRouteId(event.target.value)} disabled={routes.length === 0}>
          {routes.length === 0 && <option value="">No saved routes</option>}
          {routes.map(route => (
            <option key={route.id} value={route.id}>{route.properties.name || route.id}</option>
          ))}
        </select>
        <button
          className="loiter-control__primary"
          disabled={!canCommand || !selectedRoute || selectedRoute.coordinates.length < 3}
          onClick={() => onStartFreeform(selectedRoute.coordinates)}
        >
          Start / Update Freeform Loop
        </button>
      </section>

      <button className="loiter-control__stop" disabled={!canCommand} onClick={onStop}>Stop Loiter</button>
    </div>
  );
}

function ToggleRow({ label, hint, checked, onChange }) {
  return (
    <div className="hud-toggle-row">
      <div className="hud-toggle-row__text">
        <div className="hud-toggle-row__label">{label}</div>
        {hint && <div className="hud-toggle-row__hint">{hint}</div>}
      </div>
      <button
        type="button"
        className={`toggle-switch ${checked ? "on" : ""}`}
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
      >
        <span className="toggle-switch__knob"/>
      </button>
    </div>
  );
}

// Like ToggleRow, but the whole row is clickable (opens a per-layer detail
// popup) — the switch stops propagation so toggling doesn't also open it.
// Kept separate from ToggleRow rather than adding an optional onClick there,
// since ToggleRow is reused in HUD CFG/Alerts for plain non-clickable rows.
//
// A single flow-layout row — icon, label+hint, count, toggle, chevron all on
// one line via .hud-toggle-row's flex/space-between. This is the original
// shape used before a boxed-card redesign; restored per feedback that it
// read cleaner. The chevron stays in normal document flow at the end of the
// row (never absolutely positioned), so it can't overlap the toggle switch
// next to it regardless of label/hint length.
function LayerRow({ label, hint, icon, checked, onChange, count, active, onOpenDetail }) {
  const openDetail = () => onOpenDetail?.();
  return (
    <div
      className={`hud-toggle-row hud-toggle-row--clickable ${active ? "is-active" : ""}`}
      role="button"
      tabIndex={0}
      onClick={openDetail}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDetail(); } }}
    >
      <Icon name={icon} size={12} className="hud-toggle-row__icon"/>
      <div className="hud-toggle-row__text">
        <div className="hud-toggle-row__label">{label}</div>
        {hint && <div className="hud-toggle-row__hint">{hint}</div>}
      </div>
      {count != null && <span className="hud-toggle-row__count">{count}</span>}
      <button
        type="button"
        className={`toggle-switch ${checked ? "on" : ""}`}
        role="switch"
        aria-checked={checked}
        aria-label={`Toggle ${label} visibility`}
        onClick={(e) => { e.stopPropagation(); onChange(!checked); }}
      >
        <span className="toggle-switch__knob"/>
      </button>
      <Icon name="expand" size={10} className="hud-toggle-row__chevron"/>
    </div>
  );
}

// group: which subsection header this card renders under (see
// LayerManager's grouping below) — purely a display grouping, no bearing on
// behavior.
const LAYER_ROW_DEFS = [
  ["zones", "Zones", "No-fly and restricted polygons", "poly-shape", "Planning"],
  ["routes", "Routes", "Saved route paths and waypoint circles", "route", "Planning"],
  ["targets", "Targets", "Target points and names", "target", "Planning"],
  ["measurements", "Measurements", "Ruler lines, areas, circles, and anchors", "ruler", "Planning"],
  ["markers", "Markers", "Operator map notes", "marker-pin", "Planning"],
  ["gcs", "Ground Control Stations", "GCS markers and connection/backup/warning state icons", "hash", "Fleet"],
  ["gcsCoverage", "GCS Coverage Rings", "Estimated command-link coverage radius around each GCS", "circle-shape", "Fleet"],
  ["fleetConflicts", "Fleet Conflicts", "Validated separation, coverage, assignment, and placement conflicts", "warning", "Fleet"],
  ["swarmCentroids", "Swarm Center of Mass", "\"+\" marker at the centroid of a selected swarm's members", "orbit", "Fleet"],
  ["airports", "Airports", "Airport and heliport reference markers", "locate", "Reference"],
  ["airspaces", "Real Airspace", "Published CTR, TMA, restricted, and controlled polygons from configured GeoJSON", "hexagon-outline", "Reference"],
  ["coordinateGrid", "Lat / Lon Grid", "Adaptive WGS84 graticule for 2D and 2.5D map views", "layers", "Map Overlays"],
  ["coordinateGridLabels", "Grid Labels", "Adaptive latitude and longitude labels", "list", "Map Overlays"],
  ["labels", "Labels", "Route, zone, target, marker, measurement, and airport text", "expander", "Map Overlays"],
  ["trails", "Aircraft Trails", "Recent aircraft path traces", "move", "Map Overlays"],
  ["fleetTrails", "Fleet Trails", "Persistent per-swarm trail spanning the whole mission (off by default — see hudConfig.js)", "move", "Map Overlays"],
  ["routeGuidance", "Route Guidance", "Dashed active leg from each moving aircraft to its next waypoint", "swap", "Map Overlays"],
  ["aircraftClusters", "Traffic Clusters", "Optional aggregate markers for dense low-zoom traffic", "checkall", "Map Overlays"],
];

// LAYER_ROW_DEFS grouped by its own 5th element, in first-seen order — each
// group renders as its own collapsible DisclosureSection instead of one
// undifferentiated 17-row list.
const LAYER_ROW_GROUPS = LAYER_ROW_DEFS.reduce((groups, row) => {
  const group = row[4];
  let bucket = groups.find(g => g.group === group);
  if (!bucket) { bucket = { group, rows: [] }; groups.push(bucket); }
  bucket.rows.push(row);
  return groups;
}, []);

// Which LayerManager row keys map to an existing category popup — powers the
// detail popup's "Open list" quick action. Keys with no entry here (grid,
// labels, trails, route guidance, clusters, coverage rings, airports,
// airspaces) have no dedicated item-list popup to jump to.
const LAYER_ROW_CATEGORY_POPUP = {
  zones: "ZONES", routes: "ROUTES", targets: "TARGETS",
  measurements: "MEASUREMENTS", markers: "MARKERS",
  gcs: "GCS", gcsCoverage: "GCS", fleetConflicts: "FLEET",
};

// Per-layer adapter: turns that layer's own raw record shape into the
// { id, label, goTo } shape the detail popup's mini preview list renders —
// each entity type stores its name/position under different field names
// (drawingStore records use .coordinates, fleetStore GCS records use a
// single .position point), so this is the one place that difference is
// normalized away.
const LAYER_ITEM_ADAPTERS = {
  zones: (z) => ({ id: z.id, label: z.properties?.name || z.id.replace("zone-", "ZONE-"), goTo: z.coordinates }),
  routes: (r) => ({ id: r.id, label: r.properties?.name || r.id.replace("route-", "ROUTE-"), goTo: r.coordinates }),
  targets: (t) => ({ id: t.id, label: t.properties?.name || t.id.replace("target-", "TARGET-"), goTo: t.coordinates }),
  measurements: (m) => ({ id: m.id, label: measurementLabel(m), goTo: m.coordinates }),
  markers: (mk) => ({ id: mk.id, label: mk.properties?.name || mk.id.replace("marker-", "MARKER-"), goTo: mk.coordinates }),
  gcs: (g) => ({ id: g.id, label: g.properties?.callsign || g.properties?.name || g.id.toUpperCase(), goTo: g.position }),
  gcsCoverage: (g) => ({ id: g.id, label: g.properties?.callsign || g.properties?.name || g.id.toUpperCase(), goTo: g.position }),
};

// Simple clickable row for the "Data Fetch Filtering" section below — not
// LayerRow (that one's built around a visibility toggle switch; opening the
// region-filter picker isn't a toggle, it's a whole nested config).
function RegionFilterRow({ label, hint, enabled, count = 0, active = false, onClick }) {
  // "N SELECTED" tells the operator the filter's actual effect without
  // opening the picker; "EMPTY" flags the hard-deny-everything state
  // (enabled with nothing picked) with the same warning tone the picker
  // itself uses for that state, since it's easy to miss otherwise.
  const statusText = !enabled ? "OFF" : count > 0 ? `${count} SELECTED` : "EMPTY";
  const statusClass = !enabled ? "" : count > 0 ? "is-on" : "is-empty";
  return (
    <button
      type="button"
      className={`hud-toggle-row hud-toggle-row--clickable region-filter-row ${active ? "is-active" : ""}`}
      onClick={onClick}
      aria-expanded={active}
    >
      <div className="hud-toggle-row__text">
        <div className="hud-toggle-row__label">{label}</div>
        <div className="hud-toggle-row__hint">{hint}</div>
      </div>
      <span className={`region-filter-row__status ${statusClass}`}>{statusText}</span>
      <Icon name="expand" size={10} className="hud-toggle-row__chevron"/>
    </button>
  );
}

function regionFilterSummaryValue(filterConfig) {
  if (!filterConfig?.enabled) return { text: "Unrestricted", tone: "" };
  const count = (filterConfig.presetIds?.length ?? 0) + (filterConfig.customAreaIds?.length ?? 0);
  return count > 0 ? { text: `${count} area${count === 1 ? "" : "s"}`, tone: "is-on" } : { text: "Empty (blocks all)", tone: "is-empty" };
}

// A single at-a-glance readout tying together all four fetch-gating
// mechanisms (terrain source preference, both region filters, zoom
// ceiling) — each is configured in a different place (this section, or the
// Layers popup's Data Fetch Filtering rows), so nothing else shows their
// combined effect in one place.
function FetchPolicySummary({ hudConfig }) {
  const terrainRegions = regionFilterSummaryValue(hudConfig.terrainRegionFilter);
  const airportRegions = regionFilterSummaryValue(hudConfig.airportRegionFilter);
  const zoomCeiling = hudConfig.zoomCeiling?.enabled
    ? { text: `L${hudConfig.zoomCeiling.maxLevel} (≈ ${zoomLevelScaleLabel(hudConfig.zoomCeiling.maxLevel)})`, tone: "is-on" }
    : { text: "No cap", tone: "" };

  const rows = [
    { label: "Terrain Source", ...( hudConfig.preferRegionalTerrain ? { text: "Regional + Global", tone: "" } : { text: "Global Only", tone: "is-on" } ) },
    { label: "Terrain Regions", ...terrainRegions },
    { label: "Airport Regions", ...airportRegions },
    { label: "Zoom Ceiling", ...zoomCeiling },
  ];

  return (
    <div className="fetch-policy-summary">
      <div className="fetch-policy-summary__title">Effective Fetch Policy</div>
      {rows.map(row => (
        <div key={row.label} className="fetch-policy-summary__row">
          <span className="fetch-policy-summary__label">{row.label}</span>
          <span className={`fetch-policy-summary__value ${row.tone}`}>{row.text}</span>
        </div>
      ))}
    </div>
  );
}

function LayerManager({
  visibility,
  onChange,
  presets,
  onApplyPreset,
  snapToGeometry,
  onSnapToGeometryChange,
  counts = {},
  activeDetailKey = null,
  activeRegionFilterKind = null,
  onOpenDetail = () => {},
  onOpenRegionFilter = () => {},
  terrainFilterEnabled = false,
  terrainFilterCount = 0,
  airportFilterEnabled = false,
  airportFilterCount = 0,
}) {
  return (
    <div className="layer-manager">
      <div className="layer-manager__presets">
        {presets.map(preset => (
          <button
            key={preset.id}
            type="button"
            className="layer-preset-btn"
            onClick={() => onApplyPreset(preset)}
            title={preset.hint}
          >
            <span>{preset.label}</span>
            <small>{preset.hint}</small>
          </button>
        ))}
      </div>

      {LAYER_ROW_GROUPS.map(({ group, rows }) => (
        <DisclosureSection key={group} title={group} className="layer-group" defaultOpen>
          {rows.map(([key, label, hint, icon]) => (
            <LayerRow
              key={key}
              label={label}
              hint={hint}
              icon={icon}
              checked={visibility[key] !== false}
              onChange={(value) => onChange(key, value)}
              count={counts[key]}
              active={activeDetailKey === key}
              onOpenDetail={() => onOpenDetail(key)}
            />
          ))}
        </DisclosureSection>
      ))}

      <div className="sidebar-popup__divider"/>

      <DisclosureSection title="Data Fetch Filtering" className="layer-group" defaultOpen>
        <RegionFilterRow
          label="Terrain Filtering"
          hint="Restrict real terrain/imagery fetching to selected regions"
          enabled={terrainFilterEnabled}
          count={terrainFilterCount}
          active={activeRegionFilterKind === "terrain"}
          onClick={() => onOpenRegionFilter("terrain")}
        />
        <RegionFilterRow
          label="Airport Filtering"
          hint="Restrict airport data fetching to selected regions"
          enabled={airportFilterEnabled}
          count={airportFilterCount}
          active={activeRegionFilterKind === "airport"}
          onClick={() => onOpenRegionFilter("airport")}
        />
      </DisclosureSection>

      <div className="sidebar-popup__divider"/>

      <ToggleRow
        label="Snap Mode"
        hint="Snap ruler, route, zone, and edit handles to existing vertices"
        checked={snapToGeometry}
        onChange={onSnapToGeometryChange}
      />
    </div>
  );
}

const MINI_PREVIEW_LIMIT = UI_CONFIG.miniPreviewLimit;

// Body content for a single layer's detail popup — opened by clicking a
// LayerManager card. Shows the same toggle (kept in sync with the card), a
// live count/breakdown where the data is cheaply available in SidePanel's
// scope, a short "jump straight to it" preview of the actual entities on
// this layer (via LAYER_ITEM_ADAPTERS), an "Isolate" quick action that hides
// every OTHER layer so this one stands alone on the map, and an "Open list"
// jump to that category's own popup when one exists.
function LayerOptionDetail({
  label, hint, icon, checked, onChange, count, breakdown, items, onGoToItem,
  onOpenCategory, onResetDefault, onIsolate, onClearAll, clearAllLabel,
}) {
  return (
    <div className="layer-option-detail">
      <div className="layer-option-detail__head">
        <span className="layer-option-detail__head-icon"><Icon name={icon} size={15}/></span>
        <p className="layer-option-detail__desc">{hint}</p>
      </div>

      <div className="layer-option-detail__visible-row">
        <span>Visible on Map</span>
        <button
          type="button"
          className={`toggle-switch ${checked ? "on" : ""}`}
          role="switch"
          aria-checked={checked}
          onClick={() => onChange(!checked)}
        >
          <span className="toggle-switch__knob"/>
        </button>
      </div>

      {count != null && (
        <div className="layer-option-detail__stat">
          <span>Currently on the map</span>
          <strong>{count}</strong>
        </div>
      )}

      {breakdown && breakdown.length > 0 && (
        <div className="layer-option-detail__breakdown">
          {breakdown.map(([bLabel, bValue]) => (
            <div key={bLabel} className="layer-option-detail__breakdown-row">
              <span>{bLabel}</span><strong>{bValue}</strong>
            </div>
          ))}
        </div>
      )}

      {items && items.length > 0 && (
        <>
          <div className="sidebar-popup__divider"/>
          <div className="layer-option-detail__preview-header">
            <span>Jump to</span>
            {items.length > MINI_PREVIEW_LIMIT && <small>{MINI_PREVIEW_LIMIT} of {items.length}</small>}
          </div>
          <div className="layer-option-detail__preview">
            {items.slice(0, MINI_PREVIEW_LIMIT).map(item => (
              <button
                key={item.id}
                type="button"
                className="layer-option-detail__preview-row"
                onClick={() => onGoToItem(item.goTo)}
                title="Go to location"
              >
                <Icon name="locate" size={10}/>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </>
      )}

      <div className="sidebar-popup__divider"/>

      <div className="layer-option-detail__actions">
        {onOpenCategory && (
          <button type="button" className="btn" onClick={onOpenCategory}>
            <Icon name="expand" size={11}/> Open {label} list
          </button>
        )}
        <button type="button" className="btn ghost" onClick={onIsolate} title="Hide every other layer, keeping only this one visible">
          <Icon name="target" size={11}/> Isolate this layer
        </button>
        {onClearAll && (
          <button type="button" className="btn danger" onClick={onClearAll}>
            <Icon name="trash" size={11}/> {clearAllLabel || `Clear all ${label}`}
          </button>
        )}
        <button type="button" className="btn ghost" onClick={onResetDefault}>
          Reset to default
        </button>
      </div>
    </div>
  );
}

function AssetRow({ swatch, title, meta, onClick, onDelete, actions = [], severity = null, selected = false }) {
  return (
    <div className={`asset-row ${severity ? `asset-row--${severity}` : ""} ${selected ? "is-selected" : ""}`.trim()}>
      <div className={`asset-row__body ${onClick ? "asset-row__body--clickable" : ""}`} onClick={onClick}>
        {swatch && (
          <span className="color-swatch" style={{ background: swatch }}/>
        )}
        {severity && (
          <Icon name="warning" size={11} title={`${severity} validation finding`}/>
        )}
        <span className="asset-row__main">
          <span className="asset-row__title">{title}</span>
          {meta != null && <span className="asset-row__meta">{meta}</span>}
        </span>
      </div>
      {actions.map((a, i) => (
        <button
          key={i}
          type="button"
          className={`asset-row__action ${a.active ? "active" : ""}`.trim()}
          style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={a.onClick}
          title={a.title}
        >
          <Icon name={a.icon} size={12}/>
        </button>
      ))}
      {onDelete && (
        <button
          type="button"
          className="asset-row__delete"
          style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={onDelete}
          title="Delete"
        >
          <Icon name="trash" size={12}/>
        </button>
      )}
    </div>
  );
}

const FLEET_STATUS_META = {
  CONNECTED:           { label: "Connected",           cls: "success" },
  AWAITING_TELEMETRY:  { label: "Awaiting Telemetry",   cls: "warning" },
  CONFIGURED:          { label: "Configured",           cls: "" },
  UNCONFIGURED:        { label: "Unconfigured",         cls: "" },
  DISABLED:            { label: "Disabled",             cls: "warning" },
};

function OperationalFeedBadge({ wsStatus, telemetryUrl, mavlinkSupport, commandCapabilities }) {
  const [open, setOpen] = useState(false);
  const status = WS_STATUS_META[wsStatus] ?? WS_STATUS_META.IDLE;
  const protocols = (mavlinkSupport.protocolVersions ?? []).map(version => `v${version}`).join(" / ") || "MAVLink";
  const dialects = (mavlinkSupport.dialects ?? []).join(", ") || "Unavailable";

  return (
    <div className={`operational-feed-badge ${open ? "is-open" : ""}`}>
      <button
        type="button"
        className="operational-feed-badge__trigger"
        onClick={() => setOpen(current => !current)}
        aria-expanded={open}
        aria-describedby="operational-feed-details"
      >
        <span className="source-status__dot" style={{ background: status.color }}/>
        <span>MAVLink</span>
        <strong>{status.label}</strong>
        <Icon name="expand" size={10}/>
      </button>
      <div id="operational-feed-details" className="operational-feed-badge__details" role="tooltip">
        <div><span>Endpoint</span><strong title={telemetryUrl}>{telemetryUrl || "Not configured"}</strong></div>
        <div><span>Protocol</span><strong>{protocols}</strong></div>
        <div><span>Dialects</span><strong>{dialects}</strong></div>
        <div><span>Commands</span><strong className={commandCapabilities.target ? "success" : "warning"}>{commandCapabilities.target ? "ACK transport ready" : "Read-only"}</strong></div>
        <small>Hover, focus, or click the badge to inspect the live feed.</small>
      </div>
    </div>
  );
}

// The primary Fleet Management hub: browse/search/create/edit aircraft,
// swarms, and GCS locations. Lives inside SidePanel's "FLEET" category
// flyout (see getPopupContent's "FLEET" case) alongside the existing
// connection-status/stat-grid content — this section is additive, not a
// second competing panel. Detailed create/edit for each entity type opens
// through the existing popup system (AircraftConfigPanel/GcsDetailsPanel/
// SwarmDetailsPanel), never inline here — this stays a browse/navigate/
// bulk-select surface per the "sidebar for hierarchy, popups for editing"
// split the brief calls for.
function FleetHubSection({
  acs, stations, zones = [], fleetStore, onCreateAircraft, onEditAircraft, onRemoveGcs, onEditGcs,
  onToggleGcsDraw, onOpenSwarmCreate, onInspectSwarm, onSelectAircraft, onGoToLocation, selCount,
  onToggleStartZoneDraw = () => {}, onEditZone = () => {},
  validation = { conflicts: [], conflictsBySubjectId: {}, severityBySubjectId: {}, counts: {} },
  history = [], onSaveFleet = () => {}, onLoadFleet = () => {},
  onImportAircraftJSON = () => {}, onDownloadAircraftTemplate = () => {},
  selectedIds = new Set(), onToggleAircraftSelection = () => {},
  onBulkUpdateFleet = () => {}, onBulkDeleteFleet = () => {}, onAllocateAircraftSystemIds = () => {},
  safetyRules = {}, onSafetyRulesChange = () => {},
}) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [sortMode, setSortMode] = useState("NAME");
  const [managementSelection, setManagementSelection] = useState({
    AIRCRAFT: new Set(),
    SWARMS: new Set(),
    GCS: new Set(),
    START_ZONES: new Set(),
  });
  const [viewMode, setViewMode] = useState(loadFleetViewMode);
  const [activeTab, setActiveTab] = useState("AIRCRAFT");
  const q = query.trim().toLowerCase();
  const matches = (text) => !q || String(text || "").toLowerCase().includes(q);

  const swarmEntities = fleetStore ? fleetStore.getByType("swarm") : [];
  const startZones = zones.filter(z => zoneKindOf(z) === ZONE_KIND.GROUND_START);
  const filteredAircraft = acs
    .filter(ac => matches(ac.name) || matches(ac.tailNumber) || matches(ac.callsign))
    .filter(ac => {
      if (statusFilter === "ALL") return true;
      if (statusFilter === "ISSUES") return Boolean(validation.severityBySubjectId[ac.fleetEntityId ?? ac.id]);
      return ac.fleetStatus === statusFilter;
    })
    .sort((first, second) => {
      if (sortMode === "STATUS") return String(first.fleetStatus).localeCompare(String(second.fleetStatus));
      if (sortMode === "SYSTEM_ID") return Number(first.id) - Number(second.id);
      return String(first.name).localeCompare(String(second.name));
    });
  const filteredGcs = stations.filter(g => matches(g.properties.name) || matches(g.properties.callsign));
  const filteredSwarms = swarmEntities.filter(s => matches(s.properties.name) || matches(`SWARM-${parseFleetNumericId(s.id)}`));
  const filteredStartZones = startZones.filter(z => matches(z.properties.name));
  const disabledCount = acs.filter(ac => ac.fleetStatus === "DISABLED").length;
  const conflictCount = validation.conflicts.length;
  const subjectSeverity = id => validation.severityBySubjectId[id] ?? null;
  const showPage = page => viewMode === "SINGLE" || activeTab === page;
  const allIdsByType = {
    AIRCRAFT: acs.flatMap(aircraft => aircraft.fleetEntityId ? [aircraft.fleetEntityId] : []),
    SWARMS: swarmEntities.map(swarm => swarm.id),
    GCS: stations.map(station => station.id),
    START_ZONES: startZones.map(zone => zone.id),
  };
  const filteredIdsByType = {
    AIRCRAFT: filteredAircraft.flatMap(aircraft => aircraft.fleetEntityId ? [aircraft.fleetEntityId] : []),
    SWARMS: filteredSwarms.map(swarm => swarm.id),
    GCS: filteredGcs.map(station => station.id),
    START_ZONES: filteredStartZones.map(zone => zone.id),
  };
  const managementSelectedByType = Object.fromEntries(Object.entries(allIdsByType).map(([entityType, ids]) => {
    const validIds = new Set(ids);
    return [entityType, new Set([...managementSelection[entityType]].filter(id => validIds.has(id)))];
  }));
  const selectedForManagement = entityType => managementSelectedByType[entityType];
  const replaceManagementSelection = (entityType, ids) => {
    setManagementSelection(current => ({ ...current, [entityType]: new Set(ids) }));
  };
  const toggleManagementSelection = (entityType, id) => {
    setManagementSelection(current => {
      const next = new Set(current[entityType]);
      if (next.has(id)) next.delete(id); else next.add(id);
      return { ...current, [entityType]: next };
    });
  };
  const bulkControlProps = entityType => ({
    entityType,
    selectedIds: selectedForManagement(entityType),
    filteredIds: filteredIdsByType[entityType],
    allIds: allIdsByType[entityType],
    stations,
    startZones,
    swarms: swarmEntities.map(swarm => ({ ...swarm, numericId: parseFleetNumericId(swarm.id) })),
    onSelectFiltered: () => replaceManagementSelection(entityType, filteredIdsByType[entityType]),
    onSelectAll: () => replaceManagementSelection(entityType, allIdsByType[entityType]),
    onClearSelection: () => replaceManagementSelection(entityType, []),
    onApply: onBulkUpdateFleet,
    onDelete: onBulkDeleteFleet,
    onAllocateSystemIds: onAllocateAircraftSystemIds,
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(FLEET_VIEW_STORAGE_KEY, viewMode);
    } catch {
      // Preference persistence is optional in restricted browser sessions.
    }
  }, [viewMode]);

  return (
    <div className={`fleet-hub fleet-hub--${viewMode.toLowerCase()}`}>
      <div className="fleet-hub__view-switch" role="group" aria-label="Fleet layout">
        <button type="button" className={viewMode === "TABBED" ? "active" : ""} onClick={() => setViewMode("TABBED")}>Tabbed</button>
        <button type="button" className={viewMode === "SINGLE" ? "active" : ""} onClick={() => setViewMode("SINGLE")}>Single Page</button>
      </div>
      {viewMode === "TABBED" && (
        <div className="fleet-hub__tabs" role="tablist" aria-label="Fleet management pages">
          {[
            ["AIRCRAFT", `Aircraft ${filteredAircraft.length}`],
            ["SWARMS", `Swarms ${filteredSwarms.length}`],
            ["GCS", `GCS ${filteredGcs.length}`],
            ["START_ZONES", `Staging Zones ${filteredStartZones.length}`],
            ["SAFETY", "Safety"],
            ["CONFLICTS", `Conflicts ${conflictCount}`],
            ["HISTORY", "History"],
          ].map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={activeTab === id} className={activeTab === id ? "active" : ""} onClick={() => setActiveTab(id)}>{label}</button>
          ))}
        </div>
      )}
      <input
        className="context-menu__input"
        style={{ width: "100%", margin: "10px 0 8px" }}
        placeholder="Search aircraft, swarms, GCS…"
        value={query}
        onChange={e => setQuery(e.target.value)}
      />
      <div className="fleet-hub__filters">
        <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label="Filter aircraft status">
          <option value="ALL">All status</option>
          <option value="CONNECTED">Connected</option>
          <option value="AWAITING_TELEMETRY">Awaiting telemetry</option>
          <option value="CONFIGURED">Configured</option>
          <option value="DISABLED">Disabled</option>
          <option value="ISSUES">Validation issues</option>
        </select>
        <select value={sortMode} onChange={event => setSortMode(event.target.value)} aria-label="Sort aircraft">
          <option value="NAME">Sort: Name</option>
          <option value="SYSTEM_ID">Sort: System ID</option>
          <option value="STATUS">Sort: Status</option>
        </select>
      </div>
      <div className="fleet-hub__toolbar">
        <button type="button" className="cmd-btn ghost" onClick={onSaveFleet} title="Export Fleet entities, safety rules, and map drawings"><Icon name="save" size={11}/> Export</button>
        <button type="button" className="cmd-btn ghost" onClick={onLoadFleet} title="Validate and import a Fleet workspace"><Icon name="load" size={11}/> Import</button>
        <span className={validation.counts.critical ? "critical" : validation.counts.warning ? "warning" : "success"}>
          {conflictCount ? `${conflictCount} finding${conflictCount === 1 ? "" : "s"}` : "Validated"}
        </span>
      </div>

      <div className="sidebar-popup__divider"/>

      {showPage("SAFETY") && <DisclosureSection title="Safety Rules" defaultOpen={viewMode === "TABBED"}>
        <div className="fleet-safety-grid">
          {[
            ["minAircraftSeparationMeters", "Aircraft separation"],
            ["minGcsSeparationMeters", "GCS separation"],
            ["minStartZoneSeparationMeters", "Staging Zone separation"],
            ["minRestrictedZoneClearanceMeters", "Restricted clearance"],
            ["boundarySafetyMarginMeters", "Boundary margin"],
          ].map(([key, label]) => (
            <label key={key}><span>{label}</span><input type="number" min="0" step="1" value={safetyRules[key] ?? 0} onChange={event => onSafetyRulesChange({ [key]: Math.max(0, Number(event.target.value) || 0) })}/><small>m</small></label>
          ))}
          <label className="fleet-safety-toggle"><input type="checkbox" checked={safetyRules.requireVerifiedTerrain !== false} onChange={event => onSafetyRulesChange({ requireVerifiedTerrain: event.target.checked })}/><span>Require verified terrain</span></label>
          <label className="fleet-safety-toggle"><input type="checkbox" checked={safetyRules.requireFullGcsCoverage !== false} onChange={event => onSafetyRulesChange({ requireFullGcsCoverage: event.target.checked })}/><span>Require full GCS coverage</span></label>
        </div>
      </DisclosureSection>}

      <div className="fleet-hub__sections">
      {showPage("AIRCRAFT") && <FleetHubSubsection
        title={`Aircraft (${filteredAircraft.length}${disabledCount ? ` · ${disabledCount} disabled` : ""})`}
        onCreate={onCreateAircraft}
        createTitle="Configure a new aircraft"
        extraHeaderActions={<>
          <button type="button" className="cmd-btn ghost" style={{ padding: "2px 6px" }} onClick={onDownloadAircraftTemplate} title="Download an example aircraft-import JSON file showing the format">
            <Icon name="save" size={11}/> Template
          </button>
          <button type="button" className="cmd-btn ghost" style={{ padding: "2px 6px" }} onClick={onImportAircraftJSON} title="Bulk-create aircraft from a JSON file — see Template for the format">
            <Icon name="load" size={11}/> Import JSON
          </button>
        </>}
      >
        <FleetBulkControls {...bulkControlProps("AIRCRAFT")}/>
        {filteredAircraft.length === 0 && <div className="flyout-empty">No aircraft configured or connected.</div>}
        {filteredAircraft.map(ac => {
          const meta = FLEET_STATUS_META[ac.fleetStatus] || FLEET_STATUS_META.UNCONFIGURED;
          return (
            <AssetRow key={ac.id}
              title={ac.name}
              meta={`${meta.label}${ac.swarmId != null ? ` · SWARM-${ac.swarmId}` : ""}${ac.assignedGcsId ? " · GCS-assigned" : ""}`}
              severity={subjectSeverity(ac.fleetEntityId ?? ac.id)}
              selected={ac.fleetEntityId ? selectedForManagement("AIRCRAFT").has(ac.fleetEntityId) : false}
              onClick={() => {
                onSelectAircraft(ac.id);
                if (ac.currentCoords) onGoToLocation(ac.currentCoords);
                onEditAircraft(ac.id);
              }}
              actions={[
                ac.fleetEntityId && {
                  icon: "settings",
                  active: selectedForManagement("AIRCRAFT").has(ac.fleetEntityId),
                  title: selectedForManagement("AIRCRAFT").has(ac.fleetEntityId) ? "Remove from Fleet management selection" : "Add to Fleet management selection",
                  onClick: () => toggleManagementSelection("AIRCRAFT", ac.fleetEntityId),
                },
                { icon: "check", active: selectedIds.has(ac.id), title: selectedIds.has(ac.id) ? "Remove from flight selection" : "Add to flight selection", onClick: () => onToggleAircraftSelection(ac.id) },
                ac.currentCoords && { icon: "locate", title: "Go to location", onClick: () => onGoToLocation(ac.currentCoords) },
              ].filter(Boolean)}
            />
          );
        })}
      </FleetHubSubsection>}

      {showPage("SWARMS") && <FleetHubSubsection
        title={`Swarms (${filteredSwarms.length})`}
        onCreate={selCount >= 2 ? onOpenSwarmCreate : null}
        createTitle={selCount >= 2 ? "Create swarm from selection" : "Select 2+ aircraft on the map first"}
      >
        <FleetBulkControls {...bulkControlProps("SWARMS")}/>
        {filteredSwarms.length === 0 && <div className="flyout-empty">No swarms. Select 2+ aircraft on the map, then Create Swarm.</div>}
        {filteredSwarms.map(s => {
          const numericId = parseFleetNumericId(s.id);
          const memberCount = acs.filter(ac => ac.swarmId === numericId).length;
          return (
            <AssetRow key={s.id}
              title={s.properties.name || `SWARM-${numericId}`}
              meta={`${memberCount} aircraft${s.properties.leaderId != null ? " · has leader" : " · no leader"}`}
              severity={subjectSeverity(s.id)}
              selected={selectedForManagement("SWARMS").has(s.id)}
              onClick={() => onInspectSwarm(numericId)}
              actions={[{
                icon: "settings",
                active: selectedForManagement("SWARMS").has(s.id),
                title: selectedForManagement("SWARMS").has(s.id) ? "Remove from Fleet management selection" : "Add to Fleet management selection",
                onClick: () => toggleManagementSelection("SWARMS", s.id),
              }]}
            />
          );
        })}
      </FleetHubSubsection>}

      {showPage("GCS") && <FleetHubSubsection
        title={`GCS (${filteredGcs.length})`}
        onCreate={onToggleGcsDraw}
        createTitle="Click a point on the map to place a GCS"
      >
        <FleetBulkControls {...bulkControlProps("GCS")}/>
        {filteredGcs.length === 0 && <div className="flyout-empty">No GCS locations placed yet.</div>}
        {filteredGcs.map(g => (
          <AssetRow key={g.id}
            title={g.properties.callsign || g.properties.name || g.id.toUpperCase()}
            meta={`${g.properties.operationalState || "ACTIVE"} · ${g.properties.designation || "PRIMARY"}`}
            severity={subjectSeverity(g.id)}
            selected={selectedForManagement("GCS").has(g.id)}
            onClick={() => { onGoToLocation(g.position); onEditGcs(g.id); }}
            onDelete={() => onRemoveGcs(g.id)}
            actions={[{
              icon: "settings",
              active: selectedForManagement("GCS").has(g.id),
              title: selectedForManagement("GCS").has(g.id) ? "Remove from Fleet management selection" : "Add to Fleet management selection",
              onClick: () => toggleManagementSelection("GCS", g.id),
            }]}
          />
        ))}
      </FleetHubSubsection>}

      {showPage("START_ZONES") && <FleetHubSubsection
        title={`Staging Zones (${filteredStartZones.length})`}
        onCreate={onToggleStartZoneDraw}
        createTitle="Draw a Staging Zone on the map"
      >
        <FleetBulkControls {...bulkControlProps("START_ZONES")}/>
        {filteredStartZones.length === 0 && <div className="flyout-empty">No Staging Zones drawn yet.</div>}
        {filteredStartZones.map(z => {
          const assignedCount = acs.filter(ac => ac.assignedStartZoneId === z.id).length;
          const capacity = z.properties.maxAircraftCapacity;
          return (
            <AssetRow key={z.id}
              swatch={z.properties.color}
              title={z.properties.name || z.id.replace("zone-", "ZONE-")}
              meta={`${assignedCount}${capacity ? `/${capacity}` : ""} aircraft assigned`}
              severity={subjectSeverity(z.id)}
              selected={selectedForManagement("START_ZONES").has(z.id)}
              onClick={() => { onGoToLocation(z.coordinates); onEditZone(z.id); }}
              actions={[{
                icon: "settings",
                active: selectedForManagement("START_ZONES").has(z.id),
                title: selectedForManagement("START_ZONES").has(z.id) ? "Remove from Fleet management selection" : "Add to Fleet management selection",
                onClick: () => toggleManagementSelection("START_ZONES", z.id),
              }]}
            />
          );
        })}
      </FleetHubSubsection>}
      </div>

      {showPage("CONFLICTS") && (
        <>
          <div className="sidebar-popup__divider"/>
          <div className="flyout-section-header"><span>Conflicts ({conflictCount})</span></div>
          <div className="fleet-validation-list">
            {conflictCount === 0 && <div className="flyout-empty">No Fleet validation conflicts.</div>}
            {validation.conflicts.slice(0, 20).map(conflict => (
              <button key={conflict.id} type="button" className={`fleet-validation-item fleet-validation-item--${conflict.severity}`}
                onClick={() => conflict.coordinates && onGoToLocation(conflict.coordinates)}>
                <Icon name="warning" size={11}/><span>{conflict.message}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {showPage("HISTORY") && (
        <>
          <div className="sidebar-popup__divider"/>
          <div className="flyout-section-header"><span>Recent Activity</span></div>
          <div className="fleet-history-list">
            {history.length === 0 && <div className="flyout-empty">No activity recorded yet.</div>}
            {[...history].reverse().slice(0, 8).map(event => (
              <div key={event.id}><time>{new Date(event.timestamp).toLocaleTimeString("en-GB", { hour12: false })}</time><span>{event.action} {event.entityId}</span></div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function FleetHubSubsection({ title, onCreate, createTitle, extraHeaderActions, children }) {
  return (
    <section className="fleet-hub__section">
      <div className="flyout-section-header">
        <span>{title}</span>
        <div className="flyout-section-header__actions">
          {extraHeaderActions}
          {onCreate && (
            <button type="button" className="cmd-btn ghost" style={{ padding: "2px 6px" }} onClick={onCreate} title={createTitle}>
              <Icon name="plus" size={11}/> New
            </button>
          )}
        </div>
      </div>
      {children}
    </section>
  );
}

// Prefer a source-reported center of mass for the whole-fleet figure. When
// the MAVLink gateway does not publish one, compute the aggregate from the
// current live aircraft positions.
//
// A single fleet-wide average was the ONLY figure shown here before — with
// two or more swarms operating apart from each other (the normal case, not
// an edge case), averaging every aircraft's position together produces a
// point that sits between the swarms and represents neither one, not a
// meaningful "center of mass" for anybody. Each swarm's own centroid (same
// engine/swarmMath.js#computeSwarmCentroid SwarmCentroidLayer.jsx already
// draws on the map) is listed below the fleet figure, colored with that
// swarm's own getSwarmColor so it visually matches its aircraft/map marker.
function CenterOfMassStat({ acs, centerOfMassRef, swarmNames = {} }) {
  const live = centerOfMassRef?.current;
  let lat, lon, source;
  // Fleet-configured aircraft awaiting an initial position (fleetStore.js)
  // can legitimately have no currentCoords yet — unlike telemetry-only
  // aircraft, which always have one from creation (see
  // telemetryReconciler.js's makeAircraft gate) — so this average must skip
  // them rather than assume every entry has a position.
  const positioned = acs.filter(a => Array.isArray(a.currentCoords));
  if (live) {
    lat = live.lat; lon = live.lon; source = "backend";
  } else if (positioned.length > 0) {
    lat = positioned.reduce((s, a) => s + a.currentCoords[0], 0) / positioned.length;
    lon = positioned.reduce((s, a) => s + a.currentCoords[1], 0) / positioned.length;
    source = "local";
  }

  const swarmIds = [...new Set(acs.filter(a => a.swarmId != null).map(a => a.swarmId))].sort((a, b) => a - b);
  const swarmCentroids = swarmIds
    .map(swarmId => ({ swarmId, centroid: computeSwarmCentroid(acs, swarmId) }))
    .filter(s => s.centroid);

  return (
    <div className="count-selector" style={{ marginTop: 8 }}>
      <div className="count-selector__label">
        Fleet Center of Mass
        {lat != null && (
          <span style={{ marginLeft: 8, fontSize: 10, opacity: 0.7 }}>
            ({source === "backend" ? "backend" : "local average"})
          </span>
        )}
      </div>
      {lat != null ? (
        <div style={{ fontSize: 12, fontFamily: "var(--font-mono)", color: "var(--c-accent)", marginTop: 4 }}>
          {lat.toFixed(4)}, {lon.toFixed(4)}
        </div>
      ) : (
        <div style={{ fontSize: 11, color: "var(--c-muted)", marginTop: 4 }}>No fleet</div>
      )}
      {swarmCentroids.length > 0 && (
        <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 3 }}>
          {swarmCentroids.map(({ swarmId, centroid }) => (
            <div key={swarmId} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
              <span className="color-swatch" style={{ background: getSwarmColor(swarmId) }}/>
              <span style={{ color: "var(--c-muted)", flexShrink: 0 }}>
                {swarmNames[swarmId] || `SWARM-${swarmId}`}
              </span>
              <span style={{ fontFamily: "var(--font-mono)", color: "var(--c-text)" }}>
                {centroid[0].toFixed(4)}, {centroid[1].toFixed(4)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function formatEta(seconds) {
  if (!seconds || seconds <= 0 || !isFinite(seconds)) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function AlertStrip({ logRef, full = false, max = UI_CONFIG.alertStripMaxItems, filter }) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const t = setInterval(() => {
      const all = (logRef.current || []).filter(a => !filter || filter[a.type] !== false);
      setItems(all.slice(-max).reverse());
    }, UI_CONFIG.alertStripPollIntervalMs);
    return () => clearInterval(t);
  }, [logRef, max, filter]);

  if (!items.length) {
    return full ? <div className="flyout-empty">No active alerts.</div> : null;
  }
  return (
    <div className={`alert-strip ${full ? "alert-strip--full" : ""}`}>
      {items.map((a, i) => (
        <div key={i} className={`alert-item ${a.type}`}>
          <span>{a.msg}</span>
          <span className="alert-item__time">{a.time}</span>
        </div>
      ))}
    </div>
  );
}
