import { useCesiumViewer } from "./MapView.jsx";
import MapLasso from "./MapLasso.jsx";
import AircraftLayer from "./AircraftLayer.jsx";
import MeasureLayer from "./MeasureLayer.jsx";
import TargetLayer from "./TargetLayer.jsx";
import RouteDrawLayer from "./RouteDrawLayer.jsx";
import AreaDrawLayer from "./AreaDrawLayer.jsx";
import MarkerLayer from "./MarkerLayer.jsx";

// Mounted as MapView's child so it can read the Cesium viewer from context
// and fan it out, as a plain prop, to every layer/tool component.
export default function MapLayers({
  activeTool,
  setActiveTool,
  rulerMode,
  drawMode,
  fleetRef,
  subscribe,
  selection,
  onDirectSelectionTo,
  onOpenContextMenu,
  activeToolCancelRef,
  store,
  targets,
  routes,
  areas,
  measurements,
  markers,
  onOpenTargetDetails,
  onOpenRouteDetails,
  onOpenAreaDetails,
  onOpenMarkerDetails,
  onDeleteMeasurement,
  onTargetPlaced,
  onRoutePlaced,
  onAreaPlaced,
  hintDataRef,
}) {
  const viewer = useCesiumViewer();

  return (
    <>
      <MapLasso
        viewer={viewer}
        activeTool={activeTool}
        setActiveTool={setActiveTool}
        fleetRef={fleetRef}
        selection={selection}
        onDirectSelectionTo={onDirectSelectionTo}
        onOpenContextMenu={onOpenContextMenu}
        onOpenTargetDetails={onOpenTargetDetails}
        onOpenRouteDetails={onOpenRouteDetails}
        onOpenAreaDetails={onOpenAreaDetails}
        onOpenMarkerDetails={onOpenMarkerDetails}
        onDeleteMeasurement={onDeleteMeasurement}
        activeToolCancelRef={activeToolCancelRef}
      />
      <AircraftLayer viewer={viewer} subscribe={subscribe} selectedRef={selection.selectedRef} />
      <MarkerLayer viewer={viewer} markers={markers} />
      <MeasureLayer
        viewer={viewer}
        active={activeTool === "RULER"}
        mode={rulerMode}
        activeToolCancelRef={activeToolCancelRef}
        store={store}
        measurements={measurements}
        hintDataRef={hintDataRef}
      />
      <TargetLayer
        viewer={viewer}
        active={activeTool === "TARGET"}
        activeToolCancelRef={activeToolCancelRef}
        store={store}
        targets={targets}
        onPlaced={onTargetPlaced}
      />
      <RouteDrawLayer
        viewer={viewer}
        active={activeTool === "DRAW" && drawMode === "ROUTE"}
        activeToolCancelRef={activeToolCancelRef}
        store={store}
        routes={routes}
        onPlaced={onRoutePlaced}
        hintDataRef={hintDataRef}
      />
      <AreaDrawLayer
        viewer={viewer}
        active={activeTool === "DRAW" && (drawMode === "POLYGON" || drawMode === "CIRCLE")}
        subMode={drawMode === "CIRCLE" ? "CIRCLE" : "POLYGON"}
        activeToolCancelRef={activeToolCancelRef}
        store={store}
        areas={areas}
        onPlaced={onAreaPlaced}
        hintDataRef={hintDataRef}
      />
    </>
  );
}
