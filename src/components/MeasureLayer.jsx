// components/MeasureLayer.jsx
// "Cetvel" aracı — DRAW_MEASURE modundayken seçili alt türe (Doğrusal/Alan/
// Daire) göre haritaya tıklanan noktaları biriktirir; tamamlanınca
// onFinish(kind, coordinates, properties) çağırır. Coğrafi hesaplar
// (metre/m²) engine/geometry.js'teki saf fonksiyonlardan gelir — bu bileşen
// sadece etkileşimi ve render'ı yönetir (Separation of Concerns).

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { haversineMeters, polylineLengthMeters, polygonAreaM2, circleAreaM2 } from "../engine/geometry.js";
import { pickGroundLatLng, pixelDistance, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const CLOSE_HIT_PX = 16;
const MEASURE_COLOR = Cesium.Color.fromCssColorString("#00e676");

function formatDistance(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(0)} m`;
}
function formatArea(m2) {
  return m2 >= 1e6 ? `${(m2 / 1e6).toFixed(2)} km²` : `${m2.toFixed(0)} m²`;
}

// SidePanel'deki ölçüm listesi de aynı etiketi kullanır — tek kaynak.
export function measurementLabel(m) {
  if (m.properties.kind === "AREA") return formatArea(polygonAreaM2(m.coordinates));
  if (m.properties.kind === "CIRCLE") {
    return `r=${formatDistance(m.properties.radiusMeters)} · ${formatArea(circleAreaM2(m.properties.radiusMeters))}`;
  }
  return formatDistance(polylineLengthMeters(m.coordinates));
}

function centroid(points) {
  const n = points.length;
  return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
}

function anchorFor(m) {
  return m.properties.kind === "CIRCLE" ? m.coordinates[0] : centroid(m.coordinates);
}

export default function MeasureLayer({ viewer, measurements, active, mode, onFinish, onCancel }) {
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  // Mod her açıldığında/değiştiğinde temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
  }, [active, mode]);

  const finish = (finalPoints) => {
    pointsRef.current = [];
    setPoints([]);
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
      const ll = pickGroundLatLng(viewer, e.position);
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
    if (!viewer) return;
    const entities = measurements.map(m => addMeasurementEntity(viewer, m));
    return () => entities.forEach(e => viewer.entities.remove(e));
  }, [viewer, measurements]);

  // Devam eden çizim önizlemesi
  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    if (mode !== "CIRCLE") {
      if (points.length > 1) {
        entities.push(viewer.entities.add({
          polyline: {
            positions: points.map(p => latLngToCartesian(p)),
            width: 2,
            material: new Cesium.PolylineDashMaterialProperty({ color: MEASURE_COLOR, dashLength: 8 }),
          },
        }));
      }
      points.forEach((p, i) => entities.push(viewer.entities.add({
        position: latLngToCartesian(p),
        point: { pixelSize: i === 0 ? 10 : 7, color: MEASURE_COLOR },
      })));
    } else if (points.length === 1) {
      entities.push(viewer.entities.add({
        position: latLngToCartesian(points[0]),
        point: { pixelSize: 10, color: MEASURE_COLOR },
      }));
    }
    return () => entities.forEach(e => viewer.entities.remove(e));
  }, [viewer, active, mode, points]);

  const labelItems = measurements.map(m => ({
    id: m.id, anchor: anchorFor(m), label: measurementLabel(m), className: "cesium-measure-label",
  }));

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}

function addMeasurementEntity(viewer, m) {
  const { kind } = m.properties;
  if (kind === "AREA") {
    return viewer.entities.add({
      polygon: {
        hierarchy: m.coordinates.map(p => latLngToCartesian(p)),
        height: 0,
        material: MEASURE_COLOR.withAlpha(0.12),
        outline: true,
        outlineColor: MEASURE_COLOR,
      },
    });
  }
  if (kind === "CIRCLE") {
    return viewer.entities.add({
      position: latLngToCartesian(m.coordinates[0]),
      ellipse: {
        semiMajorAxis: m.properties.radiusMeters,
        semiMinorAxis: m.properties.radiusMeters,
        height: 0,
        material: MEASURE_COLOR.withAlpha(0.1),
        outline: true,
        outlineColor: MEASURE_COLOR,
      },
    });
  }
  return viewer.entities.add({
    polyline: {
      positions: m.coordinates.map(p => latLngToCartesian(p)),
      width: 2.5,
      material: MEASURE_COLOR,
    },
  });
}
