import { useCallback, useRef, useState } from "react";
import MapView from "./components/MapView.jsx";
import MapLayers from "./components/MapLayers.jsx";
import ToolPanel from "./components/ToolPanel.jsx";
import SwarmSummary from "./components/SwarmSummary.jsx";
import CameraPanel from "./components/CameraPanel.jsx";
import ExpanderPanel from "./components/ExpanderPanel.jsx";
import ContextActionMenu from "./components/ContextActionMenu.jsx";
import TargetDetailsPanel from "./components/TargetDetailsPanel.jsx";
import RouteDetailsPanel from "./components/RouteDetailsPanel.jsx";
import AreaDetailsPanel from "./components/AreaDetailsPanel.jsx";
import MarkerDetailsPanel from "./components/MarkerDetailsPanel.jsx";
import HudBar from "./components/HudBar.jsx";
import Toast from "./components/Toast.jsx";
import DrawHintOverlay from "./components/DrawHintOverlay.jsx";
import MeasureDeleteConfirm from "./components/MeasureDeleteConfirm.jsx";
import FormationPanel from "./components/FormationPanel.jsx";
import TelemetryPanel from "./components/TelemetryPanel.jsx";
import SwapPanel from "./components/SwapPanel.jsx";
import { useSimulation } from "./hooks/useSimulation.js";
import { useThrottledSnapshot } from "./hooks/useThrottledSnapshot.js";
import { useSelection } from "./hooks/useSelection.js";
import { useDrawingStore } from "./hooks/useDrawingStore.js";
import { PRIORITY_COLORS } from "./engine/swarmColors.js";
import { DRAWING_TYPE } from "./engine/constants.js";
import { resolveLeader } from "./engine/formations.js";

export default function App() {
  const [activeTool, setActiveToolRaw] = useState("SELECT");
  const [rulerMode, setRulerMode] = useState("LINEAR");
  const [drawMode, setDrawMode] = useState("ROUTE");
  const [expanderOpen, setExpanderOpen] = useState(false);
  const [mapSwapped, setMapSwapped] = useState(false);
  const [contextMenu, setContextMenu] = useState(null);
  const [editingTargetId, setEditingTargetId] = useState(null);
  const [editingRouteId, setEditingRouteId] = useState(null);
  const [editingAreaId, setEditingAreaId] = useState(null);
  const [editingMarkerId, setEditingMarkerId] = useState(null);

  const [toast, setToast] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const hintDataRef = useRef(null);

  // Week 2 (Issues #28-#30): activeFormations mirrors formationsRef (the
  // sim-tick-owned Map) into React state purely so the UI re-renders when a
  // formation changes — the same "ref for the hot path, state for display"
  // split useSelection.js already uses for selectedIds/selectedRef.
  const [activeFormations, setActiveFormations] = useState({});
  const [diveEnabled, setDiveEnabled] = useState(false);
  const [swapOpen, setSwapOpen] = useState(false);
  const [swapHighlightIds, setSwapHighlightIds] = useState([null, null]);
  const centerUavRef = useRef(null);

  const { fleetRef, subscribe, formationsRef } = useSimulation();
  const snapshot = useThrottledSnapshot(fleetRef);
  const selection = useSelection();
  const { drawings, store } = useDrawingStore();
  const activeToolCancelRef = useRef(null);

  // Trigger auto-dismissing toast notifications
  const triggerToast = useCallback((text, error = false) => {
    setToast({ text, error, key: Date.now() });
  }, []);

  // INT-007: switching tools (including via the toolbar) discards any
  // in-progress drawing of the tool being left.
  const setActiveTool = useCallback((tool) => {
    activeToolCancelRef.current?.();
    setActiveToolRaw(tool);
  }, []);

  const targets = drawings.filter((d) => d.type === DRAWING_TYPE.TARGET);
  const routes = drawings.filter((d) => d.type === DRAWING_TYPE.ROUTE);
  const areas = drawings.filter((d) => d.type === DRAWING_TYPE.AREA);
  const measurements = drawings.filter((d) => d.type === DRAWING_TYPE.MEASUREMENT);
  const markers = drawings.filter((d) => d.type === DRAWING_TYPE.MARKER);

  // Opening a details drawer automatically closes the timeline expander
  // to avoid cluttered screens (UI-009)
  const openTargetDetails = useCallback((id) => {
    setEditingTargetId(id);
    setExpanderOpen(false);
  }, []);

  const openRouteDetails = useCallback((id) => {
    setEditingRouteId(id);
    setExpanderOpen(false);
  }, []);

  const openAreaDetails = useCallback((id) => {
    setEditingAreaId(id);
    setExpanderOpen(false);
  }, []);

  const openMarkerDetails = useCallback((id) => {
    setEditingMarkerId(id);
    setExpanderOpen(false);
  }, []);

  const handleDeleteMeasurement = useCallback((id, x, y) => {
    setDeleteConfirm({ id, x, y });
  }, []);

  const confirmDeleteMeasurement = () => {
    if (deleteConfirm) {
      store.remove(deleteConfirm.id);
      triggerToast("Measurement deleted.");
      setDeleteConfirm(null);
    }
  };

  // Toggling the expander closes all detail drawers
  const handleToggleExpander = useCallback(() => {
    setExpanderOpen((v) => {
      if (!v) {
        setEditingTargetId(null);
        setEditingRouteId(null);
        setEditingAreaId(null);
        setEditingMarkerId(null);
      }
      return !v;
    });
  }, []);

  // SEL-005/US-OPR-02: directs the selected UAV(s) toward a clicked point.
  // No live command channel exists until Week 3 (PRD §13); re-targeting each
  // selected UAV's orbit center is the Week 1 stand-in that still visibly
  // demonstrates "direct the group to a map location."
  const directSelectionTo = useCallback(
    (ll) => {
      const ids = selection.selectedRef.current;
      fleetRef.current.forEach((ac) => {
        if (ids.has(ac.id)) ac.center = ll;
      });
      triggerToast(`Directed selection to point.`);
    },
    [selection, fleetRef, triggerToast]
  );

  // Issue #28: commands a formation for the swarm the current selection
  // resolves to (FormationPanel only ever calls this when eligible). Leader
  // is resolved deterministically and kept stable across re-commands unless
  // it's no longer a member (engine/formations.js's resolveLeader).
  const commandFormation = useCallback(
    (swarmId, type) => {
      const members = fleetRef.current.filter((ac) => ac.swarmId === swarmId);
      const previous = formationsRef.current.get(swarmId);
      const leaderId = resolveLeader(members, previous?.leaderId);
      const next = { type, leaderId };
      formationsRef.current.set(swarmId, next);
      setActiveFormations((prev) => ({ ...prev, [swarmId]: next }));
      triggerToast(`Formation ${type} commanded.`);
    },
    [fleetRef, formationsRef, triggerToast]
  );

  const clearFormation = useCallback(
    (swarmId) => {
      formationsRef.current.delete(swarmId);
      setActiveFormations((prev) => {
        const next = { ...prev };
        delete next[swarmId];
        return next;
      });
      triggerToast("Formation cleared.");
    },
    [formationsRef, triggerToast]
  );

  // Issue #30: exchanges swarm membership for two UAVs. Any active
  // formation for either affected swarm is cleared rather than silently
  // left referencing a rank/leader that's no longer accurate — the operator
  // can re-command a formation for the new membership if desired.
  const handleSwapUavs = useCallback(
    (idA, idB) => {
      const a = fleetRef.current.find((ac) => ac.id === idA);
      const b = fleetRef.current.find((ac) => ac.id === idB);
      if (!a || !b || a.id === b.id || a.swarmId === b.swarmId) return false;
      const swarmA = a.swarmId;
      const swarmB = b.swarmId;
      a.swarmId = swarmB;
      b.swarmId = swarmA;
      formationsRef.current.delete(swarmA);
      formationsRef.current.delete(swarmB);
      setActiveFormations((prev) => {
        const next = { ...prev };
        delete next[swarmA];
        delete next[swarmB];
        return next;
      });
      triggerToast(`Swapped ${a.tail} and ${b.tail} between swarms.`);
      return true;
    },
    [fleetRef, formationsRef, triggerToast]
  );

  const handleCenterUav = useCallback((ac) => centerUavRef.current?.(ac), []);

  // Stable identity is required here: SwapPanel's effect depends on this
  // callback, so an inline arrow function (a new reference every App
  // render) would re-run that effect every render — which calls this,
  // which calls setSwapHighlightIds, which re-renders App, which recreates
  // the inline function, forever. Caught live via a real "Maximum update
  // depth exceeded" React error during this session's validation pass.
  const handleSwapSelectionChange = useCallback((a, b) => setSwapHighlightIds([a, b]), []);

  const openMiddleDoubleClickMenu = useCallback((pos, ll) => {
    setContextMenu({ x: pos.x, y: pos.y, lat: ll[0], lng: ll[1] });
  }, []);

  const handleDefineTargetFromMenu = () => {
    if (!contextMenu) return;
    const { id } = store.add(DRAWING_TYPE.TARGET, [contextMenu.lat, contextMenu.lng], {
      name: `Target ${store.getByType(DRAWING_TYPE.TARGET).length + 1}`,
      priority: "IMPORTANT",
      color: PRIORITY_COLORS.IMPORTANT,
      altitude: 0,
    });
    openTargetDetails(id);
  };

  // US-OPR-03/SAVE-003: "Define Marker" — a saved reference point with just
  // a name and location, distinct from Target's priority-carrying model.
  const handleDefineMarkerFromMenu = () => {
    if (!contextMenu) return;
    const { id } = store.add(DRAWING_TYPE.MARKER, [contextMenu.lat, contextMenu.lng], {
      name: `Marker ${store.getByType(DRAWING_TYPE.MARKER).length + 1}`,
    });
    openMarkerDetails(id);
  };

  // Dev-only debug hook (mirrors MapView.jsx's existing window.__viewer),
  // used to drive/verify selection and formation state from outside React
  // during manual testing — never present in a production build.
  if (import.meta.env.DEV) {
    window.__debug = { fleetRef, selection, formationsRef, activeFormations, commandFormation, clearFormation, handleSwapUavs, store };
  }

  const editingTarget = editingTargetId ? store.getById(editingTargetId) : null;
  const editingRoute = editingRouteId ? store.getById(editingRouteId) : null;
  const editingArea = editingAreaId ? store.getById(editingAreaId) : null;
  const editingMarker = editingMarkerId ? store.getById(editingMarkerId) : null;

  return (
    <div className="app-shell">
      <ToolPanel
        activeTool={activeTool}
        setActiveTool={setActiveTool}
        expanderOpen={expanderOpen}
        onToggleExpander={handleToggleExpander}
        rulerMode={rulerMode}
        setRulerMode={setRulerMode}
        drawMode={drawMode}
        setDrawMode={setDrawMode}
      />

      <div className="viewport-stack">
        <div
          className={`map-container ${mapSwapped ? "map-container--pip" : "map-container--main"} ${
            activeTool !== "SELECT" ? "map-container--placing" : ""
          }`}
        >
          <MapView>
            <MapLayers
              activeTool={activeTool}
              setActiveTool={setActiveTool}
              rulerMode={rulerMode}
              drawMode={drawMode}
              fleetRef={fleetRef}
              subscribe={subscribe}
              selection={selection}
              onDirectSelectionTo={directSelectionTo}
              onOpenContextMenu={openMiddleDoubleClickMenu}
              activeToolCancelRef={activeToolCancelRef}
              store={store}
              targets={targets}
              routes={routes}
              areas={areas}
              measurements={measurements}
              markers={markers}
              onOpenTargetDetails={openTargetDetails}
              onOpenRouteDetails={openRouteDetails}
              onOpenAreaDetails={openAreaDetails}
              onOpenMarkerDetails={openMarkerDetails}
              onDeleteMeasurement={handleDeleteMeasurement}
              onTargetPlaced={openTargetDetails}
              onRoutePlaced={openRouteDetails}
              onAreaPlaced={openAreaDetails}
              hintDataRef={hintDataRef}
              diveEnabled={diveEnabled}
              centerUavRef={centerUavRef}
              swapHighlightIds={swapHighlightIds}
            />
          </MapView>
        </div>

        <div className={`camera-container ${mapSwapped ? "camera-container--main" : "camera-container--pip"}`}>
          <CameraPanel
            fleet={snapshot}
            selectedIds={selection.selectedIds}
            mapSwapped={mapSwapped}
            onToggleSwap={() => setMapSwapped((v) => !v)}
          />
        </div>

        <div className="right-panel-stack">
          <SwarmSummary fleet={snapshot} onOpenSwap={() => setSwapOpen(true)} />
          <FormationPanel
            fleet={snapshot}
            selectedIds={selection.selectedIds}
            activeFormations={activeFormations}
            onCommand={commandFormation}
            onClear={clearFormation}
          />
          <TelemetryPanel
            fleet={snapshot}
            selectedIds={selection.selectedIds}
            targets={targets}
            markers={markers}
            onCenterUav={handleCenterUav}
            diveEnabled={diveEnabled}
            onToggleDive={() => setDiveEnabled((v) => !v)}
          />
        </div>
      </div>

      {swapOpen && (
        <SwapPanel
          fleet={snapshot}
          onClose={() => setSwapOpen(false)}
          onSwap={handleSwapUavs}
          onSelectionChange={handleSwapSelectionChange}
        />
      )}

      {expanderOpen && <ExpanderPanel fleet={snapshot} onClose={() => setExpanderOpen(false)} />}

      {contextMenu && (
        <ContextActionMenu
          x={contextMenu.x}
          y={contextMenu.y}
          hasSelection={selection.selectedRef.current.size > 0}
          onGoToPoint={() => directSelectionTo([contextMenu.lat, contextMenu.lng])}
          onDefineTarget={handleDefineTargetFromMenu}
          onDefineMarker={handleDefineMarkerFromMenu}
          onClose={() => setContextMenu(null)}
        />
      )}

      {editingTarget && (
        <TargetDetailsPanel
          target={editingTarget}
          onSave={store.update}
          onSaveSuccess={(msg) => triggerToast(msg)}
          onDelete={(id) => {
            store.remove(id);
            triggerToast("Target deleted successfully.");
            setEditingTargetId(null);
          }}
          onClose={() => setEditingTargetId(null)}
        />
      )}
      {editingRoute && (
        <RouteDetailsPanel
          route={editingRoute}
          onSave={store.update}
          onSaveSuccess={(msg) => triggerToast(msg)}
          onDelete={(id) => {
            store.remove(id);
            triggerToast("Route deleted successfully.");
            setEditingRouteId(null);
          }}
          onClose={() => setEditingRouteId(null)}
        />
      )}
      {editingArea && (
        <AreaDetailsPanel
          area={editingArea}
          onSave={store.update}
          onSaveSuccess={(msg) => triggerToast(msg)}
          onDelete={(id) => {
            store.remove(id);
            triggerToast("Area deleted successfully.");
            setEditingAreaId(null);
          }}
          onClose={() => setEditingAreaId(null)}
        />
      )}
      {editingMarker && (
        <MarkerDetailsPanel
          marker={editingMarker}
          onSave={store.update}
          onSaveSuccess={(msg) => triggerToast(msg)}
          onDelete={(id) => {
            store.remove(id);
            triggerToast("Marker deleted successfully.");
            setEditingMarkerId(null);
          }}
          onClose={() => setEditingMarkerId(null)}
        />
      )}

      <HudBar
        activeTool={activeTool}
        drawMode={drawMode}
        rulerMode={rulerMode}
        selectedCount={selection.selectedIds.size}
      />

      <DrawHintOverlay
        activeTool={activeTool}
        drawMode={drawMode}
        rulerMode={rulerMode}
        hintDataRef={hintDataRef}
        selectedCount={selection.selectedIds.size}
      />

      <Toast message={toast} onDone={() => setToast(null)} />

      {deleteConfirm && (
        <MeasureDeleteConfirm
          x={deleteConfirm.x}
          y={deleteConfirm.y}
          onConfirm={confirmDeleteMeasurement}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}
