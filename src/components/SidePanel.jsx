// components/SidePanel.jsx
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import SidebarPopup from "./SidebarPopup.jsx";
import SidebarCollapseButton from "./SidebarCollapseButton.jsx";
import MissionHistoryPanel from "./MissionHistoryPanel.jsx";
import { measurementLabel } from "./MeasureLayer.jsx";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";
import { BAROMETER_MODE, normalizeQnhHpa } from "../engine/barometer.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { DEFAULT_HUD_CONFIG, DEFAULT_LAYER_VISIBILITY } from "../config/hudConfig.js";
import DisclosureSection from "./DisclosureSection.jsx";
import Icon from "./icons/Icon.jsx";

const MEASURE_MODES = [
  { id:"LINEAR", label:"Linear", icon:"measure-linear" },
  { id:"AREA",   label:"Area",   icon:"measure-area" },
  { id:"CIRCLE", label:"Circle", icon:"measure-circle" },
];

// Backend'in alarm severity'leri (kinematik/alarms/models.py#AlarmSeverity) —
// mevcut client "alert" tipi (info/warning/danger) ile KARIŞTIRILMAZ, bu
// ayrı, backend-üretimli bir sistem (bkz. dosya başı ALERTS case'i).
const ALARM_SEVERITY_META = {
  INFO:     { color:"#5b6472", label:"Info" },
  WARNING:  { color:"#f5a623", label:"Warning" },
  ERROR:    { color:"#ff8a3d", label:"Error" },
  CRITICAL: { color:"#ff3b55", label:"Critical" },
};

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

// Category buttons under the "Assets" section — each opens a portal popup
// (SidebarPopup) listing that category's items. Icon-only in collapsed mode.
const ASSET_CATEGORIES = [
  { id:"ZONES",        label:"Zones",        icon:"poly-shape" },
  { id:"ROUTES",       label:"Routes",       icon:"route" },
  { id:"TARGETS",      label:"Targets",      icon:"target" },
  { id:"MEASUREMENTS", label:"Measurements", icon:"ruler" },
  { id:"MARKERS",      label:"Markers",      icon:"marker-pin" },
  { id:"MISSIONS",     label:"Missions",     icon:"list" },
];
const SYSTEM_CATEGORIES = [
  { id:"LAYERS",  label:"Layers",  icon:"layers" },
  { id:"LOITER",  label:"Loiter",  icon:"orbit" },
  { id:"HISTORY", label:"History", icon:"expander" },
  { id:"ALERTS",  label:"Alerts",  icon:"warning" },
  { id:"ACTIONS", label:"Actions", icon:"more" },
  { id:"FLEET",   label:"Fleet",   icon:"hash" },
];

export const SIDEBAR_WIDTH = { expanded: 208, collapsed: 38 };
const HUD_CFG_WIDTH = 300;
const COLLAPSED_SUBTOOL_BUTTON_SIZE = 28;
const COLLAPSED_SUBTOOL_GAP = 4;
const COLLAPSED_SUBTOOL_PADDING_Y = 10;
const COLLAPSED_SUBTOOL_EDGE_MARGIN = 8;
const POPUP_LAYOUT_STORAGE_KEY = "gcs.sidebar-popup-layouts.v1";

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
  acs, missions = [], timeline = null,
  selCount, movingCount, alertCount,
  onOpenReport, alertLogRef,
  backendAlarmsRef,
  onSelectMany = () => {},
  aircraftCount = 25,
  aircraftCountOptions = [],
  onAircraftCountChange = () => {},
  wsStatus = "IDLE",
  telemetryUrl = "",
  mavlinkSupport = {},
  commandCapabilities = {},
  collapsed = false,
  onToggleCollapse = () => {},
  onSaveDrawings = () => {},
  onLoadDrawings = () => {},
  selectTool = {},
  zoneTool = {},
  routeTool = {},
  targetTool = {},
  measureTool = {},
  markerTool = {},
  expanderOpen = false,
  onToggleExpander = () => {},
  centerOfMassRef = null,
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
}) {
  // Each tool hook (useZoneTool, useRouteTool, ...) returns a cohesive object;
  // unpacked here to the old flat names so the JSX below stays readable.
  const { active: selectToolActive = false, toggle: onToggleSelectTool = () => {} } = selectTool;
  const {
    items: zones = [], remove: onRemoveZone = () => {}, edit: onEditZone = () => {},
    active: zoneDrawActive = false, toggleDraw: onToggleZoneDraw = () => {},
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
    items: measurements = [], remove: onRemoveMeasurement = () => {}, mode: measureMode = "LINEAR",
    active: measureActive = false, toggleDraw: onToggleMeasure = () => {},
  } = measureTool;
  const { items: markers = [], remove: onRemoveMarker = () => {} } = markerTool;

  // Zone/Route/Target/Measurement Details panels are a separate popup system
  // from this component's own openPopups (they're opened by clicking a
  // drawing ON THE MAP, not from the category rail) — the collapsed Ruler/
  // Draw subtool flyout's z-index priority boost below only checked
  // openPopups, so a details panel (always effectively "pinned") still sat
  // underneath the floating subtool flyout instead of the other way around,
  // unlike every other popup in this app.
  const anyDetailsPanelOpen = !!(zoneTool.editing || routeTool.editing || targetTool.editing || measureTool.editing);

  const activeMissions = missions.filter(m => m.status === "ACTIVE");
  const alarmedCount = acs.filter(a => a.geofenceAlert || a.collisionAlert).length;
  const lowBatCount = acs.filter(a => Number.isFinite(a.battery) && a.battery < 20).length;

  // Inline sub-mode row for the Ruler/Draw tools: null | "RULER" | "DRAW".
  const [openFlyout, setOpenFlyout] = useState(null);
  // Several category popups can coexist when pinned. Unpinned popups stay
  // transient so the sidebar does not turn into accidental window clutter.
  const [openPopups, setOpenPopups] = useState([]);
  const [popupLayouts, setPopupLayouts] = useState(loadPopupLayouts);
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
    if (!zoneDrawActive && !routeDrawActive && !measureActive) setOpenFlyout(null);
  }, [zoneDrawActive, routeDrawActive, measureActive]);

  useEffect(() => {
    if (!collapsed) setCollapsedFlyoutTop(null);
  }, [collapsed]);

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

  // Ruler/Draw sub-mode rows render INLINE (not in a portal popup), so unlike
  // the category buttons below, they need the sidebar's real expanded width
  // to stay legible — auto-expand first if the rail is collapsed.
  const expandIfCollapsed = () => { if (collapsed) onToggleCollapse(); };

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
  const handleExpanderClick   = () => { closeTransientOverlays(); setOpenFlyout(null); onToggleExpander(); };
  const handleMeasureSubClick = (id) => { setOpenFlyout(null); onToggleMeasure(id); };
  const handleZoneSubClick    = () => { setOpenFlyout(null); onToggleZoneDraw(); };
  const handleRouteSubClick   = () => { setOpenFlyout(null); onToggleRouteDraw(); };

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
  const togglePin = (id) => setOpenPopups(prev => prev.map(p => p.id === id ? { ...p, pinned: !p.pinned } : p));
  const focusPopup = (id) => {
    zCounterRef.current += 1;
    const z = zCounterRef.current;
    setOpenPopups(prev => prev.map(p => p.id === id ? { ...p, z } : p));
  };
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
  const categoryCount = (id) => ({
    ZONES: zones.length, ROUTES: routes.length, TARGETS: targets.length,
    MEASUREMENTS: measurements.length, MARKERS: markers.length,
    MISSIONS: activeMissions.length, LAYERS: enabledLayerCount, LOITER: selCount, ALERTS: alertCount, FLEET: acs.length,
  }[id] ?? null);

  const collapsedSubtoolCount = openFlyout === "RULER" ? MEASURE_MODES.length : 2;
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
        <button
          ref={drawButtonRef}
          className={btnCls((zoneDrawActive || routeDrawActive) ? "active" : "")}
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
            <button className={subBtnCls(zoneDrawActive)} data-tool="zone" onClick={handleZoneSubClick} title="Draw No-Fly Zone">
              <Icon name="poly-shape" size={12}/><SubLabel>No-Fly Zone</SubLabel>
            </button>
            <button
              className={subBtnCls(routeDrawActive)}
              data-tool="route"
              onClick={handleRouteSubClick}
              title={selCount === 0 ? "Draw route (saved even without a selection, assign it later)" : "Draw Custom Route"}
            >
              <Icon name="route" size={12}/><SubLabel>Custom Route</SubLabel>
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

  // Returns { title, body } for the active popup id.
  const getPopupContent = (id) => {
    switch (id) {
      case "ZONES":
        return { title: "Zones", body: assetList(zones, z => (
          <AssetRow key={z.id}
            swatch={z.properties.color}
            title={z.properties.name || z.id.replace("zone-", "ZONE-")}
            meta={`${z.coordinates.length} pts`}
            onClick={() => onEditZone(z.id)}
            onDelete={() => onRemoveZone(z.id)}
            actions={[{ icon: "locate", title: "Go to location", onClick: () => onGoToLocation(z.coordinates) }]}
          />
        ), "No zones drawn yet.") };
      case "ROUTES":
        return { title: "Routes", body: assetList(routes, r => (
          (() => {
            const preflight = routePreflightById[r.id];
            const warningCount = preflight?.warnings?.length ?? 0;
            const meta = `${r.coordinates.length} pts${warningCount ? ` · ${warningCount} warning${warningCount > 1 ? "s" : ""}` : ""}`;
            return (
          <AssetRow key={r.id}
            title={r.properties.name || r.id.replace("route-", "ROUTE-")}
            meta={meta}
            onClick={() => onEditRoute(r.id)}
            onDelete={() => onRemoveRoute(r.id)}
            actions={[
              { icon: "locate", title: "Go to location", onClick: () => onGoToLocation(r.coordinates) },
              selCount > 0 && {
                icon: "plane-send",
                title: `Send ${selCount} selected UAV${selCount > 1 ? "s" : ""} to this route`,
                onClick: () => onSendRouteToSelection(r.coordinates),
              },
            ].filter(Boolean)}
          />
            );
          })()
        ), "No routes drawn yet.") };
      case "LAYERS":
        return { title: "Layers", body: (
          <LayerManager
            visibility={effectiveLayerVisibility}
            onChange={(key, value) => onLayerVisibilityChange({ ...effectiveLayerVisibility, [key]: value })}
            presets={LAYER_PRESETS}
            onApplyPreset={(preset) => onApplyLayerPreset({ ...DEFAULT_LAYER_VISIBILITY, ...preset.visibility })}
            snapToGeometry={snapToGeometry}
            onSnapToGeometryChange={onSnapToGeometryChange}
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
            />
          );
        }, "No targets marked yet.") };
      case "MEASUREMENTS":
        return { title: "Measurements", body: assetList(measurements, m => (
          <AssetRow key={m.id}
            title={m.id.replace("measurement-", "MEASURE-")}
            meta={measurementLabel(m)}
            onClick={() => onGoToLocation(m.coordinates)}
            onDelete={() => onRemoveMeasurement(m.id)}
          />
        ), "No measurements yet.") };
      case "MARKERS":
        return { title: "Markers", body: assetList(markers, mk => (
          <AssetRow key={mk.id}
            title={mk.properties.label || mk.id.replace("marker-", "MARKER-")}
            onClick={() => onGoToLocation(mk.coordinates)}
            onDelete={() => onRemoveMarker(mk.id)}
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
        return { title: "Alerts", body: (
          <>
            <div className="telemetry-panel__title">Telemetry Alarms</div>
            <BackendAlarmStrip alarmsRef={backendAlarmsRef} />
            <div className="telemetry-panel__title">Command Notices</div>
            <AlertStrip logRef={alertLogRef} full max={50} filter={hudConfig.alertFilter}/>
          </>
        ) };
      case "HISTORY":
        return { title: "Mission History / Replay", width: 780, body: <MissionHistoryPanel timeline={timeline}/> };
      case "ACTIONS":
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
      case "FLEET":
        return { title: "Fleet", body: (
          <div className="flyout-list">
            <div className="count-selector">
              <div className="count-selector__label">
                Aircraft Count
                <span className="source-status">
                  <span className="source-status__dot" style={{ background: (WS_STATUS_META[wsStatus] ?? WS_STATUS_META.IDLE).color }}/>
                  {(WS_STATUS_META[wsStatus] ?? WS_STATUS_META.IDLE).label}
                </span>
              </div>
              <div className="count-selector__buttons">
                {aircraftCountOptions.map(count => (
                  <button key={count}
                    className={`count-selector-btn ${aircraftCount === count ? "active" : ""}`}
                    onClick={() => onAircraftCountChange(count)}>
                    {count}
                  </button>
                ))}
              </div>
              <div className="operational-feed-meta">
                <div><span>Endpoint</span><strong title={telemetryUrl}>{telemetryUrl || "Not configured"}</strong></div>
                <div><span>Protocol</span><strong>{(mavlinkSupport.protocolVersions ?? []).map(v => `v${v}`).join(" / ") || "MAVLink"}</strong></div>
                <div><span>Dialects</span><strong>{(mavlinkSupport.dialects ?? []).join(", ") || "Unavailable"}</strong></div>
                <div><span>Commands</span><strong className={commandCapabilities.target ? "success" : "warning"}>{commandCapabilities.target ? "ACK transport ready" : "Read-only"}</strong></div>
              </div>
            </div>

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

            <CenterOfMassStat acs={acs} centerOfMassRef={centerOfMassRef}/>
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
              className={`collapsed-subtool-btn ${zoneDrawActive ? "active" : ""}`.trim()}
              data-tool="zone"
              onClick={handleZoneSubClick}
              title="Draw No-Fly Zone"
              aria-label="Draw No-Fly Zone"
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
            layout={popupLayouts[p.id]}
            onLayoutChange={(layout) => rememberPopupLayout(p.id, layout)}
            width={width}
          >
            {body}
          </SidebarPopup>
        );
      })}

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

        <HudConfigSection title="Panel Visibility">
          <ToggleRow label="Swarm Summary" hint="Top-right fleet roster card"
            checked={hudConfig.showSwarmSummary} onChange={v => setHudConfig({ showSwarmSummary: v })}/>
          <ToggleRow label="Command Bar Hint" hint="Middle-click hint in the top bar"
            checked={hudConfig.showCommandHint} onChange={v => setHudConfig({ showCommandHint: v })}/>
          <ToggleRow label="Bottom Bar Hint" hint="Interaction hint in the footer"
            checked={hudConfig.showBottomHint} onChange={v => setHudConfig({ showBottomHint: v })}/>
        </HudConfigSection>

        <HudConfigSection title="Editing">
          <ToggleRow label="Edit Review Mode" hint="Zone/route/measurement edits are staged with undo/redo — an old-vs-new comparison opens before applying. Off: edits save immediately, as before."
            checked={hudConfig.editReviewMode} onChange={v => setHudConfig({ editReviewMode: v })}/>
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

  return (
    <div className="loiter-control">
      <div className={`loiter-control__selection ${canCommand ? "ready" : ""}`}>
        <Icon name="plane-send" size={13}/>
        {canCommand
          ? `${selectedCount} aircraft selected`
          : !commandEnabled
            ? commandUnavailableReason || "MAVLink command link unavailable"
            : "Select aircraft to command a loiter"}
      </div>

      <section className="loiter-control__section">
        <div className="loiter-control__heading">Circular Orbit</div>
        <div className="loiter-control__hint">Centered on the selected group at command time.</div>
        <label className="loiter-control__field">
          <span>Radius</span>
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
        </label>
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

      <section className="loiter-control__section">
        <div className="loiter-control__heading">Freeform Loop</div>
        <div className="loiter-control__hint">Continuously cycles a saved route, including its final-to-first leg.</div>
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

function LayerManager({
  visibility,
  onChange,
  presets,
  onApplyPreset,
  snapToGeometry,
  onSnapToGeometryChange,
}) {
  const layerRows = [
    ["zones", "Zones", "No-fly and restricted polygons"],
    ["routes", "Routes", "Saved route paths and waypoint circles"],
    ["targets", "Targets", "Target points and names"],
    ["measurements", "Measurements", "Ruler lines, areas, circles, and anchors"],
    ["markers", "Markers", "Operator map notes"],
    ["airports", "Airports", "Airport and heliport reference markers"],
    ["airspaces", "Real Airspace", "Published CTR, TMA, restricted, and controlled polygons from configured GeoJSON"],
    ["coordinateGrid", "Latitude / Longitude Grid", "Adaptive WGS84 graticule for 2D and 2.5D map views"],
    ["coordinateGridLabels", "Coordinate Grid Labels", "Adaptive latitude and longitude labels"],
    ["labels", "Labels", "Route, zone, target, marker, measurement, and airport text"],
    ["trails", "Aircraft Trails", "Recent aircraft path traces"],
    ["routeGuidance", "Route Guidance", "Dashed active leg from each moving aircraft to its next waypoint"],
    ["aircraftClusters", "Traffic Clusters", "Optional aggregate markers for dense low-zoom traffic"],
  ];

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

      <div className="sidebar-popup__divider"/>

      {layerRows.map(([key, label, hint]) => (
        <ToggleRow
          key={key}
          label={label}
          hint={hint}
          checked={visibility[key] !== false}
          onChange={(value) => onChange(key, value)}
        />
      ))}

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

function AssetRow({ swatch, title, meta, onClick, onDelete, actions = [] }) {
  return (
    <div className="asset-row">
      <div className={`asset-row__body ${onClick ? "asset-row__body--clickable" : ""}`} onClick={onClick}>
        {swatch && <span className="color-swatch" style={{ background: swatch }}/>}
        <span className="asset-row__main">
          <span className="asset-row__title">{title}</span>
          {meta != null && <span className="asset-row__meta">{meta}</span>}
        </span>
      </div>
      {actions.map((a, i) => (
        <button
          key={i}
          type="button"
          className="asset-row__action"
          style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={a.onClick}
          title={a.title}
        >
          <Icon name={a.icon} size={12}/>
        </button>
      ))}
      <button
        type="button"
        className="asset-row__delete"
        style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
        onClick={onDelete}
        title="Delete"
      >
        <Icon name="trash" size={12}/>
      </button>
    </div>
  );
}

// Prefer a source-reported center of mass. When the MAVLink gateway does not
// publish one, compute the aggregate from the current live aircraft positions.
function CenterOfMassStat({ acs, centerOfMassRef }) {
  const live = centerOfMassRef?.current;
  let lat, lon, source;
  if (live) {
    lat = live.lat; lon = live.lon; source = "backend";
  } else if (acs.length > 0) {
    lat = acs.reduce((s, a) => s + a.currentCoords[0], 0) / acs.length;
    lon = acs.reduce((s, a) => s + a.currentCoords[1], 0) / acs.length;
    source = "local";
  }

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
    </div>
  );
}

function formatEta(seconds) {
  if (!seconds || seconds <= 0 || !isFinite(seconds)) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

// Backend'in ürettiği (kinematik/alarms/ paketi) aktif alarmların listesi —
// AlertStrip'in AYNI polling deseni (ref her 500ms okunur), ama TAMAMEN
// FARKLI bir kaynak: bunlar frontend'de HİÇBİR eşik/kural hesaplanmadan,
// backend'den olduğu gibi gösterilen telemetri alarmlarıdır (LOW_BATTERY,
// GPS_LOST, GEOFENCE_BREACH vb. — bkz. kinematik/alarms/rules.py).
function BackendAlarmStrip({ alarmsRef }) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const t = setInterval(() => {
      setItems((alarmsRef?.current || []).slice().reverse());
    }, 500);
    return () => clearInterval(t);
  }, [alarmsRef]);

  if (!items.length) {
    return <div className="flyout-empty">No active alarms.</div>;
  }
  return (
    <div className="alert-strip alert-strip--full">
      {items.map(a => {
        const meta = ALARM_SEVERITY_META[a.severity] ?? ALARM_SEVERITY_META.INFO;
        return (
          <div key={a.id} className="alert-item" style={{ borderLeft: `3px solid ${meta.color}` }}>
            <span>
              <span className="color-swatch" style={{ background: meta.color }}/>{" "}
              UNIT-{String(a.aircraftId).padStart(3, "0")} — {a.message}
            </span>
            <span className="alert-item__time">{new Date(a.timestamp).toLocaleTimeString("en-GB", { hour12: false })}</span>
          </div>
        );
      })}
    </div>
  );
}

function AlertStrip({ logRef, full = false, max = 6, filter }) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const t = setInterval(() => {
      const all = (logRef.current || []).filter(a => !filter || filter[a.type] !== false);
      setItems(all.slice(-max).reverse());
    }, 500);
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
