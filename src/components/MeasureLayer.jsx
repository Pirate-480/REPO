// components/MeasureLayer.jsx
// "Cetvel" aracı — DRAW_MEASURE modundayken seçili alt türe (Doğrusal/Alan/
// Daire) göre haritaya tıklanan noktaları biriktirir; tamamlanınca
// onFinish(kind, coordinates, properties) çağırır. Coğrafi hesaplar
// (metre/m²) engine/geometry.js'teki saf fonksiyonlardan gelir — bu bileşen
// sadece etkileşimi ve render'ı yönetir (Separation of Concerns).

import { useEffect, useRef, useState } from "react";
import { useMap, Polyline, Polygon, Circle, CircleMarker, Tooltip } from "react-leaflet";
import { haversineMeters, polylineLengthMeters, polygonAreaM2, circleAreaM2 } from "../engine/geometry.js";

const CLOSE_HIT_PX = 16;
const MEASURE_COLOR = "#00e676";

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

export default function MeasureLayer({ measurements, active, mode, onFinish, onCancel }) {
  const map = useMap();
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]);

  // onFinish/onCancel MapWindow'da her render'da yeniden oluşturulan
  // (memoize edilmemiş) fonksiyonlar — ref üzerinden okunur (bkz. ZoneDrawLayer).
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  // Mod her açıldığında/değiştiğinde temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
  }, [active, mode]);

  useEffect(() => {
    if (!active) return;

    const distPx = (latlng, containerPoint) => {
      const p = map.latLngToContainerPoint(latlng);
      return Math.hypot(p.x - containerPoint.x, p.y - containerPoint.y);
    };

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

    const onClick = (e) => {
      const pt = [e.latlng.lat, e.latlng.lng];

      if (mode === "CIRCLE") {
        const next = [...pointsRef.current, pt];
        pointsRef.current = next; setPoints(next);
        if (next.length >= 2) finish(next); // merkez + kenar → otomatik tamamla
        return;
      }

      if (mode === "AREA" && pointsRef.current.length >= 3 &&
          distPx(pointsRef.current[0], e.containerPoint) < CLOSE_HIT_PX) {
        finish(pointsRef.current); // ilk noktaya yakın tıklama → çokgeni kapat
        return;
      }

      const next = [...pointsRef.current, pt];
      pointsRef.current = next; setPoints(next);
    };

    const onDblClick = (e) => {
      e.originalEvent?.preventDefault?.();
      if (mode !== "CIRCLE" && pointsRef.current.length >= 2) finish(pointsRef.current);
    };

    const onKey = (e) => { if (e.key === "Escape") onCancelRef.current(); };

    map.on("click", onClick);
    map.on("dblclick", onDblClick);
    window.addEventListener("keydown", onKey);
    return () => {
      map.off("click", onClick);
      map.off("dblclick", onDblClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [active, mode, map]);

  return (
    <>
      {measurements.map(m => <MeasurementShape key={m.id} measurement={m}/>)}

      {active && mode !== "CIRCLE" && points.length > 0 && (
        <>
          <Polyline positions={points} pathOptions={{ color: MEASURE_COLOR, weight:2, dashArray:"4 4" }}/>
          {points.map((p, i) => (
            <CircleMarker key={i} center={p} radius={i === 0 ? 6 : 4}
              pathOptions={{ color: MEASURE_COLOR, fillColor: MEASURE_COLOR, fillOpacity:1 }}/>
          ))}
        </>
      )}
      {active && mode === "CIRCLE" && points.length === 1 && (
        <CircleMarker center={points[0]} radius={6}
          pathOptions={{ color: MEASURE_COLOR, fillColor: MEASURE_COLOR, fillOpacity:1 }}/>
      )}
    </>
  );
}

function MeasurementShape({ measurement }) {
  const { kind } = measurement.properties;
  const label = measurementLabel(measurement);

  if (kind === "AREA") {
    return (
      <Polygon positions={measurement.coordinates}
        pathOptions={{ color: MEASURE_COLOR, weight:2, fillColor: MEASURE_COLOR, fillOpacity:0.12 }}>
        <Tooltip permanent direction="center" opacity={0.9}>{label}</Tooltip>
      </Polygon>
    );
  }
  if (kind === "CIRCLE") {
    return (
      <Circle center={measurement.coordinates[0]} radius={measurement.properties.radiusMeters}
        pathOptions={{ color: MEASURE_COLOR, weight:2, fillColor: MEASURE_COLOR, fillOpacity:0.1 }}>
        <Tooltip permanent direction="center" opacity={0.9}>{label}</Tooltip>
      </Circle>
    );
  }
  return (
    <Polyline positions={measurement.coordinates} pathOptions={{ color: MEASURE_COLOR, weight:2.5 }}>
      <Tooltip permanent direction="center" opacity={0.9}>{label}</Tooltip>
    </Polyline>
  );
}
