// components/ZoneDrawLayer.jsx
// Yasak bölge (çokgen) çizimi ve render'ı. "DRAW_ZONE" modundayken haritaya
// sırayla tıklanan noktaları biriktirir; kapanış üç yoldan biriyle olur:
// ilk noktaya yakın tıklama, çift tık, veya Close Zone butonu/Enter. Mevcut
// bölgeler mod ne olursa olsun her zaman kendi renk/tarama ayarlarıyla
// çokgen olarak render edilir. id'ler "zone-" önekiyle etiketlenir,
// useLeftClickTool bu öneki tıklama yönlendirmesinde tanır (ZoneDetailsPanel'i
// açmak için).

import { memo, useEffect, useMemo, useRef, useState } from "react";
import * as Cesium from "cesium";
import {
  groundPointPosition, pickGroundLatLng, pixelDistance, latLngToCartesian, removeCesiumEntities,
} from "../engine/cesiumInteraction.js";
import {
  drawingAreaAnchor, drawingAreaFaces, drawingAreaIsValid, drawingVisiblePath,
} from "../engine/drawingGeometry.js";
import { drawingPointStyle } from "../engine/drawingMarkerStyle.js";
import {
  CLOSED_EDGE_WIDTH, CLOSE_INDICATOR_COLOR, CLOSE_INDICATOR_WIDTH,
  DRAWING_Z_INDEX, GROUND_DRAWING_ARC_TYPE,
  dashedLineMaterial, solidLineMaterial,
} from "../engine/drawingLineStyle.js";
import { formatDatumAltitude } from "../engine/formatters.js";
import { boundaryGeodesicSubdivided, boundaryWithIntersectionPoints, centroid } from "../engine/geometry.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { createHeightLockGroup, lockPointToSampledHeight, sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { ZONE_KIND, ZONE_KIND_DEFAULTS, ZONE_KIND_LABELS, zoneKindOf } from "../config/zoneKinds.js";
import { INTERACTION_CONFIG } from "../config/index.js";
import { computeZoneGrid } from "../engine/zoneGrid.js";
import { computeCellSideMeters } from "../engine/zoneCapacity.js";
import { GROUND_START_ZONE_DEFAULTS } from "../config/fleetSafety.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

// A staging zone's "Show Grid" toggle (properties.showGrid) — see
// engine/zoneGrid.js's header comment for why this is the EXACT SAME
// tessellation "Square Grid" auto-placement uses, not just a similar-
// looking decoration. Kept visually subtle (thin, low-alpha, undyed by the
// zone's own color) so it reads as a measurement overlay, not another
// competing shape outline. No `id` is set on these entities on purpose —
// the zone's own fill polygon underneath is already clickable across its
// entire area, so the grid lines don't need their own pick target, and
// giving them an id starting with "zone-" (this file's own click-routing
// prefix) would risk classifyEntityId mis-slicing a fake zone id out of it.
const GRID_LINE_COLOR = Cesium.Color.WHITE;

// Previously a separate hardcoded literal identical to MeasureLayer.jsx's own
// copy — consolidated into config/index.js's INTERACTION_CONFIG comment.
const CLOSE_HIT_PX = INTERACTION_CONFIG.closeHitPx; // imleç ilk noktaya bu kadar piksel yaklaşınca "kapatmaya hazır" sayılır
// See the fill-preview effect and its mousemove-handler comment below — the
// zone's fill polygon is deliberately updated slower than the ~20Hz outline
// (same technique/reasoning as MeasureLayer.jsx's identical constant).
const FILL_PREVIEW_THROTTLE_MS = INTERACTION_CONFIG.fillPreviewThrottleMs;

function ZoneDrawLayer({
  viewer,
  zones,
  active,
  activeKind = ZONE_KIND.RESTRICTED,
  onFinish,
  onCancel,
  visible = true,
  showLabels = true,
  snapEnabled = false,
  snapCandidates = [],
  onInvalid = () => {},
  geometryMode,
  enforceBoundaryRules = true,
  datumMode,
  showElevation = true,
  lineThickness = "normal",
}) {
  const previewColor = useMemo(() => Cesium.Color.fromCssColorString(
    (ZONE_KIND_DEFAULTS[activeKind] ?? ZONE_KIND_DEFAULTS[ZONE_KIND.RESTRICTED]).color,
  ), [activeKind]);
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]); // senkron okuma — onFinish'i setState updater'ı İÇİNDE çağırmamak için
  const [hoverPoint, setHoverPoint] = useState(null); // fare imlecinin anlık, henüz tıklanmamış konumu
  // A coarser-throttled copy of hoverPoint, read ONLY by the fill-polygon
  // preview effect further down — see MeasureLayer.jsx's identical pattern
  // for why the fill needs its own cadence instead of tracking hoverPoint.
  const [fillHoverPoint, setFillHoverPoint] = useState(null);
  // The hovering (not-yet-placed) point's elevation, both datums — so the
  // operator can see terrain height change corner to corner while placing
  // them, not just once the shape is finished and reopened for editing.
  const [hoverElevation, setHoverElevation] = useState(null); // {msl, ellipsoid} | null
  const [nearClose, setNearClose] = useState(false); // imleç kapatma mesafesinde mi

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const onInvalidRef = useRef(onInvalid);
  onInvalidRef.current = onInvalid;
  // Tracks which zones were visible under the PREVIOUS Geometry Mode/Boundary
  // Rules setting, so switching to a stricter setting (e.g. Legacy + Rules
  // On, which requires a strictly simple boundary) can warn the operator
  // instead of silently dropping a self-intersecting No-Fly Zone off the map
  // with no explanation — see the mode-switch effect below.
  const previousValidZoneIdsRef = useRef(null);
  const previousModeKeyRef = useRef(`${geometryMode}:${enforceBoundaryRules}`);
  // Every zone id ever seen by this effect, valid or not — lets the effect
  // below tell "a zone that was fine under the OLD mode just got hidden by a
  // mode switch" (previousValidZoneIdsRef, already handled) apart from "a
  // zone that's invalid the very FIRST time we ever see it" (e.g. loaded from
  // a JSON file with a self-intersecting boundary, or any future path that
  // adds a zone without going through useZoneTool.js's own drawingAreaIsValid
  // save-gate) — the latter previously got NO warning at all: it would just
  // render zero entities forever, indistinguishable from a genuine "shape
  // vanished" bug, while still fully present in drawingStore/the sidebar.
  const previousAllZoneIdsRef = useRef(new Set());

  // Mod her açıldığında temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
    setHoverPoint(null);
    setFillHoverPoint(null);
    setHoverElevation(null);
    setNearClose(false);
  }, [active]);

  // Fare takibi — throttle'lı (~20Hz), her ham mousemove'da pick+setState
  // çalıştırmamak için.
  useEffect(() => {
    if (!viewer || !active) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastHoverAt = 0;
    let lastFillAt = 0;
    // Elevation comes from sampleTerrainHeight (async, real terrain-data
    // query — see useMapInteractions.js's identical CURSOR/ALT pattern),
    // NOT scene.globe.pick's synchronous ray-hit — that only succeeds when
    // the terrain tile under the cursor happens to already be loaded and
    // rendered THIS frame, which made the altitude readout blank far more
    // often than the always-reliable bottom-bar one it's meant to match.
    // requestSequence guards against an out-of-order response (cursor moved
    // on to a new point before an older sample resolved) overwriting a
    // newer, still-pending or already-resolved one.
    let requestSequence = 0;
    handler.setInputAction((e) => {
      const now = performance.now();
      if (now - lastHoverAt < 50) return;
      lastHoverAt = now;
      const picked = pickGroundLatLng(viewer, e.endPosition);
      const resolved = resolveSnapPointFromScreen(viewer, picked, e.endPosition, snapCandidates, snapEnabled);
      setHoverPoint(resolved);
      // The zone's fill polygon needs a full O(n²) self-intersection
      // decomposition (engine/geometry.js#filledPolygonFaces) re-run from
      // scratch every time it moves. Recomputing (and re-tessellating the
      // resulting Cesium polygon entities) at the outline's full ~20Hz hover
      // cadence made a many-cornered zone visibly stutter while the operator
      // was just moving the cursor, not placing a new corner. The fill is a
      // much lower-bandwidth visual signal than the boundary line itself, so
      // it updates on its own coarser cadence (see the dedicated fill-preview
      // effect below, which reads fillHoverPoint instead of hoverPoint) —
      // the outline/points above stay fully responsive.
      if (now - lastFillAt >= FILL_PREVIEW_THROTTLE_MS) {
        lastFillAt = now;
        setFillHoverPoint(resolved);
      }
      setNearClose(
        pointsRef.current.length >= 3 &&
        pixelDistance(viewer, pointsRef.current[0], e.endPosition) < CLOSE_HIT_PX
      );
      if (!resolved || !showElevation) { setHoverElevation(null); return; }
      const requestId = ++requestSequence;
      sampleTerrainHeight(viewer, resolved).then(sample => {
        if (requestId !== requestSequence) return;
        setHoverElevation(sample.status === TERRAIN_SAMPLE_STATUS.AVAILABLE
          ? { msl: sample.orthometricHeightMeters, ellipsoid: sample.ellipsoidHeightMeters }
          : null);
      });
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active, snapEnabled, snapCandidates, showElevation]);

  // Kapanış tek giriş noktası — ilk noktaya tıklama, çift tık, Enter ve Close
  // Zone butonunun hepsi buraya gelir. Self-crossing boundaries are accepted
  // whenever they enclose at least one bounded face.
  const finish = (candidatePoints = pointsRef.current) => {
    if (!drawingAreaIsValid(candidatePoints, geometryMode, enforceBoundaryRules)) {
      onInvalidRef.current("The boundary cannot close yet. Add points until it encloses an area.");
      return;
    }
    // A self-crossing boundary is accepted (see the comment above), but the
    // crossing itself has only ever existed inside filledPolygonFaces' own
    // graph up to this point — splicing it into the saved coordinates here
    // turns it into a real, draggable corner instead of a virtual point that
    // silently reappears in the same place every time faces are recomputed.
    const finished = boundaryWithIntersectionPoints(candidatePoints);
    pointsRef.current = [];
    setPoints([]);
    setHoverPoint(null);
    setNearClose(false);
    onFinishRef.current(finished);
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const picked = pickGroundLatLng(viewer, e.position);
      const ll = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      if (!ll) return;
      if (pointsRef.current.length >= 3 && pixelDistance(viewer, pointsRef.current[0], e.position) < CLOSE_HIT_PX) {
        finish();
        return;
      }
      const next = [...pointsRef.current, ll];
      pointsRef.current = next;
      setPoints(next);
    },
    onDoubleClick: (e) => {
      const picked = pickGroundLatLng(viewer, e.position);
      const finalPoint = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      const finalPoints = [...pointsRef.current];
      while (finalPoints.length && pixelDistance(viewer, finalPoints[finalPoints.length - 1], e.position) < 8) {
        finalPoints.pop();
      }
      if (finalPoint) finalPoints.push(finalPoint);
      finish(finalPoints);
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
      } else if (event.key === "Enter" && drawingAreaIsValid(pointsRef.current, geometryMode, enforceBoundaryRules)) {
        event.preventDefault();
        finish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, geometryMode, enforceBoundaryRules]);

  // Kalıcı bölgeler — mod ne olursa olsun her zaman render edilir. Dejenere
  // (< 3 geometrik olarak ayrı nokta) bir halka CLAMP_TO_GROUND polygon'da
  // Cesium'u "cartesian has a NaN component" ile çökertir; the fillable-boundary
  // guard prevents invalid geometry from reaching Cesium.
  useEffect(() => {
    if (!viewer || !visible) return;
    const cancelledRef = { current: false };
    const heightLocks = createHeightLockGroup(viewer);
    const validZones = zones.filter(z => drawingAreaIsValid(z.coordinates, geometryMode, enforceBoundaryRules));

    // Warn only when a Geometry Mode/Boundary Rules change is what caused a
    // previously-visible zone to drop out — not on ordinary zone add/edit/
    // delete, and not on first mount.
    const modeKey = `${geometryMode}:${enforceBoundaryRules}`;
    const validIds = new Set(validZones.map(z => z.id));
    if (previousValidZoneIdsRef.current && modeKey !== previousModeKeyRef.current) {
      const newlyHidden = zones.filter(z => previousValidZoneIdsRef.current.has(z.id) && !validIds.has(z.id));
      if (newlyHidden.length > 0) {
        const names = newlyHidden.map(z => z.properties?.name || z.id.replace("zone-", "ZONE-")).join(", ");
        onInvalidRef.current(
          `${newlyHidden.length} zone${newlyHidden.length > 1 ? "s" : ""} (${names}) ${newlyHidden.length > 1 ? "are" : "is"} no longer fillable under the new Geometry Mode/Boundary Rules setting. ${newlyHidden.length > 1 ? "They remain" : "It remains"} visible as a warning outline and precision dots; switch the setting back to restore the fill.`,
        );
      }
    }
    // A zone that's invalid the FIRST time we ever see its id — never
    // rendered even once, not a drop-out from a mode change — see
    // previousAllZoneIdsRef's comment above for why this needs its own check.
    const neverSeenInvalid = zones.filter(z => !validIds.has(z.id) && !previousAllZoneIdsRef.current.has(z.id));
    if (neverSeenInvalid.length > 0) {
      const names = neverSeenInvalid.map(z => z.properties?.name || z.id.replace("zone-", "ZONE-")).join(", ");
      onInvalidRef.current(
        `${neverSeenInvalid.length} zone${neverSeenInvalid.length > 1 ? "s" : ""} (${names}) ${neverSeenInvalid.length > 1 ? "have" : "has"} invalid geometry. ${neverSeenInvalid.length > 1 ? "They are" : "It is"} shown as a warning outline and precision dots without an operational fill.`,
      );
    }
    previousValidZoneIdsRef.current = validIds;
    previousModeKeyRef.current = modeKey;
    previousAllZoneIdsRef.current = new Set(zones.map(z => z.id));

    const entities = zones.flatMap(z => {
      const color = Cesium.Color.fromCssColorString(z.properties.color || "#ff3b55");
      const isValid = validIds.has(z.id);
      const visiblePath = drawingVisiblePath(z.coordinates);
      const fills = isValid ? drawingAreaFaces(z.coordinates, geometryMode, enforceBoundaryRules).map((face, faceIndex) => viewer.entities.add({
        id: `zone-${z.id}#face${faceIndex}`,
        polygon: {
          // Pre-subdivided ourselves rather than left to Cesium's own
          // granularity — see boundaryGeodesicSubdivided's header for why:
          // its polygon and polyline tessellation are different algorithms
          // that don't reliably agree at extreme close zoom even given the
          // same granularity value.
          hierarchy: new Cesium.PolygonHierarchy(boundaryGeodesicSubdivided(face).map(p => latLngToCartesian(p))),
          classificationType: Cesium.ClassificationType.BOTH,
          arcType: GROUND_DRAWING_ARC_TYPE,
          zIndex: DRAWING_Z_INDEX.zoneFill,
          material: z.properties.hatch
            ? new Cesium.StripeMaterialProperty({
                evenColor: color.withAlpha(0.32), oddColor: color.withAlpha(0.12), repeat: 12,
              })
            : color.withAlpha(0.24),
          // CLAMP_TO_GROUND polygon'larda outline sessizce yok sayılır — kesin
          // kenar çizgisi ayrı bir polyline entity'si olarak eklenir (aşağıda).
          outline: false,
        },
      })) : [];
      // Staging Zones get a dashed border on top of their distinct
      // default color — a shape/pattern difference, not color alone, so the
      // kind still reads correctly for an operator who can't distinguish
      // the two colors (see iconCache.js's GCS icon for the same principle).
      const isStartZone = zoneKindOf(z) === ZONE_KIND.GROUND_START;
      const borderEntities = [];
      if (visiblePath.length >= 2) {
        const boundaryPath = visiblePath.length >= 3
          ? [...boundaryGeodesicSubdivided(visiblePath), visiblePath[0]]
          : visiblePath;
        const positions = boundaryPath.map(p => latLngToCartesian(p));
        const underlayEntity = viewer.entities.add({
          id: `zone-${z.id}#border-underlay`,
          polyline: {
            positions,
            width: CLOSED_EDGE_WIDTH + 2,
            clampToGround: true,
            arcType: GROUND_DRAWING_ARC_TYPE,
            zIndex: DRAWING_Z_INDEX.zoneBorderUnderlay,
            material: Cesium.Color.BLACK.withAlpha(0.72),
          },
        });
        const borderEntity = viewer.entities.add({
          id: `zone-${z.id}#border`,
          polyline: {
            positions,
            width: CLOSED_EDGE_WIDTH,
            clampToGround: true,
            arcType: GROUND_DRAWING_ARC_TYPE,
            zIndex: DRAWING_Z_INDEX.zoneBorder,
            material: isStartZone || !isValid
              ? dashedLineMaterial(color, 0.98)
              : solidLineMaterial(color, 0.98),
          },
        });
        borderEntities.push(underlayEntity, borderEntity);
      }
      // Locked to the same real sampled terrain height as every other
      // persisted vertex/handle (see terrainSampling.js#lockPointToSampledHeight)
      // instead of the live current-render-LOD height groundPointPosition
      // gives it at creation — otherwise this warning dot slowly drifts away
      // from the (permanently clamped, terrain-following) border above it as
      // the operator zooms in.
      const fallbackVertices = isValid ? [] : visiblePath.map((coordinate, index) => {
        const entity = viewer.entities.add({
          id: `zone-${z.id}#warning-v${index}`,
          position: groundPointPosition(viewer, coordinate),
          point: drawingPointStyle({
            color,
            fillColor: Cesium.Color.BLACK.withAlpha(0.5),
            outlineColor: color,
            outlineWidth: 2,
            size: "endpoint",
          }),
        });
        lockPointToSampledHeight(viewer, entity, coordinate, cancelledRef);
        heightLocks.track(entity, coordinate);
        return entity;
      });
      // Staging Zone "Show Grid" overlay — see this file's GRID_LINE_COLOR
      // comment. Only meaningful (and only offered in the UI) for
      // GROUND_START zones — a parking layout has no analog for a No-Fly
      // Zone. cellSideM/boundaryMarginMeters mirror the SAME
      // footprint+separation formula engine/zoneCapacity.js's capacity
      // estimate and the "Square Grid" auto-placement patterns
      // (engine/startZonePlacement.js) already use, read from this zone's
      // own properties (with the same fallback defaults ZoneDetailsPanel.jsx
      // seeds its fields from) — so the grid drawn here is always the exact
      // one "Auto Arrange" would place aircraft onto, not an approximation.
      const gridEntities = (isValid && isStartZone && z.properties?.showGrid) ? (() => {
        const cellSideM = computeCellSideMeters(
          z.properties?.aircraftFootprintMeters,
          z.properties?.minAircraftSeparationMeters ?? GROUND_START_ZONE_DEFAULTS.minAircraftSeparationMeters,
        );
        const boundaryMarginMeters = Number(z.properties?.boundarySafetyMarginMeters) || GROUND_START_ZONE_DEFAULTS.boundarySafetyMarginMeters;
        const grid = computeZoneGrid(z.coordinates, cellSideM, boundaryMarginMeters, geometryMode, enforceBoundaryRules);
        if (!grid) return [];
        // One entity per merged row/column line run (see zoneGrid.js's
        // gridLines), not one per cell — a real airport-sized zone can be
        // thousands of cells, and one polyline per cell both risks the
        // MAX_GRID_CELLS guard and is real render/perf cost for no visual
        // difference (shared cell edges would otherwise draw twice).
        return grid.gridLines.map(line => viewer.entities.add({
          polyline: {
            positions: [line.start, line.end].map(p => latLngToCartesian(p)),
            width: 1,
            clampToGround: true,
            arcType: GROUND_DRAWING_ARC_TYPE,
            // Between zoneFill (10) and zoneBorderUnderlay (19) — above the
            // fill so it's visible over the hatch/color, below the border.
            zIndex: 15,
            material: GRID_LINE_COLOR.withAlpha(0.35),
          },
        }));
      })() : [];
      return [...fills, ...borderEntities, ...fallbackVertices, ...gridEntities];
    });
    return () => {
      cancelledRef.current = true;
      heightLocks.dispose();
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, zones, visible, geometryMode, enforceBoundaryRules, lineThickness]);

  // Devam eden çizim önizlemesi — rubber-band çizgi + canlı imleç noktası.
  // Kapatma mesafesindeyken çizgi hoverPoint'e değil doğrudan ilk noktaya
  // kapanır, kullanıcı TAM OLARAK nasıl kapanacağını tıklamadan önce görür.
  // Note: the fill polygon is NOT built here — see the dedicated fill-preview
  // effect below, split out so it can update on its own coarser cadence
  // instead of tearing down/rebuilding (and re-running the O(n²)
  // self-intersection decomposition behind it) on every hover tick.
  //
  // Already-PLACED corner markers are ALSO not built here — see the
  // separate effect right below this one. This effect reruns every hover
  // tick (~20Hz), so it must stay O(1) in point count: exactly the rubber-
  // band line(s) plus the one live hover marker, never per-placed-corner
  // work.
  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    const linePoints = hoverPoint && !nearClose ? [...points, hoverPoint] : points;

    if (linePoints.length > 1) {
      entities.push(viewer.entities.add({
        polyline: {
           positions: linePoints.map(p => latLngToCartesian(p)),
           width: CLOSED_EDGE_WIDTH,
           clampToGround: true,
           arcType: GROUND_DRAWING_ARC_TYPE,
           zIndex: DRAWING_Z_INDEX.liveLine,
           material: dashedLineMaterial(previewColor, 0.95),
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
      entities.push(viewer.entities.add({
        position: groundPointPosition(viewer, hoverPoint),
        point: drawingPointStyle({
          color: previewColor,
          fillColor: Cesium.Color.WHITE.withAlpha(0.88),
          outlineColor: previewColor,
          outlineWidth: 2,
          size: "hover",
          geometryMode,
        }),
      }));
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, active, points, hoverPoint, nearClose, geometryMode, previewColor, lineThickness]);

  // Already-placed corner markers — split out from the live preview above
  // so they're rebuilt only when a corner is actually added/removed/undone
  // (points changes) or nearClose flips point[0]'s "about to merge" styling
  // — NOT on every hover tick. Before this split, EVERY placed corner's
  // marker was torn down and recreated ~20 times a second purely so the ONE
  // marker that's actually live (the hover point, handled above) could
  // move — real, avoidable Cesium entity churn that scaled with corner
  // count on a large zone.
  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const cancelledRef = { current: false };
    // Same height-lock treatment as the saved-zones effect above (see its
    // "warning dot slowly drifts" comment) — a corner placed mid-draw is
    // just as static as a saved one until the NEXT corner is added, so
    // without this it stays at groundPointPosition's immediate current-
    // render-LOD height, which can measurably disagree with the clamped
    // border at extreme zoom on sloped terrain.
    const heightLocks = createHeightLockGroup(viewer);
    const entities = points.map((p, i) => {
      const entity = viewer.entities.add({
        position: groundPointPosition(viewer, p),
        point: drawingPointStyle({
          color: previewColor,
          fillColor: i === 0 && nearClose ? Cesium.Color.WHITE.withAlpha(0.92) : previewColor.withAlpha(0.86),
          outlineColor: i === 0 && nearClose ? CLOSE_INDICATOR_COLOR : Cesium.Color.WHITE.withAlpha(0.88),
          outlineWidth: i === 0 && nearClose ? 3 : 2,
          size: i === 0 ? (nearClose ? "close" : "endpoint") : "vertex",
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
  }, [viewer, active, points, nearClose, geometryMode, previewColor, lineThickness]);

  // The zone's translucent fill preview — split out from the outline/points
  // effect above so it re-renders on fillHoverPoint's own coarser cadence
  // instead of the outline's full ~20Hz hover tick. See the mousemove
  // handler's comment above and MeasureLayer.jsx's identical split for why:
  // drawingAreaFaces runs a full O(n²) self-intersection decomposition
  // every time the ring's shape changes, then each face is re-tessellated
  // into a fresh Cesium polygon entity — visibly stutters a many-cornered
  // zone if paid on every hover tick. Same static create/discard approach
  // as before (pooling would make Cesium re-tessellate every RENDERED
  // FRAME instead, which is worse — see the original note this replaced).
  //
  // Placing a NEW point (a click) still reruns this effect immediately —
  // points is a hard dependency, unlike hover's throttled fillHoverPoint,
  // because a placed corner must never wait behind a throttle. But that
  // means every click on an already-large zone paid the full recompute
  // synchronously, on the SAME turn of the event loop that's supposed to
  // paint the new point — the browser (and Cesium's own render loop, same
  // JS thread) couldn't paint anything until it finished, which is exactly
  // the "click-to-appear delay" this rAF defers past: the cheap outline/
  // point-marker effect above still runs synchronously and paints on this
  // frame, and the expensive fill catches up one frame later instead of
  // blocking that paint.
  useEffect(() => {
    if (!viewer || !active || (points.length === 0 && !fillHoverPoint)) return;
    let entities = [];
    const frame = requestAnimationFrame(() => {
      const fillPoints = fillHoverPoint && !nearClose ? [...points, fillHoverPoint] : points;
      entities = drawingAreaFaces(fillPoints, geometryMode, enforceBoundaryRules).map(face => viewer.entities.add({
        polygon: {
           hierarchy: new Cesium.PolygonHierarchy(face.map(p => latLngToCartesian(p))),
           classificationType: Cesium.ClassificationType.BOTH,
           arcType: GROUND_DRAWING_ARC_TYPE,
           zIndex: DRAWING_Z_INDEX.liveFill,
           material: previewColor.withAlpha(0.2),
          outline: false,
        },
      }));
    });
    return () => {
      cancelAnimationFrame(frame);
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, active, points, fillHoverPoint, nearClose, geometryMode, enforceBoundaryRules, previewColor]);

  useEffect(() => {
    if (!viewer || !active || !nearClose || !points[0]) return undefined;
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
  }, [viewer, active, nearClose, points, geometryMode]);

  const labelItems = visible && showLabels ? zones.flatMap(z => {
    const visiblePath = drawingVisiblePath(z.coordinates);
    if (visiblePath.length === 0) return [];
    const valid = drawingAreaIsValid(z.coordinates, geometryMode, enforceBoundaryRules);
    return [{
      id: z.id,
      anchor: valid
        ? drawingAreaAnchor(z.coordinates, geometryMode, enforceBoundaryRules)
        : centroid(visiblePath),
      label: (z.properties.name || z.id.replace("zone-", "ZONE-"))
        + (zoneKindOf(z) === ZONE_KIND.GROUND_START ? " (STAGING ZONE)" : ""),
      className: "cesium-zone-label",
    }];
  }) : [];

  const canClose = drawingAreaIsValid(points, geometryMode, enforceBoundaryRules);

  // Live altitude readout for the point about to be placed — same datum-mode
  // formatting as the bottom bar's CURSOR/ALT readout (see
  // engine/formatters.js#formatDatumAltitude), so a corner's height reads
  // consistently everywhere in the app.
  const liveLabelItems = [];
  if (active && hoverPoint && hoverElevation) {
    const altitudeText = formatDatumAltitude(hoverElevation.msl, hoverElevation.ellipsoid, datumMode);
    if (altitudeText) {
      liveLabelItems.push({
        id: "live-zone-altitude", anchor: hoverPoint,
        label: `ALT ${altitudeText}`,
        className: "cesium-measure-label cesium-measure-label--live",
      });
    }
  }

  return (
    <>
      <CesiumLabelOverlay viewer={viewer} items={[...labelItems, ...liveLabelItems]} />
      {active && (
        <div className="zone-draw-controls" onPointerDown={event => event.stopPropagation()}>
          <div className="zone-draw-controls__status">
            <span>{ZONE_KIND_LABELS[activeKind]?.toUpperCase() ?? "ZONE"}</span>
            <strong>{nearClose ? "MERGE READY" : `${points.length} ${points.length === 1 ? "POINT" : "POINTS"}`}</strong>
          </div>
          <button type="button" onClick={undoLastPoint} disabled={points.length === 0} title="Undo last point (Backspace)">
            Undo
          </button>
          <button type="button" className="zone-draw-controls__close" onClick={() => finish()} disabled={!canClose} title="Close zone (Enter)">
            Close Zone
          </button>
          <button type="button" className="zone-draw-controls__cancel" onClick={onCancel} title="Cancel drawing (Esc)">
            Cancel
          </button>
        </div>
      )}
    </>
  );
}

// Declarative/prop-driven only — see TargetLayer.jsx's identical note.
// onFinish/onCancel were already stable (useZoneTool.js already used
// useCallback) — zones/snapCandidates are stable references too.
export default memo(ZoneDrawLayer);
