import { useEffect } from "react";
import * as Cesium from "cesium";
import { useCesiumViewer } from "./MapView.jsx";
import MapLasso from "./MapLasso.jsx";
import AircraftLayer from "./AircraftLayer.jsx";
import MeasureLayer from "./MeasureLayer.jsx";
import TargetLayer from "./TargetLayer.jsx";
import RouteDrawLayer from "./RouteDrawLayer.jsx";
import AreaDrawLayer from "./AreaDrawLayer.jsx";
import MarkerLayer from "./MarkerLayer.jsx";
import MousePositionReadout from "./MousePositionReadout.jsx";
import DiveProjectionLayer from "./DiveProjectionLayer.jsx";
import SwarmCentroidLayer from "./SwarmCentroidLayer.jsx";
import SwapHighlightLayer from "./SwapHighlightLayer.jsx";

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
  diveEnabled,
  centerUavRef,
  swapHighlightIds,
}) {
  const viewer = useCesiumViewer();

  // Week 2 (Issue #29): Center-UAV needs direct camera access, which only
  // exists inside this viewer-context tree — App.jsx has no viewer
  // reference of its own. Exposing the action via a ref (rather than lifting
  // the viewer itself) keeps viewer ownership exactly where it already is.
  useEffect(() => {
    if (!viewer || !centerUavRef) return undefined;
    centerUavRef.current = (ac) => {
      if (!ac) return;
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(ac.lon, ac.lat, Math.max((ac.alt ?? 0) + 2500, 3500)),
        orientation: { heading: 0, pitch: Cesium.Math.toRadians(-45), roll: 0 },
        duration: 1.2,
      });
    };
    return () => {
      if (centerUavRef) centerUavRef.current = null;
    };
  }, [viewer, centerUavRef]);

  return (
    <>
      <MousePositionReadout viewer={viewer} />
      <DiveProjectionLayer viewer={viewer} subscribe={subscribe} selectedRef={selection.selectedRef} enabled={diveEnabled} />
      <SwarmCentroidLayer viewer={viewer} subscribe={subscribe} />
      <SwapHighlightLayer viewer={viewer} subscribe={subscribe} highlightIds={swapHighlightIds} />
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
