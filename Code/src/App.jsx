import { useCallback, useRef, useState } from "react";
import MapView from "./components/MapView.jsx";
import MapLayers from "./components/MapLayers.jsx";
import ToolPanel from "./components/ToolPanel.jsx";
import SubModeBar from "./components/SubModeBar.jsx";
import SwarmSummary from "./components/SwarmSummary.jsx";
import CameraPanel from "./components/CameraPanel.jsx";
import ExpanderPanel from "./components/ExpanderPanel.jsx";
import ContextActionMenu from "./components/ContextActionMenu.jsx";
import TargetDetailsPanel from "./components/TargetDetailsPanel.jsx";
import RouteDetailsPanel from "./components/RouteDetailsPanel.jsx";
import AreaDetailsPanel from "./components/AreaDetailsPanel.jsx";
import { useSimulation } from "./hooks/useSimulation.js";
import { useThrottledSnapshot } from "./hooks/useThrottledSnapshot.js";
import { useSelection } from "./hooks/useSelection.js";
import { useDrawingStore } from "./hooks/useDrawingStore.js";
import { PRIORITY_COLORS } from "./engine/swarmColors.js";
import { DRAWING_TYPE } from "./engine/constants.js";
import { MEASURE_MODES } from "./components/MeasureLayer.jsx";

const DRAW_MODES = ["ROUTE", "POLYGON", "CIRCLE"];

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

  const { fleetRef, subscribe } = useSimulation();
  const snapshot = useThrottledSnapshot(fleetRef);
  const selection = useSelection();
  const { drawings, store } = useDrawingStore();
  const activeToolCancelRef = useRef(null);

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

  const openTargetDetails = useCallback((id) => setEditingTargetId(id), []);
  const openRouteDetails = useCallback((id) => setEditingRouteId(id), []);
  const openAreaDetails = useCallback((id) => setEditingAreaId(id), []);
  const deleteMeasurement = useCallback((id) => store.remove(id), [store]);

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
    },
    [selection, fleetRef]
  );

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
    setEditingTargetId(id);
  };

  const editingTarget = editingTargetId ? store.getById(editingTargetId) : null;
  const editingRoute = editingRouteId ? store.getById(editingRouteId) : null;
  const editingArea = editingAreaId ? store.getById(editingAreaId) : null;

  return (
    <div className="app-shell">
      <ToolPanel
        activeTool={activeTool}
        setActiveTool={setActiveTool}
        expanderOpen={expanderOpen}
        onToggleExpander={() => setExpanderOpen((v) => !v)}
      />

      {activeTool === "RULER" && <SubModeBar modes={MEASURE_MODES} value={rulerMode} onChange={setRulerMode} />}
      {activeTool === "DRAW" && <SubModeBar modes={DRAW_MODES} value={drawMode} onChange={setDrawMode} />}

      <div className="viewport-stack">
        <div className={`map-container ${mapSwapped ? "map-container--pip" : "map-container--main"}`}>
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
              onOpenTargetDetails={openTargetDetails}
              onOpenRouteDetails={openRouteDetails}
              onOpenAreaDetails={openAreaDetails}
              onDeleteMeasurement={deleteMeasurement}
              onTargetPlaced={openTargetDetails}
              onRoutePlaced={openRouteDetails}
              onAreaPlaced={openAreaDetails}
            />
          </MapView>
        </div>

        <div className={`camera-container ${mapSwapped ? "camera-container--main" : "camera-container--pip"}`}>
          <CameraPanel fleet={snapshot} mapSwapped={mapSwapped} onToggleSwap={() => setMapSwapped((v) => !v)} />
        </div>

        <SwarmSummary fleet={snapshot} />
      </div>

      {expanderOpen && <ExpanderPanel fleet={snapshot} onClose={() => setExpanderOpen(false)} />}

      {contextMenu && (
        <ContextActionMenu
          x={contextMenu.x}
          y={contextMenu.y}
          hasSelection={selection.selectedRef.current.size > 0}
          onGoToPoint={() => directSelectionTo([contextMenu.lat, contextMenu.lng])}
          onDefineTarget={handleDefineTargetFromMenu}
          onClose={() => setContextMenu(null)}
        />
      )}

      {editingTarget && (
        <TargetDetailsPanel
          target={editingTarget}
          onSave={store.update}
          onDelete={(id) => {
            store.remove(id);
            setEditingTargetId(null);
          }}
          onClose={() => setEditingTargetId(null)}
        />
      )}
      {editingRoute && (
        <RouteDetailsPanel
          route={editingRoute}
          onSave={store.update}
          onDelete={(id) => {
            store.remove(id);
            setEditingRouteId(null);
          }}
          onClose={() => setEditingRouteId(null)}
        />
      )}
      {editingArea && (
        <AreaDetailsPanel
          area={editingArea}
          onSave={store.update}
          onDelete={(id) => {
            store.remove(id);
            setEditingAreaId(null);
          }}
          onClose={() => setEditingAreaId(null)}
        />
      )}
    </div>
  );
}
