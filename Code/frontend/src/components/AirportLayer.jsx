// components/AirportLayer.jsx
// Static airport/heliport reference markers — data from engine/airportData.js
// (OurAirports.com schema; see that file's header for the real-dataset
// drop-in path). Unlike aircraft, airports never move, so billboards are
// built once per data load rather than updated every tick — closer to
// TargetLayer.jsx's model than AircraftLayer.jsx's. Hover and click are
// self-contained here (a dedicated ScreenSpaceEventHandler doing its own
// scene.pick(), same independence as PinpointCaptureLayer) — airports never
// participate in drawing/editing/dispatch, so there's nothing for them to
// conflict with; click routing back INTO the shared pipeline (see
// useLeftClickTool.js's AIRPORT_ID_PREFIX check) only exists so an airport
// click can't be misread as an aircraft click by the other handlers.
//
// The bundled airport catalog is global. Camera bounds, zoom-aware type
// filtering, and hard marker/label budgets keep the worldwide offline dataset
// responsive at every zoom level.

import { memo, useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, worldToWindowPx, groundRenderHeightMeters, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import { getAirportIconCanvas } from "../engine/iconCache.js";
import { loadAirportsForView, airportLabel } from "../engine/airportData.js";
import { sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";
import Icon from "./icons/Icon.jsx";
import { AIRPORT_LAYER_CONFIG } from "../config/index.js";

const LABEL_HEIGHT_THRESHOLD_M = AIRPORT_LAYER_CONFIG.labelHeightThresholdMeters; // camera below this altitude → labels turn on
const LABEL_HEIGHT_HYSTERESIS_M = AIRPORT_LAYER_CONFIG.labelHeightHysteresisMeters; // buffer so hovering right at the boundary doesn't flicker on/off
const LABEL_FULL_NAME_HEIGHT_THRESHOLD_M = AIRPORT_LAYER_CONFIG.labelFullNameHeightThresholdMeters; // camera below this altitude → label grows from code-only to code + full name
const MAX_LABELS = AIRPORT_LAYER_CONFIG.maxLabels; // hard cap regardless of zoom, see header comment
// Structural array config (camera-height-tiered marker budget) — left as a
// local constant rather than moved into config/index.js: its shape (an
// ordered array of {maxHeight, types, limit} tuples) doesn't fit the
// flat-value convention the rest of this file's centralized constants use,
// and it isn't duplicated anywhere else.
const AIRPORT_RENDER_BUDGETS = [
  { maxHeight: 250000, types: new Set(["large_airport", "medium_airport", "small_airport", "heliport"]), limit: 1800 },
  { maxHeight: 1000000, types: new Set(["large_airport", "medium_airport", "small_airport"]), limit: 1200 },
  { maxHeight: 5000000, types: new Set(["large_airport", "medium_airport"]), limit: 700 },
  { maxHeight: Infinity, types: new Set(["large_airport"]), limit: 350 },
];
const ICON_SIZE = { large_airport: 22, medium_airport: 18, small_airport: 14, heliport: 18 };
const HOVER_THROTTLE_MS = AIRPORT_LAYER_CONFIG.hoverThrottleMs;
const AIRPORT_MARKER_PREFIX = "airport-marker-";

const TYPE_LABELS = {
  large_airport: "Large Airport", medium_airport: "Medium Airport",
  small_airport: "Small Airfield", heliport: "Heliport",
};

function airportPriority(airport) {
  const typeScore = airport.type === "large_airport" ? 4
    : airport.type === "medium_airport" ? 3
      : airport.type === "small_airport" ? 2 : 1;
  return typeScore * 10 + (airport.scheduledService ? 2 : 0) + (airport.icao ? 1 : 0);
}

function sameAirportIds(previous, next) {
  return previous.length === next.length
    && previous.every((airport, index) => String(airport.id) === String(next[index].id));
}

function AirportLayer({
  viewer,
  visible = true,
  showLabels = true,
  selectedAirportId = null,
  onSelectAirport = () => {},
  sidebarWidth = 208,
  regionFilter = null,
  customAreasById = null,
  maxZoomLevel = null,
}) {
  const [renderAirports, setRenderAirports] = useState([]);
  const [labelItems, setLabelItems] = useState([]);
  const [hoveredId, setHoveredId] = useState(null);
  const billboardByIdRef = useRef(new Map()); // airport id -> billboard instance
  const airportsByIdRef = useRef(new Map());  // airport id -> airport record (for tooltip lookups)
  const selectedIdRef = useRef(selectedAirportId); selectedIdRef.current = selectedAirportId;

  useEffect(() => {
    if (!viewer || !visible) {
      setRenderAirports([]);
      return undefined;
    }
    let cancelled = false;
    let generation = 0;
    const recompute = async () => {
      const requestGeneration = ++generation;
      const rectangle = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
      if (!rectangle) return;
      const height = viewer.camera.positionCartographic?.height ?? Infinity;
      const budget = AIRPORT_RENDER_BUDGETS.find(entry => height <= entry.maxHeight) ?? AIRPORT_RENDER_BUDGETS.at(-1);
      const bounds = {
        west: Cesium.Math.toDegrees(rectangle.west),
        south: Cesium.Math.toDegrees(rectangle.south),
        east: Cesium.Math.toDegrees(rectangle.east),
        north: Cesium.Math.toDegrees(rectangle.north),
      };
      const visibleAirports = await loadAirportsForView(bounds, height, regionFilter, customAreasById, maxZoomLevel);
      if (cancelled || requestGeneration !== generation) return;
      const candidates = visibleAirports.filter(airport => budget.types.has(airport.type));
      candidates.sort((a, b) => airportPriority(b) - airportPriority(a));
      const next = candidates.slice(0, budget.limit);
      setRenderAirports(previous => sameAirportIds(previous, next) ? previous : next);
    };
    void recompute();
    const onMoveEnd = () => { void recompute(); };
    viewer.camera.moveEnd.addEventListener(onMoveEnd);
    return () => {
      cancelled = true;
      safeViewerCleanup(viewer, () => viewer.camera.moveEnd.removeEventListener(onMoveEnd));
    };
  }, [viewer, visible, regionFilter, customAreasById, maxZoomLevel]);

  useEffect(() => {
    airportsByIdRef.current = new Map(renderAirports.map(a => [String(a.id), a]));
  }, [renderAirports]);

  // Billboards — built once per data load; positions are permanent, so no
  // per-tick update loop. Selection-state image swaps happen separately,
  // targeted at just the one billboard that changed (see the effect below).
  useEffect(() => {
    if (!viewer || !visible || renderAirports.length === 0) return;
    const collection = new Cesium.BillboardCollection({ scene: viewer.scene });
    viewer.scene.primitives.add(collection);
    const byId = new Map();
    let cancelled = false;

    renderAirports.forEach(a => {
      const size = ICON_SIZE[a.type] ?? 16;
      const billboard = collection.add({
        position: latLngToCartesian(a.coordinates),
        // Without this, the billboard sits at literal ellipsoid height 0 (sea
        // level datum) while the real terrain surface under it (see
        // cesiumProviders.js — actual quantized-mesh data is loaded, not the
        // flat fallback) is often well above 0. From an angled camera that
        // makes the icon visibly land on a DIFFERENT screen pixel than the
        // real airport location — it appears shifted to a nearby spot rather
        // than sitting on the airport itself. CLAMP_TO_GROUND re-projects the
        // billboard onto the actual terrain surface at this lat/lng every frame
        // — but it re-samples against whatever terrain LOD happens to be
        // loaded THAT frame, so as finer tiles stream in during a zoom the
        // clamped height (and so the on-screen pixel) visibly shifts/drifts.
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        image: getAirportIconCanvas(a.type, String(a.id) === selectedIdRef.current),
        width: size, height: size,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        id: `${AIRPORT_MARKER_PREFIX}${a.id}`,
      });
      byId.set(String(a.id), { billboard, type: a.type });

      // Airports never move, so once a precise terrain height is known there's
      // no reason to keep re-clamping every frame — lock the billboard to an
      // absolute position at that height instead. This removes the zoom-time
      // drift entirely rather than just narrowing it (cached per-coordinate,
      // so repeat renders of the same airport resolve instantly).
      sampleTerrainHeight(viewer, a.coordinates).then(result => {
        if (cancelled || result.status !== TERRAIN_SAMPLE_STATUS.AVAILABLE) return;
        billboard.position = latLngToCartesian(a.coordinates, result.ellipsoidHeightMeters);
        billboard.heightReference = Cesium.HeightReference.NONE;
      });
    });
    billboardByIdRef.current = byId;

    return () => {
      cancelled = true;
      safeViewerCleanup(viewer, () => viewer.scene.primitives.remove(collection));
      billboardByIdRef.current = new Map();
    };
  }, [viewer, visible, renderAirports]);

  useEffect(() => {
    const map = billboardByIdRef.current;
    map.forEach(({ billboard, type }, id) => {
      const shouldBeSelected = id === selectedAirportId;
      const current = billboard.image;
      const next = getAirportIconCanvas(type, shouldBeSelected);
      if (current !== next) billboard.image = next;
    });
  }, [selectedAirportId]);

  // Hover — independent scene.pick() on throttled mouse-move, same
  // independence-from-the-other-handlers reasoning as PinpointCaptureLayer.
  useEffect(() => {
    if (!viewer || !visible) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastAt = 0;
    handler.setInputAction((e) => {
      const now = performance.now();
      if (now - lastAt < HOVER_THROTTLE_MS) return;
      lastAt = now;
      const picked = viewer.scene.pick(e.endPosition);
      const id = typeof picked?.id === "string" && picked.id.startsWith(AIRPORT_MARKER_PREFIX)
        ? picked.id.slice(AIRPORT_MARKER_PREFIX.length) : null;
      setHoveredId(id);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, visible]);

  // Label gating — recomputed on camera movement (not every render frame;
  // moveEnd is cheap and sufficient since airports are static reference
  // points). A hysteresis band around the threshold avoids labels
  // flickering on/off if the camera sits right at the boundary altitude.
  useEffect(() => {
    if (!viewer || !visible || !showLabels || renderAirports.length === 0) {
      setLabelItems([]);
      return;
    }
    let labelsOn = false;
    const recompute = () => {
      const height = viewer.camera.positionCartographic?.height ?? Infinity;
      const threshold = labelsOn ? LABEL_HEIGHT_THRESHOLD_M + LABEL_HEIGHT_HYSTERESIS_M : LABEL_HEIGHT_THRESHOLD_M;
      labelsOn = height <= threshold;
      if (!labelsOn) {
        setLabelItems([]);
        return;
      }
      const includeFullName = height <= LABEL_FULL_NAME_HEIGHT_THRESHOLD_M;
      setLabelItems(
        renderAirports.slice(0, MAX_LABELS).map(a => ({
          id: a.id, anchor: a.coordinates, label: airportLabel(a, includeFullName), className: "cesium-airport-label",
        })),
      );
    };
    recompute();
    viewer.camera.moveEnd.addEventListener(recompute);
    return () => safeViewerCleanup(viewer, () => viewer.camera.moveEnd.removeEventListener(recompute));
  }, [viewer, visible, showLabels, renderAirports]);

  if (!visible) return <CesiumLabelOverlay viewer={viewer} items={[]} />;

  const hoveredAirport = hoveredId && hoveredId !== selectedAirportId ? airportsByIdRef.current.get(hoveredId) : null;
  const selectedAirport = selectedAirportId ? airportsByIdRef.current.get(selectedAirportId) : null;

  return (
    <>
      <CesiumLabelOverlay viewer={viewer} items={labelItems} />
      {hoveredAirport && (
        <AirportTooltip viewer={viewer} airport={hoveredAirport} sticky={false} sidebarWidth={sidebarWidth} />
      )}
      {selectedAirport && (
        <AirportTooltip viewer={viewer} airport={selectedAirport} sticky onClose={() => onSelectAirport(null)} sidebarWidth={sidebarWidth} />
      )}
    </>
  );
}

// selectedAirportId/sidebarWidth are primitives, onSelectAirport is a
// useState setter (always stable) — see TargetLayer.jsx's identical note.
// AirportTooltip below is an internal-only helper, not memoized separately.
export default memo(AirportLayer);

// Screen-position-synced info card — same postRender-tracking technique as
// TargetGoToButton.jsx. `sticky=false` (hover) is purely informational and
// has no close control; `sticky=true` (selected) stays open until dismissed
// and gets a close button, matching every other "clicked something on the
// map" panel in this app.
function AirportTooltip({ viewer, airport, sticky, onClose, sidebarWidth }) {
  const elRef = useRef(null);

  useEffect(() => {
    if (!viewer) return;
    const update = () => {
      const el = elRef.current;
      if (!el) return;
      // Same fix as the billboard's heightReference above — project from the
      // real terrain height at this airport, not sea level, or the tooltip
      // drifts off the (now correctly clamped) icon on angled camera views.
      const anchorHeight = groundRenderHeightMeters(viewer, airport.coordinates) ?? 0;
      const win = worldToWindowPx(viewer, airport.coordinates, anchorHeight);
      if (!win || win.x < sidebarWidth) { el.style.display = "none"; return; }
      el.style.display = "flex";
      el.style.left = `${win.x}px`;
      el.style.top = `${win.y}px`;
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    return () => safeViewerCleanup(viewer, () => viewer.scene.postRender.removeEventListener(update));
  }, [viewer, airport, sidebarWidth]);

  return (
    <div ref={elRef} className={`airport-tooltip ${sticky ? "airport-tooltip--sticky" : "airport-tooltip--hover"}`}>
      <div className="airport-tooltip__header">
        <span className="airport-tooltip__title">{airport.name || airport.ident}</span>
        {sticky && (
          <button className="airport-tooltip__close" onClick={onClose} title="Close">
            <Icon name="close" size={9}/>
          </button>
        )}
      </div>
      <div className="airport-tooltip__row">
        <span>{TYPE_LABELS[airport.type] ?? airport.type}</span>
        {(airport.icao || airport.iata) && (
          <span className="airport-tooltip__codes">{[airport.icao, airport.iata].filter(Boolean).join(" / ")}</span>
        )}
      </div>
      <div className="airport-tooltip__row airport-tooltip__row--muted">
        {airport.municipality && <span>{airport.municipality}</span>}
        {airport.elevationFt != null && <span>ELEV {airport.elevationFt.toLocaleString()} ft</span>}
      </div>
    </div>
  );
}
