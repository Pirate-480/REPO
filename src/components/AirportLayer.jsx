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

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, worldToWindowPx, groundRenderHeightMeters, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import { getAirportIconCanvas } from "../engine/iconCache.js";
import { loadAirports } from "../engine/airportData.js";
import { operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { useVerticalDatum } from "../hooks/useVerticalDatum.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";
import Icon from "./icons/Icon.jsx";

const LABEL_HEIGHT_THRESHOLD_M = 60000; // camera below this altitude → labels turn on
const LABEL_HEIGHT_HYSTERESIS_M = 8000; // buffer so hovering right at the boundary doesn't flicker on/off
const MAX_LABELS = 150; // hard cap regardless of zoom, see header comment
const AIRPORT_RENDER_BUDGETS = [
  { maxHeight: 250000, types: new Set(["large_airport", "medium_airport", "small_airport", "heliport"]), limit: 1800 },
  { maxHeight: 1000000, types: new Set(["large_airport", "medium_airport", "small_airport"]), limit: 1200 },
  { maxHeight: 5000000, types: new Set(["large_airport", "medium_airport"]), limit: 700 },
  { maxHeight: Infinity, types: new Set(["large_airport"]), limit: 350 },
];
const ICON_SIZE = { large_airport: 22, medium_airport: 18, small_airport: 14, heliport: 18 };
const HOVER_THROTTLE_MS = 60;
const AIRPORT_MARKER_PREFIX = "airport-marker-";

const TYPE_LABELS = {
  large_airport: "Large Airport", medium_airport: "Medium Airport",
  small_airport: "Small Airfield", heliport: "Heliport",
};

function airportLabel(a) {
  const code = a.iata || a.icao || a.ident;
  return a.name ? `${code} · ${a.name}` : code;
}

function airportPriority(airport) {
  const typeScore = airport.type === "large_airport" ? 4
    : airport.type === "medium_airport" ? 3
      : airport.type === "small_airport" ? 2 : 1;
  return typeScore * 10 + (airport.scheduledService ? 2 : 0) + (airport.icao ? 1 : 0);
}

export default function AirportLayer({
  viewer,
  visible = true,
  showLabels = true,
  selectedAirportId = null,
  onSelectAirport = () => {},
  sidebarWidth = 208,
}) {
  const verticalDatum = useVerticalDatum();
  const [airports, setAirports] = useState([]);
  const [renderAirports, setRenderAirports] = useState([]);
  const [labelItems, setLabelItems] = useState([]);
  const [hoveredId, setHoveredId] = useState(null);
  const billboardByIdRef = useRef(new Map()); // airport id -> billboard instance
  const airportsByIdRef = useRef(new Map());  // airport id -> airport record (for tooltip lookups)
  const selectedIdRef = useRef(selectedAirportId); selectedIdRef.current = selectedAirportId;

  useEffect(() => {
    let cancelled = false;
    loadAirports().then(list => { if (!cancelled) setAirports(list); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!viewer || !visible || airports.length === 0) {
      setRenderAirports([]);
      return undefined;
    }
    const recompute = () => {
      const rectangle = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
      if (!rectangle) return;
      const height = viewer.camera.positionCartographic?.height ?? Infinity;
      const budget = AIRPORT_RENDER_BUDGETS.find(entry => height <= entry.maxHeight) ?? AIRPORT_RENDER_BUDGETS.at(-1);
      const candidates = [];
      for (const airport of airports) {
        if (!budget.types.has(airport.type)) continue;
        const cartographic = Cesium.Cartographic.fromDegrees(airport.coordinates[1], airport.coordinates[0]);
        if (Cesium.Rectangle.contains(rectangle, cartographic)) candidates.push(airport);
      }
      candidates.sort((a, b) => airportPriority(b) - airportPriority(a));
      setRenderAirports(candidates.slice(0, budget.limit));
    };
    recompute();
    viewer.camera.moveEnd.addEventListener(recompute);
    return () => safeViewerCleanup(viewer, () => viewer.camera.moveEnd.removeEventListener(recompute));
  }, [viewer, visible, airports]);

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

    renderAirports.forEach(a => {
      const size = ICON_SIZE[a.type] ?? 16;
      const publishedMslMeters = Number.isFinite(a.elevationFt) ? a.elevationFt * 0.3048 : null;
      const ellipsoidHeight = publishedMslMeters == null
        ? null
        : operatorMslToEllipsoidMeters(publishedMslMeters, a.coordinates[0], a.coordinates[1]);
      const billboard = collection.add({
        position: latLngToCartesian(a.coordinates, ellipsoidHeight ?? 0),
        // Without this, the billboard sits at literal ellipsoid height 0 (sea
        // level datum) while the real terrain surface under it (see
        // cesiumProviders.js — actual quantized-mesh data is loaded, not the
        // flat fallback) is often well above 0. From an angled camera that
        // makes the icon visibly land on a DIFFERENT screen pixel than the
        // real airport location — it appears shifted to a nearby spot rather
        // than sitting on the airport itself. CLAMP_TO_GROUND re-projects the
        // billboard onto the actual terrain surface at this lat/lng every frame.
        heightReference: ellipsoidHeight == null
          ? Cesium.HeightReference.CLAMP_TO_GROUND
          : Cesium.HeightReference.NONE,
        image: getAirportIconCanvas(a.type, String(a.id) === selectedIdRef.current),
        width: size, height: size,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        id: `${AIRPORT_MARKER_PREFIX}${a.id}`,
      });
      byId.set(String(a.id), { billboard, type: a.type });
    });
    billboardByIdRef.current = byId;

    return () => {
      safeViewerCleanup(viewer, () => viewer.scene.primitives.remove(collection));
      billboardByIdRef.current = new Map();
    };
  }, [viewer, visible, renderAirports, verticalDatum.ready]);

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
      setLabelItems(
        renderAirports.slice(0, MAX_LABELS).map(a => ({
          id: a.id, anchor: a.coordinates, label: airportLabel(a), className: "cesium-airport-label",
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
      const publishedMslMeters = Number.isFinite(airport.elevationFt) ? airport.elevationFt * 0.3048 : null;
      const publishedEllipsoidHeight = publishedMslMeters == null
        ? null
        : operatorMslToEllipsoidMeters(publishedMslMeters, airport.coordinates[0], airport.coordinates[1]);
      const anchorHeight = publishedEllipsoidHeight ?? groundRenderHeightMeters(viewer, airport.coordinates) ?? 0;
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
