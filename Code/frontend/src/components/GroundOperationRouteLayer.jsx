// components/GroundOperationRouteLayer.jsx
// Renders the ACTUAL backend-computed path for every aircraft with an active
// ground/twin command — GroundAircraftState.active_route/remaining_route
// (see kinematik/ground_operations.py's GroundAircraftState, whose own
// docstring says "the frontend only renders these; it never computes a
// route or advances an aircraft by itself"). Covers TAXI/TAKEOFF/CLIMB
// (GroundOperationsService's own kinematics) AND every SimulationTwin
// command (FOLLOW_ROUTE/GO_TO_POINT/GO_TO_TARGET/GO_TO_MARKER/DIVE_NOW/
// RETURN_TO_RUNWAY/JOIN_SWARM/LEAVE_SWARM) — sync_twin_aircraft() mirrors
// the twin's route into this same GroundAircraftState every tick, so one
// layer covers both.
//
// Same imperative Cesium entity pattern as MissionRouteLayer.jsx, driven off
// MapWindow's already-polled `groundOperationStatus.aircraft` prop instead
// of a telemetry-engine subscription (this data isn't on that engine).
import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { HEIGHT_DATUM } from "../config/geodesy.js";

// Mirrors GroundPhaseDrawLayer.jsx's PHASE_STYLE palette so the one-shot
// draw preview and the backend-authoritative rendered path read as the same
// command type; EXECUTING_COMMAND (SimulationTwin route) gets its own color
// since it isn't a ground phase at all.
const PHASE_COLOR = {
  TAXIING: "#f5a623", TAXI_HOLD: "#f5a623", QUEUED_FOR_TAKEOFF: "#f5a623",
  TAKING_OFF: "#8bc34a", INITIAL_CLIMB: "#8bc34a",
  CLIMBING: "#b388ff",
  EXECUTING_COMMAND: "#33d2bf",
};
const DEFAULT_COLOR = "#8ea1a0";
const colorCache = new Map();
function colorFor(phase) {
  const hex = PHASE_COLOR[phase] ?? DEFAULT_COLOR;
  let color = colorCache.get(hex);
  if (!color) { color = Cesium.Color.fromCssColorString(hex); colorCache.set(hex, color); }
  return color;
}

function toPositions(points) {
  return (points ?? [])
    .filter(p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon))
    .map(p => latLngToCartesian([p.lat, p.lon], p.alt ?? 0, HEIGHT_DATUM.EGM96_MSL));
}

export default function GroundOperationRouteLayer({ viewer, aircraft = [], visible = true }) {
  const entitiesByIdRef = useRef(new Map());

  useEffect(() => {
    if (!viewer) return undefined;

    const removeFor = (aircraftId) => {
      const group = entitiesByIdRef.current.get(aircraftId);
      if (!group) return;
      removeCesiumEntities(viewer, group.entities);
      entitiesByIdRef.current.delete(aircraftId);
    };

    if (!visible) {
      Array.from(entitiesByIdRef.current.keys()).forEach(removeFor);
      return undefined;
    }

    const seen = new Set();
    for (const state of aircraft) {
      const aircraftId = state.aircraft_id;
      if (!aircraftId || !state.active_command_id) continue;
      const points = (state.remaining_route?.length ? state.remaining_route : state.active_route) ?? [];
      if (points.length < 2) continue;
      seen.add(aircraftId);

      const signature = `${state.active_command_id}:${points.length}:${state.phase}`;
      const existing = entitiesByIdRef.current.get(aircraftId);
      if (existing?.signature === signature) continue;
      if (existing) removeCesiumEntities(viewer, existing.entities);

      const color = colorFor(state.phase);
      const groundHugging = state.phase !== "EXECUTING_COMMAND" && state.phase !== "CLIMBING";
      const entity = viewer.entities.add({
        id: `ground-op-route-${aircraftId}`,
        polyline: {
          positions: toPositions(points), width: 3,
          material: new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.9), dashLength: 12 }),
          ...(groundHugging ? { disableDepthTestDistance: Number.POSITIVE_INFINITY } : {}),
        },
      });
      entitiesByIdRef.current.set(aircraftId, { entities: [entity], signature });
    }

    Array.from(entitiesByIdRef.current.keys()).forEach(aircraftId => {
      if (!seen.has(aircraftId)) removeFor(aircraftId);
    });

    return undefined;
  }, [viewer, aircraft, visible]);

  useEffect(() => () => {
    if (viewer) Array.from(entitiesByIdRef.current.values()).forEach(group => removeCesiumEntities(viewer, group.entities));
  }, [viewer]);

  return null;
}
