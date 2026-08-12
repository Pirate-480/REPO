// components/MeasureLayer.jsx
// "Cetvel" aracı — DRAW_MEASURE modundayken seçili alt türe (Doğrusal/Alan/
// Daire) göre haritaya tıklanan noktaları biriktirir; tamamlanınca
// onFinish(kind, coordinates, properties) çağırır. Coğrafi hesaplar
// (metre/m²) engine/geometry.js'teki saf fonksiyonlardan gelir — bu bileşen
// sadece etkileşimi ve render'ı yönetir (Separation of Concerns).

import { memo, useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import {
  boundaryGeodesicSubdivided,
  boundaryWithIntersectionPoints,
  circleAreaM2,
  circlePolygon,
  centroid,
  destinationPoint,
  haversineMeters,
  isValidLine,
  polylineLengthMeters,
} from "../engine/geometry.js";
import { formatDistanceMeters, formatAreaM2, formatDatumAltitude } from "../engine/formatters.js";
import {
  groundPointPosition, pickGroundLatLng, pixelDistance, latLngToCartesian, removeCesiumEntities,
} from "../engine/cesiumInteraction.js";
import {
  drawingAreaAnchor, drawingAreaFaces, drawingAreaIsValid, drawingAreaMeters, drawingVisiblePath,
} from "../engine/drawingGeometry.js";
import { drawingPointStyle } from "../engine/drawingMarkerStyle.js";
import {
  CLOSED_EDGE_WIDTH, CLOSE_INDICATOR_COLOR, CLOSE_INDICATOR_WIDTH, OPEN_EDGE_WIDTH,
  DRAWING_Z_INDEX, GROUND_DRAWING_ARC_TYPE,
  dashedLineMaterial, solidLineMaterial,
} from "../engine/drawingLineStyle.js";
import { createHeightLockGroup, lockPointToSampledHeight, sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";
import { INTERACTION_CONFIG, MEASURE_CONFIG } from "../config/index.js";
import { getIdentityColors } from "../engine/theme.js";

// Shared verbatim with ZoneDrawLayer.jsx's identical constant — see
// config/index.js's INTERACTION_CONFIG comment.
const CLOSE_HIT_PX = INTERACTION_CONFIG.closeHitPx;
// A CIRCLE whose two clicks resolve to the same point (both landing on the
// same snap candidate, or a fast click-click with no cursor movement between
// them) saves with radiusMeters === 0. addMeasurementEntities (below) already
// refuses to render a non-positive radius — CLASSIFICATION-mode Cesium
// entities from a zero-radius ring would be degenerate — but nothing
// previously stopped it from being SAVED that way, so it was still added to
// drawingStore and listed in the sidebar (which shows every measurement
// unconditionally) while never appearing on the map at all: exactly the
// "sidebar is right, the map is empty" report. Same treatment as AREA's
// existing drawingAreaIsValid gate below — reject before it ever reaches
// onFinish instead of silently saving something the render path will hide.
const MIN_CIRCLE_RADIUS_METERS = MEASURE_CONFIG.minCircleRadiusMeters;
// Same identity token as DrawingEditHandlesLayer.jsx's
// MEASUREMENT_HANDLE_COLOR — palette-aware (HUD CFG), see
// engine/theme.js's IDENTITY_PALETTES. Kept as a module-level MUTABLE
// binding (not threaded as a parameter) deliberately: it's read by ~18
// call sites across several module-level helper functions below
// (circleEntities/measurementVertexEntity/etc.) as well as multiple
// effects inside the component — explicit param-threading through all of
// them would be far more invasive than this file's existing "module-level
// helper functions read shared drawing constants" architecture already
// assumes. `syncMeasureColor` is called once at the top of the
// MeasureLayer component body on every render (cheap no-op unless the
// palette actually changed) so every helper always sees the current
// value; each effect that (directly or transitively) reads MEASURE_COLOR
// also lists `colorPalette` in its dependency array so already-rendered
// entities are rebuilt/restyled when the operator switches palettes.
let currentMeasurePaletteId = "muted";
let MEASURE_COLOR = Cesium.Color.fromCssColorString(getIdentityColors(currentMeasurePaletteId).handleMeasure);
function syncMeasureColor(paletteId) {
  if (paletteId === currentMeasurePaletteId) return;
  currentMeasurePaletteId = paletteId;
  MEASURE_COLOR = Cesium.Color.fromCssColorString(getIdentityColors(paletteId).handleMeasure);
}
// See the fill-preview effect and its mousemove-handler comment below — the
// AREA fill polygon is deliberately updated slower than the ~20Hz outline.
// Shared verbatim with ZoneDrawLayer.jsx's identical constant.
const FILL_PREVIEW_THROTTLE_MS = INTERACTION_CONFIG.fillPreviewThrottleMs;

// At least 3 geometrically distinct points — a CLAMP_TO_GROUND polygon with
// fewer than that (zero-area/degenerate) crashes Cesium's TerrainOffsetProperty
// with a "cartesian has a NaN component" error (see ZoneDrawLayer.jsx's
// hasValidRing, same fix, not shared since it's a few lines).
function hasValidRing(coords, geometryMode, enforceBoundaryRules) {
  return drawingAreaIsValid(coords, geometryMode, enforceBoundaryRules);
}

// SidePanel'deki ölçüm listesi de aynı etiketi kullanır — tek kaynak.
export function measurementLabel(m, geometryMode, enforceBoundaryRules) {
  if (m.properties.kind === "AREA") return formatAreaM2(drawingAreaMeters(m.coordinates, geometryMode, enforceBoundaryRules));
  if (m.properties.kind === "CIRCLE") {
    return `r=${formatDistanceMeters(m.properties.radiusMeters)} · ${formatAreaM2(circleAreaM2(m.properties.radiusMeters))}`;
  }
  return formatDistanceMeters(polylineLengthMeters(m.coordinates));
}

// Midway along the (due-north) radius line drawn by circleEntities below —
// close enough to the boundary to read as "this labels the radius", but
// clear of the outline itself. Exported — MapWindow.jsx's hover GoTo button
// (see GoToPointButton.jsx) anchors to the exact same point this measurement's
// own map label already uses, instead of computing a second, possibly
// different anchor.
export function anchorFor(m, geometryMode, enforceBoundaryRules) {
  const visiblePath = drawingVisiblePath(m.coordinates);
  if (visiblePath.length === 0) return null;
  if (m.properties.kind === "CIRCLE") {
    return m.properties.radiusMeters > 0
      ? destinationPoint(visiblePath[0], 0, m.properties.radiusMeters / 2)
      : visiblePath[0];
  }
  return m.properties.kind === "AREA" &&
    drawingAreaIsValid(m.coordinates, geometryMode, enforceBoundaryRules)
    ? drawingAreaAnchor(m.coordinates, geometryMode, enforceBoundaryRules)
    : centroid(visiblePath);
}

// A CIRCLE ruler measurement used to render as a native Cesium `ellipse`
// entity with heightReference: CLAMP_TO_GROUND — the only shape in the whole
// app rendered that way. Every other ground-clamped shape (zones, staging
// zones) is a polygon built from an explicit point ring with
// classificationType: BOTH, and those render as clean, complete circles at
// any size/zoom (see ZoneDrawLayer.jsx). The native ellipse path was the one
// producing visibly incomplete/cut-off circles, especially at the large
// radii this ruler is routinely used for — switching to the SAME
// circlePolygon()-based polygon approach already proven correct elsewhere
// removes that inconsistency instead of trying to patch the ellipse path.
// Also draws an explicit radius line (center -> edge) so the radius reads as
// a measured line, not just an implied circle boundary.
function circleEntities(viewer, center, edgePoint, radiusMeters, geometryMode, id) {
  const ring = circlePolygon(center, radiusMeters);
  // circlePolygon's fixed 28-side approximation is coarse for a large-radius
  // circle (visibly faceted, not round) — pre-subdividing the same way
  // zones/areas do (see boundaryGeodesicSubdivided) both smooths it at any
  // radius and keeps fill and border sharing the identical dense point set.
  // Persisted only (id set): this same function also drives the LIVE
  // radius-drag preview at ~20Hz (no id), where a fresh dense subdivision on
  // every hover tick would reintroduce exactly the per-tick recompute cost
  // this app's live-drawing paths have already been tuned to avoid.
  const denseRing = id ? boundaryGeodesicSubdivided(ring) : ring;
  const entities = [];
  const fillZIndex = id ? DRAWING_Z_INDEX.measurementFill : DRAWING_Z_INDEX.liveFill;
  const lineZIndex = id ? DRAWING_Z_INDEX.measurementLine : DRAWING_Z_INDEX.liveLine;
  const underlayZIndex = id
    ? DRAWING_Z_INDEX.measurementBorderUnderlay
    : DRAWING_Z_INDEX.liveLine - 1;
  entities.push(viewer.entities.add({
    id: id ? `${id}#fill` : undefined,
    polygon: {
      hierarchy: new Cesium.PolygonHierarchy(denseRing.map(p => latLngToCartesian(p))),
      classificationType: Cesium.ClassificationType.BOTH,
      arcType: GROUND_DRAWING_ARC_TYPE,
      zIndex: fillZIndex,
      material: MEASURE_COLOR.withAlpha(0.1),
      outline: false,
    },
  }));
  entities.push(viewer.entities.add({
    id: id ? `${id}#border-underlay` : undefined,
    polyline: {
      positions: [...denseRing, denseRing[0]].map(p => latLngToCartesian(p)),
      width: CLOSED_EDGE_WIDTH + 2,
      clampToGround: true,
      arcType: GROUND_DRAWING_ARC_TYPE,
      zIndex: underlayZIndex,
      material: Cesium.Color.BLACK.withAlpha(0.72),
    },
  }));
  entities.push(viewer.entities.add({
    id: id ? `${id}#border` : undefined,
    polyline: {
      positions: [...denseRing, denseRing[0]].map(p => latLngToCartesian(p)),
      width: CLOSED_EDGE_WIDTH,
      clampToGround: true,
      arcType: GROUND_DRAWING_ARC_TYPE,
      zIndex: lineZIndex,
      material: solidLineMaterial(MEASURE_COLOR, 0.85),
    },
  }));
  entities.push(viewer.entities.add({
    id: id ? `${id}#radius` : undefined,
    polyline: {
      positions: [center, edgePoint].map(p => latLngToCartesian(p)),
      width: 1.4,
      clampToGround: true,
      arcType: GROUND_DRAWING_ARC_TYPE,
      zIndex: lineZIndex,
      material: dashedLineMaterial(MEASURE_COLOR, 0.8, 6),
    },
  }));
  return entities;
}

function measurementVertexEntity(viewer, coordinate, index, count, emphasizeEndpoint = true, id, geometryMode) {
  const isEndpoint = emphasizeEndpoint && (index === 0 || index === count - 1);
  return viewer.entities.add({
    id,
    position: groundPointPosition(viewer, coordinate),
    point: drawingPointStyle({
      color: MEASURE_COLOR,
      fillColor: isEndpoint ? Cesium.Color.WHITE.withAlpha(0.9) : MEASURE_COLOR.withAlpha(0.82),
      outlineColor: MEASURE_COLOR,
      outlineWidth: isEndpoint ? 2 : 2,
      size: isEndpoint ? "endpoint" : "vertex",
      geometryMode,
    }),
  });
}

// Vertex markers classify back to the measurement (see
// cesiumInteraction.js#classifyEntityId's "#" note) but each needs its OWN
// unique Cesium entity id — `${id}#v${index}` both satisfies that and still
// strips back down to the shared measurement id for hit-testing.
function measurementVertexEntities(viewer, coordinates, emphasizeEndpoints = true, id, geometryMode) {
  return coordinates.map((coordinate, index) => (
    measurementVertexEntity(viewer, coordinate, index, coordinates.length, emphasizeEndpoints, id ? `${id}#v${index}` : undefined, geometryMode)
  ));
}

function MeasureLayer({
  viewer,
  measurements,
  active,
  mode,
  onFinish,
  onCancel,
  visible = true,
  showLabels = true,
  snapEnabled = false,
  snapCandidates = [],
  geometryMode,
  enforceBoundaryRules = true,
  onInvalid = () => {},
  datumMode,
  showElevation = true,
  colorPalette = "muted",
  // See RouteDrawLayer.jsx's identical prop comment — drawingLineStyle.js's
  // CLOSED_EDGE_WIDTH/OPEN_EDGE_WIDTH/CLOSE_INDICATOR_WIDTH and
  // drawingMarkerStyle.js's POINT_SIZES are live bindings kept in sync by
  // MapWindow.jsx; this prop's only job is sitting in effect dependency
  // arrays below so a HUD CFG thickness change rebuilds already-drawn
  // measurements at the new width.
  lineThickness = "normal",
}) {
  syncMeasureColor(colorPalette);
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]);
  const onInvalidRef = useRef(onInvalid);
  onInvalidRef.current = onInvalid;
  // Same mode-switch tracking as ZoneDrawLayer.jsx — only AREA measurements
  // can fail drawingAreaIsValid (LINEAR/CIRCLE never do), so this only ever
  // fires for those.
  const previousValidAreaIdsRef = useRef(null);
  const previousModeKeyRef = useRef(`${geometryMode}:${enforceBoundaryRules}`);
  // Fare imlecinin ANLIK konumu — henüz tıklanmamış "canlı" son nokta. Bu
  // olmadan metre/m² hesabı sadece tıklanmış noktalar arasında yapılıyordu;
  // kullanıcı çizerken (son tıktan imlece kadar) hiçbir mesafe/alan
  // gösterilmiyordu ("doğru çizerken metre hesabı yapılmıyor" şikayeti).
  const [hoverPoint, setHoverPoint] = useState(null);
  // A coarser-throttled copy of hoverPoint, read ONLY by the AREA fill-
  // polygon preview effect further down — see that effect's comment for why
  // the fill needs its own cadence instead of tracking hoverPoint directly.
  const [fillHoverPoint, setFillHoverPoint] = useState(null);
  // The hovering (not-yet-placed) point's elevation, both datums — see
  // ZoneDrawLayer.jsx's identical hoverElevation.
  const [hoverElevation, setHoverElevation] = useState(null);
  // Same "about to close" signal as ZoneDrawLayer.jsx's nearClose — AREA is
  // the only mode with a closed-ring finish, so this only applies there.
  const [nearClose, setNearClose] = useState(false);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  // Mod her açıldığında/değiştiğinde temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
    setHoverPoint(null);
    setFillHoverPoint(null);
    setHoverElevation(null);
    setNearClose(false);
  }, [active, mode]);

  // ── Canlı imleç takibi — sadece hesap/önizleme için, tıklanana kadar
  // pointsRef'e YAZILMAZ (finish() hâlâ yalnızca gerçek tıklamaları kullanır).
  // Hafifçe throttle'lı (~20Hz — usePointerActions.js'in hedef-hover tespitiyle
  // AYNI eşik): RUL-006'nın istediği "canlı" hissi korur ama her ham mousemove
  // olayında bir pick+setState (React re-render) çalıştırmaz — orta-tık ile
  // BİR ÇİZİM SIRASINDA panlarken (INT-003 tüm modlarda pan'a izin verir) bu
  // handler ile usePointerActions'ın kendi postRender-batched pan'i aynı ana
  // thread'i paylaşır; throttle'sız hâli haritanın "titreyerek" kaymasına
  // katkıda bulunuyordu (bkz. useMapInteractions.js'teki aynı düzeltme). ──
  useEffect(() => {
    if (!viewer || !active) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastHoverAt = 0;
    let lastFillAt = 0;
    // See ZoneDrawLayer.jsx's identical comment — async sampleTerrainHeight,
    // not scene.globe.pick, is what actually reliably resolves elevation.
    let requestSequence = 0;
    handler.setInputAction((e) => {
      const now = performance.now();
      if (now - lastHoverAt < 50) return;
      lastHoverAt = now;
      const picked = pickGroundLatLng(viewer, e.endPosition);
      const resolved = resolveSnapPointFromScreen(viewer, picked, e.endPosition, snapCandidates, snapEnabled);
      setHoverPoint(resolved);
      // AREA's fill polygon needs a full O(n²) self-intersection
      // decomposition (engine/geometry.js#filledPolygonFaces) re-run from
      // scratch every time it moves — the polygon's vertex ring changes
      // shape, not just a cached lookup. Recomputing (and re-tessellating
      // the resulting Cesium polygon entities) at the outline's full ~20Hz
      // hover cadence made a many-cornered area visibly stutter while the
      // operator was just moving the cursor, not placing a new point. The
      // fill is a much lower-bandwidth visual signal than the boundary line
      // itself, so it updates on its own coarser cadence (see the dedicated
      // fill-preview effect below, which reads fillHoverPoint instead of
      // hoverPoint) — the outline/points above stay fully responsive.
      if (mode === "AREA" && now - lastFillAt >= FILL_PREVIEW_THROTTLE_MS) {
        lastFillAt = now;
        setFillHoverPoint(resolved);
      }
      if (resolved && showElevation) {
        const requestId = ++requestSequence;
        sampleTerrainHeight(viewer, resolved).then(sample => {
          if (requestId !== requestSequence) return;
          setHoverElevation(sample.status === TERRAIN_SAMPLE_STATUS.AVAILABLE
            ? { msl: sample.orthometricHeightMeters, ellipsoid: sample.ellipsoidHeightMeters }
            : null);
        });
      } else {
        setHoverElevation(null);
      }
      setNearClose(
        mode === "AREA" && pointsRef.current.length >= 3 &&
        pixelDistance(viewer, pointsRef.current[0], e.endPosition) < CLOSE_HIT_PX
      );
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active, mode, snapEnabled, snapCandidates, showElevation]);

  const finish = (finalPoints) => {
    if (mode === "AREA" && !drawingAreaIsValid(finalPoints, geometryMode, enforceBoundaryRules)) {
      // Matches the CIRCLE/LINEAR guards just below — those both message the
      // user on rejection; this branch used to return silently, so a
      // self-intersecting/degenerate area's double-click/Enter appeared to
      // do nothing at all (nothing saved, no feedback, easy to mistake for
      // "the finish gesture didn't register" rather than "this shape was
      // rejected").
      onInvalidRef.current("Area not saved: this boundary is self-intersecting or encloses no area — adjust the points and try again.");
      return;
    }
    if (mode === "CIRCLE" && finalPoints.length === 2
        && haversineMeters(finalPoints[0], finalPoints[1]) < MIN_CIRCLE_RADIUS_METERS) {
      // Keep just the center (finalPoints[0]) rather than resetting to zero
      // points or leaving both — the center is still valid, only the edge
      // click needs retrying, and CIRCLE auto-finishes as soon as a second
      // point is added (see the onClick handler below), so leaving 2 points
      // here would wedge the tool (a 3rd click grows to 3 points, which
      // matches neither this branch's nor the real finish branch's
      // `length === 2` check, and the tool would silently stop responding).
      pointsRef.current = [finalPoints[0]];
      setPoints([finalPoints[0]]);
      onInvalidRef.current("Circle not saved: the two points are the same location — click a wider edge point.");
      return;
    }
    if (mode === "LINEAR" && finalPoints.length >= 2 && !isValidLine(finalPoints)) {
      // Same degenerate-geometry class as the CIRCLE guard above (see
      // engine/geometry.js#isValidLine) — a fast double-click that barely
      // moves the cursor collapses every placed point onto the same
      // location, which would otherwise save/render as a zero-length
      // clampToGround polyline.
      onInvalidRef.current("Line not saved: all points are the same location — click a second, distinct point.");
      return;
    }
    pointsRef.current = [];
    setPoints([]);
    setHoverPoint(null);
    if (mode === "CIRCLE" && finalPoints.length === 2) {
      const radius = haversineMeters(finalPoints[0], finalPoints[1]);
      onFinishRef.current("CIRCLE", [finalPoints[0]], { radiusMeters: radius });
    } else if (mode === "AREA" && finalPoints.length >= 3) {
      // Same treatment as ZoneDrawLayer.jsx's finish() — a self-crossing
      // AREA boundary is valid (drawingAreaIsValid's TERRAIN-mode branch
      // above already accepted it), so make the crossing a real, draggable
      // point instead of a virtual one that only ever existed inside
      // filledPolygonFaces' own graph.
      onFinishRef.current("AREA", boundaryWithIntersectionPoints(finalPoints), {});
    } else if (mode === "LINEAR" && finalPoints.length >= 2) {
      onFinishRef.current("LINEAR", finalPoints, {});
    }
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const picked = pickGroundLatLng(viewer, e.position);
      const ll = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      if (!ll) return;

      if (mode === "CIRCLE") {
        const next = [...pointsRef.current, ll];
        pointsRef.current = next; setPoints(next);
        if (next.length >= 2) finish(next); // merkez + kenar → otomatik tamamla
        return;
      }

      if (mode === "AREA" && pointsRef.current.length >= 3 &&
          pixelDistance(viewer, pointsRef.current[0], e.position) < CLOSE_HIT_PX) {
        finish(pointsRef.current); // ilk noktaya yakın tıklama → çokgeni kapat
        return;
      }

      const next = [...pointsRef.current, ll];
      pointsRef.current = next; setPoints(next);
    },
    onDoubleClick: (e) => {
      if (mode === "CIRCLE") return;
      const picked = pickGroundLatLng(viewer, e.position);
      const finalPoint = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      const finalPoints = [...pointsRef.current];
      while (finalPoints.length && pixelDistance(viewer, finalPoints[finalPoints.length - 1], e.position) < 8) {
        finalPoints.pop();
      }
      if (finalPoint) finalPoints.push(finalPoint);
      if (finalPoints.length >= 2) finish(finalPoints);
    },
    onCancel,
  });

  const undoLastPoint = () => {
    const next = pointsRef.current.slice(0, -1);
    pointsRef.current = next;
    setPoints(next);
    setNearClose(false);
  };

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        undoLastPoint();
      } else if (event.key === "Enter" && mode === "AREA" && drawingAreaIsValid(pointsRef.current, geometryMode, enforceBoundaryRules)) {
        event.preventDefault();
        finish(pointsRef.current);
      } else if (event.key === "Enter" && mode === "LINEAR" && pointsRef.current.length >= 2) {
        // AREA already had Enter-to-close; LINEAR had no keyboard finish at
        // all (only double-click) — same gap RouteDrawLayer.jsx had.
        event.preventDefault();
        finish(pointsRef.current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, mode, geometryMode, enforceBoundaryRules]);

  // Kalıcı ölçümler
  useEffect(() => {
    if (!viewer || !visible) return;

    // See ZoneDrawLayer.jsx's identical warning — only fires when a Geometry
    // Mode/Boundary Rules change is what hid a previously-visible AREA
    // measurement, not on ordinary add/edit/delete or first mount.
    const areaMeasurements = measurements.filter(m => m.properties?.kind === "AREA");
    const modeKey = `${geometryMode}:${enforceBoundaryRules}`;
    const validAreaIds = new Set(areaMeasurements.filter(m => hasValidRing(m.coordinates, geometryMode, enforceBoundaryRules)).map(m => m.id));
    if (previousValidAreaIdsRef.current && modeKey !== previousModeKeyRef.current) {
      const newlyHidden = areaMeasurements.filter(m => previousValidAreaIdsRef.current.has(m.id) && !validAreaIds.has(m.id));
      if (newlyHidden.length > 0) {
        const names = newlyHidden.map(m => m.id.replace("measurement-", "MEASURE-")).join(", ");
        onInvalidRef.current(
          `${newlyHidden.length} area measurement${newlyHidden.length > 1 ? "s" : ""} (${names}) ${newlyHidden.length > 1 ? "are" : "is"} no longer fillable under the new Geometry Mode/Boundary Rules setting. ${newlyHidden.length > 1 ? "They remain" : "It remains"} visible as a warning outline and precision dots; switch the setting back to restore the fill.`,
        );
      }
    }
    previousValidAreaIdsRef.current = validAreaIds;
    previousModeKeyRef.current = modeKey;

    const cancelledRef = { current: false };
    const heightLocks = createHeightLockGroup(viewer);
    const entities = measurements.flatMap(m => addMeasurementEntities(viewer, m, geometryMode, enforceBoundaryRules, cancelledRef, heightLocks));
    return () => {
      cancelledRef.current = true;
      heightLocks.dispose();
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, measurements, visible, geometryMode, enforceBoundaryRules, colorPalette, lineThickness]);

  // The rubber-band "line so far + live cursor" point list — shared by the
  // preview effect below AND the live area label further down. Both used to
  // build their OWN separate `[...points, hoverPoint]` array from scratch on
  // every hover tick; same content, two different array identities, so
  // drawingAreaFaces' WeakMap cache (keyed by array reference) never got to
  // pay off between them and the self-intersection decomposition ran twice.
  // One shared reference per render means the second caller reuses the
  // first's cached result.
  const linePoints = mode !== "CIRCLE" && hoverPoint && !nearClose ? [...points, hoverPoint] : points;
  // AREA-only, throttled counterpart of linePoints — see the fill-preview
  // effect below and the mousemove handler's comment above for why the fill
  // polygon tracks fillHoverPoint instead of the fast hoverPoint.
  const fillPoints = mode === "AREA" && fillHoverPoint && !nearClose ? [...points, fillHoverPoint] : points;

  // Devam eden çizim önizlemesi — çizgi son tıklanan noktadan İMLECE kadar
  // uzatılır (rubber-band), sadece placed noktalar arasında değil.
  // Note: the AREA fill polygon is NOT built here — see the dedicated
  // fill-preview effect below, split out so it can update on its own
  // coarser cadence instead of tearing down/rebuilding (and re-running the
  // O(n²) self-intersection decomposition behind it) on every hover tick.
  //
  // Already-PLACED point markers are ALSO not built here for LINEAR/AREA —
  // see the separate effect right below this one. This effect reruns every
  // hover tick (~20Hz), so for those two modes it stays O(1) in point
  // count: the rubber-band line(s) plus the one live hover marker, never
  // per-placed-point work. CIRCLE never has more than one placed point
  // during live drawing (a second click auto-finishes it — see finish()
  // above), so it's cheap regardless and stays combined here.
  useEffect(() => {
    if (!viewer || !active || (points.length === 0 && !hoverPoint)) return;
    const entities = [];
    if (mode !== "CIRCLE") {
      if (linePoints.length > 1) {
        entities.push(viewer.entities.add({
          polyline: {
            positions: linePoints.map(p => latLngToCartesian(p)),
            // AREA is a closed boundary (matches its finished solid border's
            // width once placed); LINEAR is an open path (matches Route's
            // width, live and finished alike — no width jump on finish).
             width: mode === "AREA" ? CLOSED_EDGE_WIDTH : OPEN_EDGE_WIDTH,
             clampToGround: true,
             arcType: GROUND_DRAWING_ARC_TYPE,
             zIndex: DRAWING_Z_INDEX.liveLine,
             material: dashedLineMaterial(MEASURE_COLOR, 0.92),
          },
        }));
      }
      if (nearClose && points.length >= 3) {
        entities.push(viewer.entities.add({
          polyline: {
            positions: [points[points.length - 1], points[0]].map(p => latLngToCartesian(p)),
             width: CLOSE_INDICATOR_WIDTH,
             clampToGround: true,
             arcType: GROUND_DRAWING_ARC_TYPE,
             zIndex: DRAWING_Z_INDEX.liveLine,
             material: CLOSE_INDICATOR_COLOR,
          },
        }));
      }
      if (hoverPoint && points.length > 0 && !nearClose) {
        entities.push(measurementVertexEntity(viewer, hoverPoint, points.length, points.length + 1, true, undefined, geometryMode));
      }
    } else {
      if (points.length === 1) {
        entities.push(viewer.entities.add({
          position: groundPointPosition(viewer, points[0]),
          point: drawingPointStyle({
            color: MEASURE_COLOR,
            fillColor: Cesium.Color.WHITE.withAlpha(0.9),
            outlineColor: MEASURE_COLOR,
            outlineWidth: 2,
            size: "active",
            geometryMode,
          }),
        }));
        if (hoverPoint) {
          const radius = haversineMeters(points[0], hoverPoint);
          // A zero-radius circle (mouse hasn't moved off the center point
          // yet) has nothing to draw — skip the preview until there's an
          // actual radius.
          if (radius > 0) {
            entities.push(...circleEntities(viewer, points[0], hoverPoint, radius, geometryMode));
            entities.push(measurementVertexEntity(viewer, hoverPoint, 1, 2, true, undefined, geometryMode));
          }
        }
      }
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, active, mode, points, hoverPoint, nearClose, linePoints, geometryMode, colorPalette, lineThickness]);

  // Already-placed LINEAR/AREA point markers — split out from the live
  // preview above so they're rebuilt only when a point is actually added/
  // removed/undone (points changes) or nearClose flips point[0]'s "about to
  // merge" styling — NOT on every hover tick. Before this split, EVERY
  // placed point's marker was torn down and recreated ~20 times a second
  // purely so the ONE marker that's actually live (the hover point, handled
  // above) could move — real, avoidable Cesium entity churn that scaled
  // with point count on a large area/long line.
  useEffect(() => {
    if (!viewer || !active || mode === "CIRCLE" || points.length === 0) return;
    const cancelledRef = { current: false };
    // Same height-lock treatment as the saved-measurement markers below
    // (see terrainSampling.js#lockPointToSampledHeight) — a point placed
    // mid-draw is just as static as a saved one until the NEXT point is
    // added, so without this it stays at groundPointPosition's immediate
    // current-render-LOD height, which can measurably disagree with the
    // clamped line at extreme zoom on sloped terrain.
    const heightLocks = createHeightLockGroup(viewer);
    const entities = points.map((p, i) => {
      const entity = viewer.entities.add({
        position: groundPointPosition(viewer, p),
        point: drawingPointStyle({
          color: MEASURE_COLOR,
          fillColor: i === 0 && nearClose
            ? Cesium.Color.WHITE.withAlpha(0.92)
            : i === points.length - 1
              ? Cesium.Color.WHITE.withAlpha(0.9)
              : MEASURE_COLOR.withAlpha(0.84),
          // Matches ZoneDrawLayer.jsx's identical "about to close" cue —
          // same close-indicator color on the first point's outline, not
          // just a plain fill-color change.
          outlineColor: i === 0 && nearClose ? CLOSE_INDICATOR_COLOR : MEASURE_COLOR,
          outlineWidth: i === 0 && nearClose ? 3 : 2,
          size: i === 0 ? (nearClose ? "close" : "endpoint") : i === points.length - 1 ? "active" : "vertex",
          geometryMode,
        }),
      });
      lockPointToSampledHeight(viewer, entity, p, cancelledRef);
      heightLocks.track(entity, p);
      return entity;
    });
    return () => {
      cancelledRef.current = true;
      heightLocks.dispose();
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, active, mode, points, nearClose, geometryMode, colorPalette, lineThickness]);

  // AREA's translucent fill preview — split out from the outline/points
  // effect above so it re-renders on fillHoverPoint's own coarser cadence
  // instead of the outline's full ~20Hz hover tick. drawingAreaFaces runs a
  // full O(n²) self-intersection decomposition (engine/geometry.js) every
  // time the ring's shape changes, then each face is re-tessellated into a
  // fresh Cesium polygon entity — cheap for a handful of corners, but
  // visibly stutters a many-cornered area if paid on every hover tick (see
  // the mousemove handler's comment above). Same static create/discard
  // approach as before (see the effect above's original comment) — pooling
  // would make Cesium treat the polygon as continuously dynamic and
  // re-tessellate every RENDERED FRAME instead, which is worse.
  //
  // Placing a NEW point (a click) still reruns this effect immediately —
  // points is a hard dependency, unlike hover's throttled fillHoverPoint,
  // because a placed vertex must never wait behind a throttle. But that
  // means every click on an already-large area paid the full recompute
  // synchronously, on the SAME turn of the event loop that's supposed to
  // paint the new point — deferred to the next frame via rAF so the cheap
  // outline/point-marker effect above (which still runs synchronously) can
  // paint the click's result immediately instead of waiting behind it.
  useEffect(() => {
    if (!viewer || !active || mode !== "AREA" || (points.length === 0 && !fillHoverPoint)) return;
    let entities = [];
    const frame = requestAnimationFrame(() => {
      entities = drawingAreaFaces(fillPoints, geometryMode, enforceBoundaryRules).map(face => viewer.entities.add({
        polygon: {
           hierarchy: new Cesium.PolygonHierarchy(face.map(p => latLngToCartesian(p))),
           classificationType: Cesium.ClassificationType.BOTH,
           arcType: GROUND_DRAWING_ARC_TYPE,
           zIndex: DRAWING_Z_INDEX.liveFill,
           material: MEASURE_COLOR.withAlpha(0.16),
          outline: false,
        },
      }));
    });
    return () => {
      cancelAnimationFrame(frame);
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, active, mode, points, fillHoverPoint, fillPoints, geometryMode, enforceBoundaryRules, colorPalette, lineThickness]);

  // The merge indicator is isolated from the ~20Hz hover preview so its
  // CallbackProperty animation remains continuous instead of being rebuilt.
  useEffect(() => {
    if (!viewer || !active || mode !== "AREA" || !nearClose || !points[0]) return undefined;
    const startedAt = performance.now();
    const indicator = viewer.entities.add({
      position: groundPointPosition(viewer, points[0]),
      point: {
        ...drawingPointStyle({
          color: CLOSE_INDICATOR_COLOR,
          fillColor: CLOSE_INDICATOR_COLOR.withAlpha(0.12),
          outlineColor: CLOSE_INDICATOR_COLOR,
          outlineWidth: 2,
          size: "pulse",
          geometryMode,
        }),
        pixelSize: new Cesium.CallbackProperty(() => 12 + Math.sin((performance.now() - startedAt) / 150) * 1.2, false),
      },
    });
    return () => removeCesiumEntities(viewer, [indicator]);
  }, [viewer, active, mode, nearClose, points, geometryMode]);
  const labelItems = visible && showLabels ? measurements.flatMap(m => {
    const anchor = anchorFor(m, geometryMode, enforceBoundaryRules);
    return anchor ? [{
      id: m.id,
      anchor,
      label: measurementLabel(m, geometryMode, enforceBoundaryRules),
      className: "cesium-measure-label",
    }] : [];
  }) : [];

  // Canlı (henüz kaydedilmemiş) ölçüm etiketi — imleç son noktaya bağlı
  // olarak mesafe/alan/yarıçapı ANLIK gösterir.
  // Appended to whichever live measurement label is active below — same
  // datum-mode formatting as the bottom bar's CURSOR/ALT readout (see
  // engine/formatters.js#formatDatumAltitude).
  const altitudeSuffix = hoverElevation
    ? (() => {
        const text = formatDatumAltitude(hoverElevation.msl, hoverElevation.ellipsoid, datumMode);
        return text ? ` · ALT ${text}` : "";
      })()
    : "";

  const liveLabelItems = [];
  if (active && hoverPoint) {
    if (mode === "CIRCLE" && points.length === 1) {
      const radius = haversineMeters(points[0], hoverPoint);
      liveLabelItems.push({
        id: "live-measure", anchor: hoverPoint,
        label: `r=${formatDistanceMeters(radius)}${altitudeSuffix}`,
        className: "cesium-measure-label cesium-measure-label--live",
      });
    } else if (mode === "AREA" && points.length >= 2) {
      // Reuses the SAME fillPoints array the fill-preview effect above built
      // for this render — same content, same reference, so
      // drawingAreaFaces' cache serves this from the effect's computation
      // instead of redoing the self-intersection decomposition a second
      // time. Deliberately tracks fillHoverPoint's throttled cadence, not
      // the live hoverPoint the anchor below still uses — the number reads
      // fine updating a bit less often; recomputing it at the full ~20Hz
      // hover rate paid the same O(n²) cost this whole split exists to avoid.
      liveLabelItems.push({
        id: "live-measure", anchor: hoverPoint,
        label: `${formatAreaM2(drawingAreaMeters(fillPoints, geometryMode, enforceBoundaryRules))}${altitudeSuffix}`,
        className: "cesium-measure-label cesium-measure-label--live",
      });
    } else if (mode === "LINEAR" && points.length >= 1) {
      liveLabelItems.push({
        id: "live-measure", anchor: hoverPoint,
        label: `${formatDistanceMeters(polylineLengthMeters(linePoints))}${altitudeSuffix}`,
        className: "cesium-measure-label cesium-measure-label--live",
      });
    }
  }

  const canCloseArea = mode === "AREA" && drawingAreaIsValid(points, geometryMode, enforceBoundaryRules);
  // Previously only AREA got this status/Undo/Finish/Cancel bar — LINEAR and
  // CIRCLE had no on-screen affordance at all (keyboard-only Escape to
  // cancel, and until the Enter-support added above, no keyboard finish
  // either). All three modes now get the same bar, tuned per mode: AREA
  // keeps its "Close Area" language (closing a ring), LINEAR gets "Finish
  // Line" (open-ended, no ring to close), and CIRCLE only needs Undo/Cancel
  // since placing the second point already auto-finishes it.
  const modeLabel = mode === "AREA" ? "AREA RULER" : mode === "CIRCLE" ? "CIRCLE RULER" : "LINEAR RULER";
  const statusText = nearClose ? "MERGE READY" : `${points.length} ${points.length === 1 ? "POINT" : "POINTS"}`;
  const canFinish = mode === "AREA" ? canCloseArea : mode === "LINEAR" ? points.length >= 2 : false;

  return (
    <>
      <CesiumLabelOverlay viewer={viewer} items={[...labelItems, ...liveLabelItems]} />
      {active && (
        <div className="zone-draw-controls" onPointerDown={event => event.stopPropagation()}>
          <div className="zone-draw-controls__status">
            <span>{modeLabel}</span>
            <strong>{statusText}</strong>
          </div>
          <button type="button" onClick={undoLastPoint} disabled={points.length === 0} title="Undo last point (Backspace)">
            Undo
          </button>
          {mode !== "CIRCLE" && (
            <button
              type="button"
              className="zone-draw-controls__close"
              onClick={() => finish(pointsRef.current)}
              disabled={!canFinish}
              title={mode === "AREA" ? "Close area (Enter)" : "Finish line (Enter, or double-click on the map)"}
            >
              {mode === "AREA" ? "Close Area" : "Finish Line"}
            </button>
          )}
          <button type="button" className="zone-draw-controls__cancel" onClick={onCancel} title="Cancel drawing (Esc)">
            Cancel
          </button>
        </div>
      )}
    </>
  );
}

// Declarative/prop-driven only — see TargetLayer.jsx's identical note.
// Depends on onFinish/onCancel being stable (useMeasureTool.js now wraps
// them in useCallback) and measurements/snapCandidates being stable
// references. addMeasurementEntities/measurementVertexEntity/circleEntities
// below are internal helpers, not memoized separately.
export default memo(MeasureLayer);

function addMeasurementEntities(viewer, m, geometryMode, enforceBoundaryRules, cancelledRef, heightLocks) {
  const kind = m.properties?.kind;
  const id = `measurement-${m.id}`;
  const visiblePath = drawingVisiblePath(m.coordinates);
  const markerCoordinates = kind === "CIRCLE" ? visiblePath.slice(0, 1) : visiblePath;
  const vertices = measurementVertexEntities(
    viewer, markerCoordinates, kind !== "AREA", id, geometryMode,
  );
  // A saved measurement's vertices never move on their own, so lock each one
  // to the real sampled terrain height once known instead of leaving it on
  // CLAMP_TO_GROUND forever — see terrainSampling.js#lockPointToSampledHeight.
  vertices.forEach((entity, index) => {
    lockPointToSampledHeight(viewer, entity, markerCoordinates[index], cancelledRef);
    heightLocks.track(entity, markerCoordinates[index]);
  });

  // Operational validity and visual presence are intentionally separate.
  // Invalid/incomplete records never become filled/usable geometry, but any
  // finite coordinates still get a safe warning path and HAFF precision dots
  // so a sidebar record cannot silently disappear from the map.
  if (kind === "AREA") {
    const isValid = hasValidRing(m.coordinates, geometryMode, enforceBoundaryRules);
    // Pre-subdivided ourselves rather than left to Cesium's own granularity
    // — see boundaryGeodesicSubdivided's header for why: its polygon and
    // polyline tessellation are different algorithms that don't reliably
    // agree at extreme close zoom even given the same granularity value.
    const polygons = isValid ? drawingAreaFaces(m.coordinates, geometryMode, enforceBoundaryRules).map((face, faceIndex) => viewer.entities.add({
      id: `${id}#face${faceIndex}`,
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(boundaryGeodesicSubdivided(face).map(p => latLngToCartesian(p))),
        classificationType: Cesium.ClassificationType.BOTH,
        arcType: GROUND_DRAWING_ARC_TYPE,
        zIndex: DRAWING_Z_INDEX.measurementFill,
        // Matches ZoneDrawLayer.jsx's identical Filled/Hatched material
        // choice — see MeasurementDetailsPanel.jsx's Appearance toggle.
        material: m.properties.hatch
          ? new Cesium.StripeMaterialProperty({
              evenColor: MEASURE_COLOR.withAlpha(0.28), oddColor: MEASURE_COLOR.withAlpha(0.1), repeat: 12,
            })
          : MEASURE_COLOR.withAlpha(0.16),
        outline: false,
      },
    })) : [];
    if (visiblePath.length < 2) return [...polygons, ...vertices];
    const boundaryPath = visiblePath.length >= 3
      ? [...boundaryGeodesicSubdivided(visiblePath), visiblePath[0]]
      : visiblePath;
    const positions = boundaryPath.map(p => latLngToCartesian(p));
    const underlay = viewer.entities.add({
      id: `${id}#border-underlay`,
      polyline: {
        positions,
        width: CLOSED_EDGE_WIDTH + 2,
        clampToGround: true,
        arcType: GROUND_DRAWING_ARC_TYPE,
        zIndex: DRAWING_Z_INDEX.measurementBorderUnderlay,
        material: Cesium.Color.BLACK.withAlpha(0.72),
      },
    });
    const border = viewer.entities.add({
      id: `${id}#border`,
      polyline: {
        positions,
        width: CLOSED_EDGE_WIDTH,
        clampToGround: true,
        arcType: GROUND_DRAWING_ARC_TYPE,
        zIndex: DRAWING_Z_INDEX.measurementLine,
        material: isValid
          ? solidLineMaterial(MEASURE_COLOR, 0.98)
          : dashedLineMaterial(MEASURE_COLOR, 0.98),
      },
    });
    return [...polygons, underlay, border, ...vertices];
  }
  if (kind === "CIRCLE") {
    const center = visiblePath[0];
    if (!center) return [];
    const centerVertex = vertices[0];
    if (!(m.properties.radiusMeters > 0)) return centerVertex ? [centerVertex] : [];
    const edgePoint = destinationPoint(center, 0, m.properties.radiusMeters);
    return [
      ...circleEntities(viewer, center, edgePoint, m.properties.radiusMeters, geometryMode, id),
      centerVertex,
    ];
  }
  if (visiblePath.length < 2) return vertices;
  const isValid = isValidLine(m.coordinates);
  // Finished linear measurements keep the same amber tactical language as the
  // live preview, with permanent vertex anchors for start/end/intermediate points.
  const positions = visiblePath.map(p => latLngToCartesian(p));
  const underlay = viewer.entities.add({
    id: `${id}#underlay`,
    polyline: {
      positions,
      width: OPEN_EDGE_WIDTH + 2,
      clampToGround: true,
      arcType: GROUND_DRAWING_ARC_TYPE,
      zIndex: DRAWING_Z_INDEX.measurementBorderUnderlay,
      material: Cesium.Color.BLACK.withAlpha(0.72),
    },
  });
  const line = viewer.entities.add({
    id,
    polyline: {
      positions,
      width: OPEN_EDGE_WIDTH,
      clampToGround: true,
      arcType: GROUND_DRAWING_ARC_TYPE,
      zIndex: DRAWING_Z_INDEX.measurementLine,
      material: dashedLineMaterial(MEASURE_COLOR, isValid ? 0.98 : 0.82),
    },
  });
  // Invisible wide companion line, classifying back to the same measurement
  // (see cesiumInteraction.js#classifyEntityId's "#" note) — see
  // RouteDrawLayer.jsx's identical fix for the same "thin line is hard to
  // click" problem.
  const hitLine = viewer.entities.add({
    id: `${id}#hit`,
    polyline: {
      positions,
      width: 22,
      clampToGround: true,
      arcType: GROUND_DRAWING_ARC_TYPE,
      zIndex: DRAWING_Z_INDEX.hitTarget,
      material: Cesium.Color.WHITE.withAlpha(0.01),
    },
  });
  return [underlay, line, hitLine, ...vertices];
}
