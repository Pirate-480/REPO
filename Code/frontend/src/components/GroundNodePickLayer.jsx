// components/GroundNodePickLayer.jsx
// Map-interactive picker for Timeline-scheduled TAXI/TAKEOFF commands
// (ExpanderPanel.jsx's CommandEditor "Pick on Map" buttons) — a sibling to
// GroundInfrastructureLayer.jsx, not a modification of it: that layer's
// cartography rendering stays untouched, this one only adds clickable
// entities on top while a pick tool (useTaxiNodePickTool.js/
// useRunwayPickTool.js) is active.
//
// TAXI_NODE mode: every taxi-graph node of the target airport becomes a
// clickable point (id `pick-taxi-node-${node_id}`, see cesiumInteraction.js
// #classifyEntityId), building an ordered chain exactly like
// GroundPhaseDrawLayer.jsx's numbered vertices — except these are graph
// nodes, not free-hand points. There is no client-side segment-adjacency
// data, so every node stays clickable; only the LAST picked node is flagged
// invalid (via `destinationCandidateIds`, the same backend-provided set
// CommandEditor's dropdown already filters against) — the backend remains
// the sole authority at dispatch time either way.
//
// RUNWAY mode: every runway becomes a wide, near-invisible hit-polyline
// (id `pick-runway-${runway_id}`) plus a thin visible highlight, hard-
// filtered to `selectableRunwayIds` (CommandEditor already computes this
// set from the staged aircraft's staging zone — reused, not re-derived).
import { memo, useEffect } from "react";
import * as Cesium from "cesium";
import { classifyEntityId, groundPointPosition, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { drawingPointStyle } from "../engine/drawingMarkerStyle.js";
import { DRAWING_Z_INDEX, GROUND_DRAWING_ARC_TYPE, OPEN_EDGE_WIDTH, dashedLineMaterial } from "../engine/drawingLineStyle.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";

const NODE_COLOR = Cesium.Color.fromCssColorString("#f5a623"); // same as GroundPhaseDrawLayer's TAXI color
const NODE_COLOR_INVALID = Cesium.Color.fromCssColorString("#ff5566");
const RUNWAY_HIT_WIDTH = 26;
const RUNWAY_COLOR_SELECTABLE = Cesium.Color.fromCssColorString("#8bc34a"); // GroundPhaseDrawLayer's TAKEOFF color
const RUNWAY_COLOR_DISABLED = Cesium.Color.fromCssColorString("#5a6a63");

function GroundNodePickLayer({
  viewer, sites = [], mode = null, airportId = null,
  pickedNodeIds = [], destinationCandidateIds = null, selectableRunwayIds = null,
  onTaxiNodeClick, onRunwayClick, onCancel, onUndo, onFinishPicking,
}) {
  const site = mode === "TAXI_NODE" ? sites.find(item => item.airport_id === airportId) ?? null : null;

  useEffect(() => {
    if (!viewer || !mode) return;
    const entities = [];

    if (mode === "TAXI_NODE" && site) {
      for (const node of site.taxi_nodes ?? []) {
        const chainIndex = pickedNodeIds.indexOf(node.node_id);
        const isLast = chainIndex >= 0 && chainIndex === pickedNodeIds.length - 1;
        const isValidDestination = destinationCandidateIds == null || destinationCandidateIds.has(node.node_id);
        const color = isLast && !isValidDestination ? NODE_COLOR_INVALID : NODE_COLOR;
        entities.push(viewer.entities.add({
          id: `pick-taxi-node-${node.node_id}`,
          position: groundPointPosition(viewer, [node.point.lat, node.point.lon]),
          point: drawingPointStyle({
            color,
            fillColor: chainIndex >= 0 ? Cesium.Color.WHITE.withAlpha(0.92) : color.withAlpha(0.32),
            outlineColor: color,
            outlineWidth: isLast ? 3 : 2,
            size: isLast ? "active" : chainIndex >= 0 ? "endpoint" : "vertex",
          }),
          label: chainIndex >= 0 ? {
            text: String(chainIndex + 1),
            font: "800 10px monospace",
            fillColor: color,
            outlineColor: Cesium.Color.BLACK.withAlpha(0.75),
            outlineWidth: 2,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
            verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
            pixelOffset: new Cesium.Cartesian2(0, -14),
            heightReference: Cesium.HeightReference.NONE,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          } : undefined,
        }));
      }
      if (pickedNodeIds.length > 1) {
        const nodesById = Object.fromEntries((site.taxi_nodes ?? []).map(node => [node.node_id, node.point]));
        const positions = pickedNodeIds
          .map(nodeId => nodesById[nodeId])
          .filter(Boolean)
          .map(point => groundPointPosition(viewer, [point.lat, point.lon]));
        if (positions.length > 1) {
          entities.push(viewer.entities.add({
            polyline: {
              positions, width: OPEN_EDGE_WIDTH, clampToGround: true, arcType: GROUND_DRAWING_ARC_TYPE,
              zIndex: DRAWING_Z_INDEX.liveLine, material: dashedLineMaterial(NODE_COLOR, 0.85),
            },
          }));
        }
      }
    }

    if (mode === "RUNWAY") {
      for (const runwaySite of sites) {
        for (const runway of runwaySite.runways ?? []) {
          const selectable = selectableRunwayIds == null || selectableRunwayIds.has(runway.runway_id);
          const positions = [runway.threshold_a, runway.threshold_b]
            .map(point => groundPointPosition(viewer, [point.lat, point.lon]));
          entities.push(viewer.entities.add({
            id: `pick-runway-${runway.runway_id}`,
            polyline: { positions, width: RUNWAY_HIT_WIDTH, clampToGround: true, material: Cesium.Color.WHITE.withAlpha(0.001) },
          }));
          entities.push(viewer.entities.add({
            polyline: {
              positions, width: 4, clampToGround: true,
              material: (selectable ? RUNWAY_COLOR_SELECTABLE : RUNWAY_COLOR_DISABLED).withAlpha(selectable ? 0.85 : 0.35),
            },
          }));
        }
      }
    }

    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, mode, site, sites, pickedNodeIds, destinationCandidateIds, selectableRunwayIds]);

  useScreenSpaceClickHandler(viewer, Boolean(mode), {
    onClick: (e) => {
      const picked = viewer.scene.pick(e.position);
      const hit = classifyEntityId(picked?.id?.id);
      if (!hit) return;
      if (mode === "TAXI_NODE" && hit.kind === "taxiNode") onTaxiNodeClick?.(hit.rawId);
      if (mode === "RUNWAY" && hit.kind === "runway") onRunwayClick?.(hit.rawId);
    },
    onCancel,
  });

  if (!mode) return null;

  return (
    <div className="zone-draw-controls" onPointerDown={event => event.stopPropagation()}>
      {mode === "TAXI_NODE" ? (
        <>
          <div className="zone-draw-controls__status">
            <span>TAXI NODES</span>
            <strong>{pickedNodeIds.length} {pickedNodeIds.length === 1 ? "NODE" : "NODES"}</strong>
          </div>
          <button type="button" onClick={onUndo} disabled={pickedNodeIds.length === 0} title="Undo last node">Undo</button>
          <button type="button" className="zone-draw-controls__close" onClick={onFinishPicking} disabled={pickedNodeIds.length === 0} title="Confirm this chain (destination = last node)">
            Confirm Chain
          </button>
          <button type="button" className="zone-draw-controls__cancel" onClick={onCancel} title="Cancel picking (Esc)">Cancel</button>
        </>
      ) : (
        <>
          <div className="zone-draw-controls__status"><span>CLICK A RUNWAY</span></div>
          <button type="button" className="zone-draw-controls__cancel" onClick={onCancel} title="Cancel picking (Esc)">Cancel</button>
        </>
      )}
    </div>
  );
}

export default memo(GroundNodePickLayer);
