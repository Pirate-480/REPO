// components/MeasureLayer.jsx
// "Cetvel" aracı — DRAW_MEASURE modundayken seçili alt türe (Doğrusal/Alan/
// Daire) göre haritaya tıklanan noktaları biriktirir; tamamlanınca
// onFinish(kind, coordinates, properties) çağırır. Coğrafi hesaplar
// (metre/m²) engine/geometry.js'teki saf fonksiyonlardan gelir — bu bileşen
// sadece etkileşimi ve render'ı yönetir (Separation of Concerns).

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import {
  circleAreaM2,
  centroid,
  haversineMeters,
  polylineLengthMeters,
} from "../engine/geometry.js";
import { formatDistanceMeters, formatAreaM2 } from "../engine/formatters.js";
import { pickGroundLatLng, pixelDistance, latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { drawingAreaAnchor, drawingAreaFaces, drawingAreaIsValid, drawingAreaMeters } from "../engine/drawingGeometry.js";
import { drawingPointStyle } from "../engine/drawingMarkerStyle.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const CLOSE_HIT_PX = 16;
const MEASURE_COLOR = Cesium.Color.fromCssColorString("#ff9d00");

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

function anchorFor(m, geometryMode, enforceBoundaryRules) {
  if (m.properties.kind === "CIRCLE") return m.coordinates[0];
  return m.properties.kind === "AREA" ? drawingAreaAnchor(m.coordinates, geometryMode, enforceBoundaryRules) : centroid(m.coordinates);
}

function measurementVertexEntity(viewer, coordinate, index, count, emphasizeEndpoint = true, id, geometryMode) {
  const isEndpoint = emphasizeEndpoint && (index === 0 || index === count - 1);
  return viewer.entities.add({
    id,
    position: latLngToCartesian(coordinate),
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

export default function MeasureLayer({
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
}) {
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]);
  // Fare imlecinin ANLIK konumu — henüz tıklanmamış "canlı" son nokta. Bu
  // olmadan metre/m² hesabı sadece tıklanmış noktalar arasında yapılıyordu;
  // kullanıcı çizerken (son tıktan imlece kadar) hiçbir mesafe/alan
  // gösterilmiyordu ("doğru çizerken metre hesabı yapılmıyor" şikayeti).
  const [hoverPoint, setHoverPoint] = useState(null);
  // Same "about to close" signal as ZoneDrawLayer.jsx's nearClose — AREA is
  // the only mode with a closed-ring finish, so this only applies there.
  const [nearClose, setNearClose] = useState(false);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  // Mod her açıldığında/değiştiğinde temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
    setHoverPoint(null);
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
    handler.setInputAction((e) => {
      const now = performance.now();
      if (now - lastHoverAt < 50) return;
      lastHoverAt = now;
      const picked = pickGroundLatLng(viewer, e.endPosition);
      setHoverPoint(resolveSnapPointFromScreen(viewer, picked, e.endPosition, snapCandidates, snapEnabled));
      setNearClose(
        mode === "AREA" && pointsRef.current.length >= 3 &&
        pixelDistance(viewer, pointsRef.current[0], e.endPosition) < CLOSE_HIT_PX
      );
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active, mode, snapEnabled, snapCandidates]);

  const finish = (finalPoints) => {
    if (mode === "AREA" && !drawingAreaIsValid(finalPoints, geometryMode, enforceBoundaryRules)) return;
    pointsRef.current = [];
    setPoints([]);
    setHoverPoint(null);
    if (mode === "CIRCLE" && finalPoints.length === 2) {
      const radius = haversineMeters(finalPoints[0], finalPoints[1]);
      onFinishRef.current("CIRCLE", [finalPoints[0]], { radiusMeters: radius });
    } else if (mode === "AREA" && finalPoints.length >= 3) {
      onFinishRef.current("AREA", finalPoints, {});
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
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, mode, geometryMode, enforceBoundaryRules]);

  // Kalıcı ölçümler
  useEffect(() => {
    if (!viewer || !visible) return;
    const entities = measurements.flatMap(m => addMeasurementEntities(viewer, m, geometryMode, enforceBoundaryRules));
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, measurements, visible, geometryMode, enforceBoundaryRules]);

  // Devam eden çizim önizlemesi — çizgi/çokgen son tıklanan noktadan İMLECE
  // kadar uzatılır (rubber-band), sadece placed noktalar arasında değil.
  useEffect(() => {
    if (!viewer || !active || (points.length === 0 && !hoverPoint)) return;
    const entities = [];
    if (mode !== "CIRCLE") {
      // Near the closing point, snap the rubber-band straight back to point
      // 0 (not the cursor) — same reasoning as ZoneDrawLayer.jsx: the user
      // sees exactly how the ring will close before clicking.
      const linePoints = hoverPoint && !nearClose ? [...points, hoverPoint] : points;
      // Same gap as ZoneDrawLayer.jsx's preview fill: an AREA measurement's
      // interior stayed uncolored the entire time you were placing corners,
      // only filling in once finished. hasValidRing (already used to guard
      // the finished/permanent shape below) keeps this from crashing on a
      // degenerate ring while the hover point is still close to a placed one.
      if (mode === "AREA") {
        for (const face of drawingAreaFaces(linePoints, geometryMode, enforceBoundaryRules)) {
          entities.push(viewer.entities.add({
            polygon: {
              hierarchy: new Cesium.PolygonHierarchy(face.map(p => latLngToCartesian(p))),
              classificationType: Cesium.ClassificationType.BOTH,
              arcType: Cesium.ArcType.GEODESIC,
              material: MEASURE_COLOR.withAlpha(0.16),
              outline: false,
            },
          }));
        }
      }
      if (linePoints.length > 1) {
        entities.push(viewer.entities.add({
          polyline: {
            positions: linePoints.map(p => latLngToCartesian(p)),
            width: 2.2,
            clampToGround: true,
            material: new Cesium.PolylineDashMaterialProperty({ color: MEASURE_COLOR.withAlpha(0.92), dashLength: 8 }),
          },
        }));
      }
      if (nearClose && points.length >= 3) {
        entities.push(viewer.entities.add({
          polyline: {
            positions: [points[points.length - 1], points[0]].map(p => latLngToCartesian(p)),
            width: 2.4,
            clampToGround: true,
            material: Cesium.Color.WHITE,
          },
        }));
      }
      points.forEach((p, i) => entities.push(viewer.entities.add({
        position: latLngToCartesian(p),
        point: drawingPointStyle({
          color: MEASURE_COLOR,
          fillColor: i === 0 && nearClose
            ? Cesium.Color.WHITE.withAlpha(0.92)
            : i === points.length - 1
              ? Cesium.Color.WHITE.withAlpha(0.9)
              : MEASURE_COLOR.withAlpha(0.84),
          outlineColor: MEASURE_COLOR,
          outlineWidth: i === 0 && nearClose ? 3 : 2,
          size: i === 0 ? (nearClose ? "close" : "endpoint") : i === points.length - 1 ? "active" : "vertex",
          geometryMode,
        }),
      })));
      if (hoverPoint && points.length > 0 && !nearClose) {
        entities.push(measurementVertexEntity(viewer, hoverPoint, points.length, points.length + 1, true, undefined, geometryMode));
      }
    } else {
      if (points.length === 1) {
        entities.push(viewer.entities.add({
          position: latLngToCartesian(points[0]),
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
          // A zero-radius ellipse (mouse hasn't moved off the center point
          // yet) crashes Cesium's EllipseGeometry with "normalized result is
          // not a number" — skip the preview until there's an actual radius.
          if (radius > 0) {
            entities.push(viewer.entities.add({
              position: latLngToCartesian(points[0]),
              ellipse: {
                semiMajorAxis: radius, semiMinorAxis: radius,
                heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
                material: MEASURE_COLOR.withAlpha(0.1),
                outline: true, outlineColor: MEASURE_COLOR,
              },
            }));
            entities.push(measurementVertexEntity(viewer, hoverPoint, 1, 2, true, undefined, geometryMode));
          }
        }
      }
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, active, mode, points, hoverPoint, nearClose, geometryMode, enforceBoundaryRules]);

  // The merge indicator is isolated from the ~20Hz hover preview so its
  // CallbackProperty animation remains continuous instead of being rebuilt.
  useEffect(() => {
    if (!viewer || !active || mode !== "AREA" || !nearClose || !points[0]) return undefined;
    const startedAt = performance.now();
    const indicator = viewer.entities.add({
      position: latLngToCartesian(points[0]),
      point: {
        ...drawingPointStyle({
          color: Cesium.Color.ORANGE,
          fillColor: Cesium.Color.ORANGE.withAlpha(0.12),
          outlineColor: Cesium.Color.ORANGE,
          outlineWidth: 2,
          size: "pulse",
          geometryMode,
        }),
        pixelSize: new Cesium.CallbackProperty(() => 12 + Math.sin((performance.now() - startedAt) / 150) * 1.2, false),
      },
    });
    return () => removeCesiumEntities(viewer, [indicator]);
  }, [viewer, active, mode, nearClose, points, geometryMode]);
  const labelItems = visible && showLabels ? measurements.map(m => ({
    id: m.id, anchor: anchorFor(m, geometryMode, enforceBoundaryRules), label: measurementLabel(m, geometryMode, enforceBoundaryRules), className: "cesium-measure-label",
  })) : [];

  // Canlı (henüz kaydedilmemiş) ölçüm etiketi — imleç son noktaya bağlı
  // olarak mesafe/alan/yarıçapı ANLIK gösterir.
  const liveLabelItems = [];
  if (active && hoverPoint) {
    if (mode === "CIRCLE" && points.length === 1) {
      const radius = haversineMeters(points[0], hoverPoint);
      liveLabelItems.push({
        id: "live-measure", anchor: hoverPoint,
        label: `r=${formatDistanceMeters(radius)}`,
        className: "cesium-measure-label cesium-measure-label--live",
      });
    } else if (mode === "AREA" && points.length >= 2) {
      liveLabelItems.push({
        id: "live-measure", anchor: hoverPoint,
        label: formatAreaM2(drawingAreaMeters([...points, hoverPoint], geometryMode, enforceBoundaryRules)),
        className: "cesium-measure-label cesium-measure-label--live",
      });
    } else if (mode === "LINEAR" && points.length >= 1) {
      liveLabelItems.push({
        id: "live-measure", anchor: hoverPoint,
        label: formatDistanceMeters(polylineLengthMeters([...points, hoverPoint])),
        className: "cesium-measure-label cesium-measure-label--live",
      });
    }
  }

  const canCloseArea = mode === "AREA" && drawingAreaIsValid(points, geometryMode, enforceBoundaryRules);

  return (
    <>
      <CesiumLabelOverlay viewer={viewer} items={[...labelItems, ...liveLabelItems]} />
      {active && mode === "AREA" && (
        <div className="zone-draw-controls" onPointerDown={event => event.stopPropagation()}>
          <div className="zone-draw-controls__status">
            <span>AREA RULER</span>
            <strong>{nearClose ? "MERGE READY" : `${points.length} ${points.length === 1 ? "POINT" : "POINTS"}`}</strong>
          </div>
          <button type="button" onClick={undoLastPoint} disabled={points.length === 0} title="Undo last point (Backspace)">
            Undo
          </button>
          <button type="button" className="zone-draw-controls__close" onClick={() => finish(pointsRef.current)} disabled={!canCloseArea} title="Close area (Enter)">
            Close Area
          </button>
          <button type="button" className="zone-draw-controls__cancel" onClick={onCancel} title="Cancel drawing (Esc)">
            Cancel
          </button>
        </div>
      )}
    </>
  );
}

function addMeasurementEntities(viewer, m, geometryMode, enforceBoundaryRules) {
  const { kind } = m.properties;
  const id = `measurement-${m.id}`;
  // height:0 yerine CLAMP_TO_GROUND — bkz. ZoneDrawLayer.jsx'in aynı konudaki
  // ayrıntılı yorumu: gerçek arazi verisi + depthTestAgainstTerrain açıkken
  // height:0'da kalan bir dolgu, arazinin gerçek yüksekliği 0'ın üstünde
  // olduğu HER yerde derinlik testiyle tamamen gizleniyordu.
  if (kind === "AREA") {
    if (!hasValidRing(m.coordinates, geometryMode, enforceBoundaryRules)) return [];
    const polygons = drawingAreaFaces(m.coordinates, geometryMode, enforceBoundaryRules).map((face, faceIndex) => viewer.entities.add({
      id: `${id}#face${faceIndex}`,
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(face.map(p => latLngToCartesian(p))),
        classificationType: Cesium.ClassificationType.BOTH,
        arcType: Cesium.ArcType.GEODESIC,
        material: MEASURE_COLOR.withAlpha(0.16),
        outline: false,
      },
    }));
    const positions = [...m.coordinates, m.coordinates[0]].map(p => latLngToCartesian(p));
    const border = viewer.entities.add({
      id: `${id}#border`,
      polyline: {
        positions,
        width: 2.2,
        clampToGround: true,
        material: MEASURE_COLOR.withAlpha(0.92),
      },
    });
    return [...polygons, border, ...measurementVertexEntities(viewer, m.coordinates, false, id, geometryMode)];
  }
  if (kind === "CIRCLE") {
    if (!(m.properties.radiusMeters > 0)) return [];
    const circle = viewer.entities.add({
      id,
      position: latLngToCartesian(m.coordinates[0]),
      ellipse: {
        semiMajorAxis: m.properties.radiusMeters,
        semiMinorAxis: m.properties.radiusMeters,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        material: MEASURE_COLOR.withAlpha(0.1),
        outline: true,
        outlineColor: MEASURE_COLOR,
      },
    });
    return [circle, measurementVertexEntity(viewer, m.coordinates[0], 0, 1, true, `${id}#v0`, geometryMode)];
  }
  if (!m.coordinates || m.coordinates.length < 2) return [];
  // Finished linear measurements keep the same amber tactical language as the
  // live preview, with permanent vertex anchors for start/end/intermediate points.
  const positions = m.coordinates.map(p => latLngToCartesian(p));
  const line = viewer.entities.add({
    id,
    polyline: {
      positions,
      width: 4,
      clampToGround: true,
      material: new Cesium.PolylineDashMaterialProperty({ color: MEASURE_COLOR.withAlpha(0.9), dashLength: 10 }),
    },
  });
  // Invisible wide companion line, classifying back to the same measurement
  // (see cesiumInteraction.js#classifyEntityId's "#" note) — see
  // RouteDrawLayer.jsx's identical fix for the same "thin line is hard to
  // click" problem.
  const hitLine = viewer.entities.add({
    id: `${id}#hit`,
    polyline: { positions, width: 22, clampToGround: true, material: Cesium.Color.WHITE.withAlpha(0.01) },
  });
  return [line, hitLine, ...measurementVertexEntities(viewer, m.coordinates, true, id, geometryMode)];
}
