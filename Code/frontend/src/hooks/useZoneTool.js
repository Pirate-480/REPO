// hooks/useZoneTool.js
// Yasak bölge çizim aracı: DRAW_ZONE modunun aç/kapa'sı, çizim bitince/iptal
// olunca drawingStore'a kaydetme, ve panelden düzenlenen bölgenin (editingId)
// kendi state'i. drawingStore'daki "zone" tipi kayıtların TEK sahibi bu hook.

import { useCallback, useState } from "react";
import { drawingAreaIsValid } from "../engine/drawingGeometry.js";
import { ZONE_KIND, ZONE_KIND_DEFAULTS } from "../config/zoneKinds.js";
import { GROUND_START_ZONE_DEFAULTS } from "../config/fleetSafety.js";
import { useStableFilteredList } from "./useStableFilteredList.js";
import { prefetchRestrictedAreas } from "@proxy/backendMissionClient.js";

const isZone = (d) => d.type === "zone";

// Converts a drawn zone's raw [[lat,lng],...] points into the GeoJSON Feature
// the backend expects — GeoJSON uses [lng,lat] order (the reverse of this
// app's [lat,lng] convention) and wants a closed ring. Duplicated from
// useRouteTool.js's/useBackendTelemetryEngine.js's identical private copy
// (format-only, not policy) rather than shared, matching those files' own
// precedent of not exporting it.
function zoneToRestrictedFeature(points, name) {
  const ring = points.map(([lat, lng]) => [lng, lat]);
  const [firstLat, firstLng] = points[0];
  const [lastLat, lastLng] = points[points.length - 1];
  if (firstLat !== lastLat || firstLng !== lastLng) ring.push([firstLng, firstLat]);
  return { type: "Feature", properties: { name: name || "" }, geometry: { type: "Polygon", coordinates: [ring] } };
}

export function useZoneTool({
  drawingStore, interactionMode, setInteractionMode, notify = () => {},
  geometryMode, enforceBoundaryRules = true,
}) {
  const [editingId, setEditingId] = useState(null);
  // Which kind the NEXT drawn zone will be tagged as — set by toggleDraw's
  // kind argument (see SidePanel.jsx's Draw flyout: "No-Fly Zone" vs
  // "Staging Zone" sub-buttons both enter the same DRAW_ZONE
  // interaction mode, distinguished only by this).
  const [pendingKind, setPendingKind] = useState(ZONE_KIND.RESTRICTED);

  // Stable across unrelated store mutations (a different zone/route/target/
  // measurement being added, edited or dragged) — only produces a new array
  // reference when a "zone" record was actually added/changed/removed. See
  // useStableFilteredList.js's header for why a plain useMemo on the whole
  // store array wasn't enough (that only fixed the telemetry-tick flicker,
  // not same-session cross-type drag edits).
  const items = useStableFilteredList(drawingStore.drawings, isZone);

  // useCallback so ZoneDrawLayer.jsx (a React.memo'd, otherwise mostly-idle
  // layer) can actually skip re-rendering on an unrelated telemetry tick —
  // a plain inline function here would give it a fresh reference every
  // MapWindow render, defeating the memo before it runs. Same fix already
  // applied to useTargetTool.js/useGcsTool.js.
  const onFinish = useCallback((points) => {
    // MUST be the exact same check ZoneDrawLayer.jsx's permanent render
    // effect uses (drawingAreaIsValid with these same geometryMode/
    // enforceBoundaryRules) — this used to gate on the mode-agnostic
    // isFillableBoundary (engine/geometry.js) instead, which diverges from
    // drawingAreaIsValid under Legacy geometry mode (isSimplePolygon
    // rejects a self-intersecting ring; isFillableBoundary tolerates it via
    // its own face decomposition). A boundary that passed THIS check but
    // failed the render effect's check still got saved with zero visible
    // entities — present in drawingStore/the sidebar list, invisible on the
    // map.
    if (drawingAreaIsValid(points, geometryMode, enforceBoundaryRules)) {
      const defaults = ZONE_KIND_DEFAULTS[pendingKind] ?? ZONE_KIND_DEFAULTS[ZONE_KIND.RESTRICTED];
      const groundStartDefaults = pendingKind === ZONE_KIND.GROUND_START ? {
        ...GROUND_START_ZONE_DEFAULTS,
        placementPattern: "GRID",
        aircraftPerRow: 1,
        terrainStatus: "UNVERIFIED",
      } : {};
      const id = drawingStore.add("zone", points, {
        ...defaults,
        ...groundStartDefaults,
        name: "",
        zoneKind: pendingKind,
      });
      // A staging zone has exactly one identity across the UI and backend
      // authoritative workspace. The operational-sync layer sends this same
      // drawing record to the backend, so its drawing id is the canonical
      // ground-zone id; no separately maintained static-id mapping exists.
      if (pendingKind === ZONE_KIND.GROUND_START) {
        drawingStore.update(id, { properties: { groundZoneId: id } });
      }
      setEditingId(id);
      // Fire-and-forget the instant a No-Fly Zone is drawn — warms the
      // backend's tile/terrain and node-mask context for this area before
      // any real /plan request considers it (see kinematik/uav_adapter.py#
      // prefetch_restricted_areas). Only meaningful for RESTRICTED zones,
      // the only kind the backend's own planner ever avoids.
      if (pendingKind === ZONE_KIND.RESTRICTED) {
        prefetchRestrictedAreas([zoneToRestrictedFeature(points, "")]).catch(() => {});
      }
    } else {
      notify("Zone not saved: the boundary does not enclose an area yet.");
    }
    setInteractionMode("NORMAL");
  }, [pendingKind, drawingStore, notify, setInteractionMode, geometryMode, enforceBoundaryRules]);

  // Explicit set/toggle rather than the generic toggle(mode) helper: two
  // different kinds share ONE interaction mode (DRAW_ZONE), so naively
  // calling toggle("DRAW_ZONE") while already drawing a different kind would
  // turn drawing OFF instead of switching kind (toggle() flips to NORMAL
  // whenever the mode is already active).
  const toggleDraw = useCallback((kind = ZONE_KIND.RESTRICTED) => {
    if (interactionMode === "DRAW_ZONE" && pendingKind === kind) {
      setInteractionMode("NORMAL");
    } else {
      setPendingKind(kind);
      setInteractionMode("DRAW_ZONE");
    }
  }, [interactionMode, pendingKind, setInteractionMode]);

  const onCancel = useCallback(() => setInteractionMode("NORMAL"), [setInteractionMode]);
  const closeEditing = useCallback(() => setEditingId(null), []);
  const save = useCallback((id, patch) => drawingStore.update(id, patch), [drawingStore]);

  return {
    items,
    active: interactionMode === "DRAW_ZONE",
    pendingKind,
    toggleDraw,
    onFinish,
    onCancel,
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save,
    remove: drawingStore.remove,
    closeEditing,
  };
}
