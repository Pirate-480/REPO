// components/RouteDrawLayer.jsx
// Özel rota çizimi — "DRAW_ROUTE" modundayken haritaya sırayla tıklanan
// noktalar birer waypoint olarak biriktirilir (ZoneDrawLayer/MeasureLayer ile
// aynı tıkla-ekle deseni). Çift tıklayınca (en az 2 nokta varken) onFinish
// (waypoints) çağrılır — HA'lar bu noktaları sırayla takip eder.
//
// Kalıcı (kaydedilmiş) rotalar da bu bileşen tarafından render edilir — id'ler
// "route-" önekiyle etiketlenir, MapLasso bu öneki tıklama yönlendirmesinde
// tanır (RouteDetailsPanel'i açmak için).
//
// Taxi/Takeoff/Climb (bkz. useRouteTool.js'in commandType parametresi) AYNI
// bu bileşeni, AYNI drawingStore "route" tipini kullanir — sadece properties.
// commandType farkli bir renkle render edilir (colorForRoute) VE aktif
// cizimin kendi rengi (color prop) farkli olur. Boylece cizilen yol backend
// mission WS'inden TAMAMEN bagimsiz kalicilanir (bkz. store/drawingStore.js)
// — "cizim kayboluyor" bug sinifinin KOKU (mission WS kapaninca render
// verisi de siliniyordu) burada yapisal olarak yok: bu bilesen HICBIR mission
// telemetrisine bakmaz.
import { memo, useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import {
  groundPointPosition, pickGroundLatLng, pixelDistance, latLngToCartesian, removeCesiumEntities,
} from "../engine/cesiumInteraction.js";
import { drawingPointStyle } from "../engine/drawingMarkerStyle.js";
import {
  DRAWING_Z_INDEX, GROUND_DRAWING_ARC_TYPE,
  OPEN_EDGE_WIDTH, dashedLineMaterial,
} from "../engine/drawingLineStyle.js";
import { isValidLine } from "../engine/geometry.js";
import { formatDatumAltitude } from "../engine/formatters.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { createHeightLockGroup, lockPointToSampledHeight, sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import { routeColorFor, colorForRoute, labelForRoute } from "../engine/routeDrawStyle.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

function RouteDrawLayer({
  viewer,
  routes = [],
  active,
  onFinish,
  onCancel,
  visible = true,
  showLabels = true,
  snapEnabled = false,
  snapCandidates = [],
  datumMode,
  showElevation = true,
  // HUD CFG's active route/handle identity palette (engine/theme.js's
  // IDENTITY_PALETTES) — threaded through to colorForRoute/labelForRoute
  // below so SAVED routes (which can have several command types on the map
  // at once) each resolve the right palette-specific color.
  colorPalette = "muted",
  // Taxi/Takeoff/Climb pass their own PHASE_STYLE-equivalent color/label for
  // the LIVE in-progress draw (only one tool is ever active at a time, so a
  // single prop is enough here — SAVED routes each resolve their own color
  // from properties.commandType via colorForRoute/labelForRoute above,
  // since several command types' routes can be on the map simultaneously).
  color = routeColorFor(colorPalette),
  label = "ROUTE",
  // HUD CFG's "Line Thickness" — not read directly here (see
  // drawingLineStyle.js's OPEN_EDGE_WIDTH, a live binding kept in sync by
  // MapWindow.jsx's syncLineThickness call); listed as a prop purely so it
  // can sit in this file's effect dependency arrays, forcing already-drawn
  // route lines/vertices to rebuild at the new width when it changes.
  lineThickness = "normal",
}) {
  const [points, setPoints] = useState([]);
  const [hoverPoint, setHoverPoint] = useState(null);
  // See ZoneDrawLayer.jsx's identical hoverElevation — the waypoint about to
  // be placed's altitude, both datums, so terrain height changes waypoint to
  // waypoint are visible while routing, not just after the fact.
  const [hoverElevation, setHoverElevation] = useState(null);
  const pointsRef = useRef([]);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
    setHoverPoint(null);
    setHoverElevation(null);
  }, [active]);

  useEffect(() => {
    if (!viewer || !active) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastHoverAt = 0;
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

  const finish = (candidatePoints = pointsRef.current) => {
    const finished = candidatePoints;
    pointsRef.current = [];
    setPoints([]);
    setHoverPoint(null);
    // isValidLine, not just a length check — a fast double-click that barely
    // moves the cursor produces two (near-)identical points, which would
    // otherwise save/render as a zero-length clampToGround polyline (see
    // engine/geometry.js#isValidLine's header comment for the crash this
    // silently caused).
    if (isValidLine(finished)) onFinishRef.current(finished);
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const picked = pickGroundLatLng(viewer, e.position);
      const ll = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      if (!ll) return;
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
      if (finalPoints.length >= 2) finish(finalPoints);
    },
    onCancel,
  });

  const undoLastPoint = () => {
    const next = pointsRef.current.slice(0, -1);
    pointsRef.current = next;
    setPoints(next);
  };

  // ZoneDrawLayer/MeasureLayer both get Backspace-to-undo and Enter-to-finish
  // while drawing; this layer previously had neither — the only way to fix a
  // bad waypoint was Escape (full cancel) and starting over.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        undoLastPoint();
      } else if (event.key === "Enter" && pointsRef.current.length >= 2) {
        event.preventDefault();
        finish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  // Numbered vertex marker — shared shape for both the live drawing preview
  // and saved routes (see below), matching the design system's "numbered
  // point = path vertex" convention (precision mission-planning needs to see
  // vertex ORDER, not just position — bkz. design.md "Route/Path Drafting:
  // Show numbered points").
  //
  // `count` (total waypoints) lets the LAST point get the same distinct
  // "endpoint" treatment the FIRST point (index 0) already had — previously
  // only the start was visually distinguished from a plain intermediate
  // vertex; the true route end rendered identically to any middle waypoint.
  const numberedPoint = (position, index, { alpha = 1, activeVertex = false, id, count = 0, pointColor = color } = {}) => {
    const isEnd = !activeVertex && count > 1 && index === count - 1;
    const isEndpoint = index === 0 || isEnd;
    const markerSize = activeVertex ? 13 : (isEndpoint ? 12 : 10);
    return {
      id,
      position,
      point: drawingPointStyle({
        color: pointColor.withAlpha(alpha),
        fillColor: activeVertex ? Cesium.Color.WHITE.withAlpha(0.92) : pointColor.withAlpha(0.28 * alpha),
        outlineColor: pointColor.withAlpha(alpha),
        outlineWidth: activeVertex ? 3 : 2,
        size: activeVertex ? "active" : isEndpoint ? "endpoint" : "vertex",
      }),
      label: {
        text: String(index + 1),
        font: `800 ${markerSize >= 13 ? 11 : 10}px monospace`,
        fillColor: activeVertex ? pointColor : Cesium.Color.WHITE.withAlpha(alpha),
        outlineColor: Cesium.Color.BLACK.withAlpha(0.75),
        outlineWidth: 2,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        verticalOrigin: Cesium.VerticalOrigin.CENTER,
        pixelOffset: new Cesium.Cartesian2(0, 0),
        heightReference: Cesium.HeightReference.NONE,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    };
  };

  const previewPoint = (position) => ({
    position,
    point: drawingPointStyle({
      color,
      fillColor: Cesium.Color.WHITE.withAlpha(0.88),
      outlineColor: color,
      outlineWidth: 2,
      size: "hover",
    }),
  });

  // Live preview — rubber-band line(s) + the hover marker. Runs every hover
  // tick (~20Hz), so kept O(1) in waypoint count — see the placed-waypoint-
  // markers effect below for why the numbered markers are handled
  // separately instead of being rebuilt here too.
  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    const linePoints = hoverPoint && points.length > 0 ? [...points, hoverPoint] : points;
    if (linePoints.length > 1) {
      const positions = linePoints.map(p => latLngToCartesian(p));
      entities.push(viewer.entities.add({
        polyline: {
          positions,
           // Underlay stays half the main line's width — see the persisted-
           // routes effect below for the same 0.5 ratio, kept as a live
           // expression (not a separate constant) so both scale together.
           width: OPEN_EDGE_WIDTH * 0.5,
           clampToGround: true,
           arcType: GROUND_DRAWING_ARC_TYPE,
           zIndex: DRAWING_Z_INDEX.liveLine - 1,
           material: color.withAlpha(0.46),
        },
      }));
      entities.push(viewer.entities.add({
        polyline: {
          positions,
           width: OPEN_EDGE_WIDTH,
           clampToGround: true,
           arcType: GROUND_DRAWING_ARC_TYPE,
           zIndex: DRAWING_Z_INDEX.liveLine,
           material: dashedLineMaterial(color, 0.82),
        },
      }));
    }
    if (hoverPoint && points.length > 0) {
      entities.push(viewer.entities.add(previewPoint(groundPointPosition(viewer, hoverPoint))));
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, active, points, hoverPoint, color, lineThickness]);

  // Placed-waypoint markers — split out from the live preview above so
  // they're rebuilt only when a waypoint is actually added/removed/undone,
  // not on every hover tick (see ZoneDrawLayer.jsx's identical split for
  // the full reasoning). Each marker here carries a text label (its order
  // number) on top of the point itself, which made tearing all of them down
  // and rebuilding them ~20 times a second purely to move the one live
  // hover marker even more wasteful than a plain point would be.
  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const cancelledRef = { current: false };
    // Same height-lock treatment as the saved-routes effect below (see its
    // comment) — a placed-during-draw vertex is just as static as a saved
    // one until the NEXT point is added, so without this it renders at
    // groundPointPosition's immediate current-render-LOD height, which can
    // measurably disagree with the clamped line at extreme zoom on sloped
    // terrain ("point renders below the cursor mid-draw, correct once the
    // drawing finishes" — finishing is exactly when the saved-routes effect,
    // which already had this lock, took over).
    const heightLocks = createHeightLockGroup(viewer);
    const entities = points.map((p, i) => {
      const entity = viewer.entities.add(
        numberedPoint(groundPointPosition(viewer, p), i, {
          activeVertex: i === points.length - 1,
          count: points.length,
        })
      );
      lockPointToSampledHeight(viewer, entity, p, cancelledRef);
      heightLocks.track(entity, p);
      return entity;
    });
    return () => {
      cancelledRef.current = true;
      heightLocks.dispose();
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, active, points, color, lineThickness]);

  // Kalıcı (kaydedilmiş) rotalar — mod ne olursa olsun her zaman render edilir.
  // clampToGround: true — bkz. ZoneDrawLayer.jsx'in CLAMP_TO_GROUND yorumu,
  // aynı height:0/derinlik-testi görünmezliği rotalarda da geçerliydi.
  // Her köşe kendi numaralı noktasıyla da render edilir (çizim önizlemesiyle
  // AYNI numaralandırma) — kaydedilmiş bir rotanın waypoint sırası, sadece
  // isim etiketine bakarak değil haritanın kendisinden de doğrulanabilsin.
  useEffect(() => {
    if (!viewer || !visible) return;
    const cancelledRef = { current: false };
    const heightLocks = createHeightLockGroup(viewer);
    const entities = [];
    routes.forEach(r => {
      // Second line of defense (belt-and-suspenders with the finish()
      // guard above — same pattern as ZoneDrawLayer.jsx's hasValidRing):
      // a route already in the store with a degenerate (near-zero-length)
      // leg must never reach viewer.entities.add() as a clampToGround
      // polyline, whichever path put it there.
      if (!isValidLine(r.coordinates)) return;
      const routeId = `route-${r.id}`;
      const routeColor = colorForRoute(r, colorPalette);
      const positions = r.coordinates.map(p => latLngToCartesian(p));
      const underlayEntity = viewer.entities.add({
        id: `${routeId}#underlay`,
        polyline: {
          positions,
           width: OPEN_EDGE_WIDTH * 0.5,
           clampToGround: true,
           arcType: GROUND_DRAWING_ARC_TYPE,
           zIndex: DRAWING_Z_INDEX.routeUnderlay,
           material: routeColor.withAlpha(0.42),
        },
      });
      const lineEntity = viewer.entities.add({
        id: routeId,
        polyline: {
          positions,
           width: OPEN_EDGE_WIDTH,
           clampToGround: true,
           arcType: GROUND_DRAWING_ARC_TYPE,
           zIndex: DRAWING_Z_INDEX.routeLine,
           material: dashedLineMaterial(routeColor, 0.78),
        },
      });
      // Invisible, much wider companion line classifying back to the same
      // route (see cesiumInteraction.js#classifyEntityId's "#" note — Cesium
      // requires unique ids, so this can't be literally `routeId`) — the
      // visible 2.5px dashed line is true to the design language but nearly
      // impossible to click precisely; this pads the actual hit target
      // without changing how the route looks. Cesium's pick pass rasterizes
      // geometry regardless of alpha, so a fully transparent line is still
      // clickable at its own width ("clicking a route is kinda difficult").
      const hitEntity = viewer.entities.add({
        id: `${routeId}#hit`,
        polyline: {
          positions,
           width: 22,
           clampToGround: true,
           arcType: GROUND_DRAWING_ARC_TYPE,
           zIndex: DRAWING_Z_INDEX.hitTarget,
           material: Cesium.Color.WHITE.withAlpha(0.01),
        },
      });
      entities.push(underlayEntity, lineEntity, hitEntity);
      // Numbered vertex markers also classify back to the route — they're a
      // much bigger, easier target than the line itself, so clicking one
      // should select the route just as reliably as clicking the line does.
      // A saved waypoint never moves on its own, so lock it to the real
      // sampled terrain height once known instead of leaving it on
      // CLAMP_TO_GROUND forever — see terrainSampling.js#lockPointToSampledHeight
      // for why continuous re-clamping visibly drifts from the (permanently
      // clamped, terrain-following) line during a zoom.
      r.coordinates.forEach((p, i) => {
        const vertexEntity = viewer.entities.add(
          numberedPoint(groundPointPosition(viewer, p), i, {
            alpha: 0.9,
            id: `${routeId}#v${i}`,
            count: r.coordinates.length,
            pointColor: routeColor,
          })
        );
        entities.push(vertexEntity);
        lockPointToSampledHeight(viewer, vertexEntity, p, cancelledRef);
        heightLocks.track(vertexEntity, p);
      });
    });
    return () => {
      cancelledRef.current = true;
      heightLocks.dispose();
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, routes, visible, colorPalette, lineThickness]);

  const labelItems = visible && showLabels ? routes.map(r => ({
    id: r.id,
    anchor: r.coordinates[0],
    label: r.properties.name ? `${labelForRoute(r, colorPalette)}: ${r.properties.name}` : labelForRoute(r, colorPalette),
    className: "cesium-route-label",
  })) : [];

  const liveLabelItems = [];
  if (active && hoverPoint && hoverElevation) {
    const altitudeText = formatDatumAltitude(hoverElevation.msl, hoverElevation.ellipsoid, datumMode);
    if (altitudeText) {
      liveLabelItems.push({
        id: "live-route-altitude", anchor: hoverPoint,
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
            <span>{label}</span>
            <strong>{points.length} {points.length === 1 ? "POINT" : "POINTS"}</strong>
          </div>
          <button type="button" onClick={undoLastPoint} disabled={points.length === 0} title="Undo last point (Backspace)">
            Undo
          </button>
          <button type="button" className="zone-draw-controls__close" onClick={() => finish()} disabled={points.length < 2} title="Finish (Enter, or double-click on the map)">
            Finish {label}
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
// Depends on onFinish/onCancel being stable (useRouteTool.js now wraps them
// in useCallback) and routes/snapCandidates being stable references.
export default memo(RouteDrawLayer);
