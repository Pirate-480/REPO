// components/MeasureLayer.jsx
// "Cetvel" aracı — DRAW_MEASURE modundayken seçili alt türe (Doğrusal/Alan/
// Daire) göre haritaya tıklanan noktaları biriktirir; tamamlanınca
// onFinish(kind, coordinates, properties) çağırır. Coğrafi hesaplar
// (metre/m²) engine/geometry.js'teki saf fonksiyonlardan gelir — bu bileşen
// sadece etkileşimi ve render'ı yönetir (Separation of Concerns).

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { haversineMeters, polylineLengthMeters, polygonAreaM2, circleAreaM2, centroid } from "../engine/geometry.js";
import { formatDistanceMeters, formatAreaM2 } from "../engine/formatters.js";
import { pickGroundLatLng, pixelDistance, latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const CLOSE_HIT_PX = 16;
const MEASURE_COLOR = Cesium.Color.fromCssColorString("#ff9d00");

// At least 3 geometrically distinct points — a CLAMP_TO_GROUND polygon with
// fewer than that (zero-area/degenerate) crashes Cesium's TerrainOffsetProperty
// with a "cartesian has a NaN component" error (see ZoneDrawLayer.jsx's
// hasValidRing, same fix, not shared since it's a few lines).
function hasValidRing(coords) {
  if (!coords || coords.length < 3) return false;
  let distinct = 0, prev = null;
  for (const p of coords) {
    if (!prev || Math.abs(p[0] - prev[0]) > 1e-9 || Math.abs(p[1] - prev[1]) > 1e-9) distinct++;
    prev = p;
  }
  return distinct >= 3;
}

// SidePanel'deki ölçüm listesi de aynı etiketi kullanır — tek kaynak.
export function measurementLabel(m) {
  if (m.properties.kind === "AREA") return formatAreaM2(polygonAreaM2(m.coordinates));
  if (m.properties.kind === "CIRCLE") {
    return `r=${formatDistanceMeters(m.properties.radiusMeters)} · ${formatAreaM2(circleAreaM2(m.properties.radiusMeters))}`;
  }
  return formatDistanceMeters(polylineLengthMeters(m.coordinates));
}

function anchorFor(m) {
  return m.properties.kind === "CIRCLE" ? m.coordinates[0] : centroid(m.coordinates);
}

function measurementVertexEntity(viewer, coordinate, index, count, emphasizeEndpoint = true) {
  const isEndpoint = emphasizeEndpoint && (index === 0 || index === count - 1);
  return viewer.entities.add({
    position: latLngToCartesian(coordinate),
    point: {
      pixelSize: isEndpoint ? 12 : 9,
      color: isEndpoint ? Cesium.Color.WHITE.withAlpha(0.9) : MEASURE_COLOR.withAlpha(0.92),
      outlineColor: MEASURE_COLOR,
      outlineWidth: isEndpoint ? 3 : 1,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });
}

function measurementVertexEntities(viewer, coordinates, emphasizeEndpoints = true) {
  return coordinates.map((coordinate, index) => (
    measurementVertexEntity(viewer, coordinate, index, coordinates.length, emphasizeEndpoints)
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
}) {
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]);
  // Fare imlecinin ANLIK konumu — henüz tıklanmamış "canlı" son nokta. Bu
  // olmadan metre/m² hesabı sadece tıklanmış noktalar arasında yapılıyordu;
  // kullanıcı çizerken (son tıktan imlece kadar) hiçbir mesafe/alan
  // gösterilmiyordu ("doğru çizerken metre hesabı yapılmıyor" şikayeti).
  const [hoverPoint, setHoverPoint] = useState(null);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  // Mod her açıldığında/değiştiğinde temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
    setHoverPoint(null);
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
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active, snapEnabled, snapCandidates]);

  const finish = (finalPoints) => {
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
    onDoubleClick: () => {
      if (mode !== "CIRCLE" && pointsRef.current.length >= 2) finish(pointsRef.current);
    },
    onCancel,
  });

  // Kalıcı ölçümler
  useEffect(() => {
    if (!viewer || !visible) return;
    const entities = measurements.flatMap(m => addMeasurementEntities(viewer, m));
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, measurements, visible]);

  // Devam eden çizim önizlemesi — çizgi/çokgen son tıklanan noktadan İMLECE
  // kadar uzatılır (rubber-band), sadece placed noktalar arasında değil.
  useEffect(() => {
    if (!viewer || !active || (points.length === 0 && !hoverPoint)) return;
    const entities = [];
    if (mode !== "CIRCLE") {
      const linePoints = hoverPoint ? [...points, hoverPoint] : points;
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
      points.forEach((p, i) => entities.push(viewer.entities.add({
        position: latLngToCartesian(p),
        point: {
          pixelSize: i === 0 ? 13 : 10,
          color: i === points.length - 1 ? Cesium.Color.WHITE.withAlpha(0.9) : MEASURE_COLOR,
          outlineColor: MEASURE_COLOR,
          outlineWidth: i === points.length - 1 ? 3 : 1,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })));
      if (hoverPoint && points.length > 0) {
        entities.push(measurementVertexEntity(viewer, hoverPoint, points.length, points.length + 1, true));
      }
    } else {
      if (points.length === 1) {
        entities.push(viewer.entities.add({
          position: latLngToCartesian(points[0]),
          point: {
            pixelSize: 13,
            color: Cesium.Color.WHITE.withAlpha(0.9),
            outlineColor: MEASURE_COLOR,
            outlineWidth: 3,
            heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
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
            entities.push(measurementVertexEntity(viewer, hoverPoint, 1, 2, true));
          }
        }
      }
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, active, mode, points, hoverPoint]);

  const labelItems = visible && showLabels ? measurements.map(m => ({
    id: m.id, anchor: anchorFor(m), label: measurementLabel(m), className: "cesium-measure-label",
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
        label: formatAreaM2(polygonAreaM2([...points, hoverPoint])),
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

  return <CesiumLabelOverlay viewer={viewer} items={[...labelItems, ...liveLabelItems]} />;
}

function addMeasurementEntities(viewer, m) {
  const { kind } = m.properties;
  const id = `measurement-${m.id}`;
  // height:0 yerine CLAMP_TO_GROUND — bkz. ZoneDrawLayer.jsx'in aynı konudaki
  // ayrıntılı yorumu: gerçek arazi verisi + depthTestAgainstTerrain açıkken
  // height:0'da kalan bir dolgu, arazinin gerçek yüksekliği 0'ın üstünde
  // olduğu HER yerde derinlik testiyle tamamen gizleniyordu.
  if (kind === "AREA") {
    if (!hasValidRing(m.coordinates)) return [];
    const polygon = viewer.entities.add({
      id,
      polygon: {
        hierarchy: m.coordinates.map(p => latLngToCartesian(p)),
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        material: MEASURE_COLOR.withAlpha(0.1),
        outline: true,
        outlineColor: MEASURE_COLOR,
      },
    });
    return [polygon, ...measurementVertexEntities(viewer, m.coordinates, false)];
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
    return [circle, measurementVertexEntity(viewer, m.coordinates[0], 0, 1, true)];
  }
  if (!m.coordinates || m.coordinates.length < 2) return [];
  // Finished linear measurements keep the same amber tactical language as the
  // live preview, with permanent vertex anchors for start/end/intermediate points.
  const line = viewer.entities.add({
    id,
    polyline: {
      positions: m.coordinates.map(p => latLngToCartesian(p)),
      width: 4,
      clampToGround: true,
      material: new Cesium.PolylineDashMaterialProperty({ color: MEASURE_COLOR.withAlpha(0.9), dashLength: 10 }),
    },
  });
  return [line, ...measurementVertexEntities(viewer, m.coordinates)];
}
