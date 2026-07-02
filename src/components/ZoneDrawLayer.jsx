// components/ZoneDrawLayer.jsx
// Yasak bölge (çokgen) çizimi ve render'ı. "DRAW_ZONE" modundayken haritaya
// sırayla tıklanan noktaları biriktirir, ilk noktaya yakın tıklanınca veya
// çift tıklanınca çokgeni kapatıp onFinish'i (MapWindow → drawingStore.add) çağırır. Mevcut bölgeler her zaman
// (mod ne olursa olsun) kırmızı taralı çokgen olarak render edilir.

import { useEffect, useRef, useState } from "react";
import { useMap, Polygon, Polyline, CircleMarker } from "react-leaflet";

const CLOSE_HIT_PX = 16;

export default function ZoneDrawLayer({ zones, active, onFinish, onCancel }) {
  const map = useMap();
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]); // senkron okuma — onFinish'i setState updater'ı İÇİNDE çağırmamak için

  // onFinish/onCancel MapWindow'da her render'da yeniden oluşturulan (memoize
  // edilmemiş) fonksiyonlar — efekt bağımlılığına doğrudan koymak yerine ref
  // üzerinden okunuyor (bkz. RouteDrawLayer.jsx'teki aynı düzeltme).
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  // Mod her açıldığında temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
  }, [active]);

  useEffect(() => {
    if (!active) return;

    // Leaflet map olayları (e.latlng/e.containerPoint) — ham DOM event değil,
    // clientX/clientY burada YOK.
    const distPx = (latlng, containerPoint) => {
      const p = map.latLngToContainerPoint(latlng);
      return Math.hypot(p.x - containerPoint.x, p.y - containerPoint.y);
    };

    // onFinish, başka bir bileşenin (MapWindow) state'ini güncelliyor — bu yüzden
    // doğrudan olay işleyicisinde çağrılır, ASLA bir setState updater'ının içinde değil.
    const finish = () => {
      const finished = pointsRef.current;
      pointsRef.current = [];
      setPoints([]);
      onFinishRef.current(finished);
    };

    const onClick = (e) => {
      if (pointsRef.current.length >= 3 && distPx(pointsRef.current[0], e.containerPoint) < CLOSE_HIT_PX) {
        finish();
        return;
      }
      const next = [...pointsRef.current, [e.latlng.lat, e.latlng.lng]];
      pointsRef.current = next;
      setPoints(next);
    };

    const onDblClick = (e) => {
      e.originalEvent?.preventDefault?.();
      if (pointsRef.current.length >= 3) finish();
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
  }, [active, map]);

  return (
    <>
      {zones.map(z => (
        <Polygon
          key={z.id}
          positions={z.coordinates}
          pathOptions={{
            color: "#ff3b55", weight: 2, dashArray: "6 4",
            fillColor: "#ff3b55", fillOpacity: 0.15,
          }}
        />
      ))}

      {active && points.length > 0 && (
        <>
          <Polyline positions={points} pathOptions={{ color: "#ff3b55", weight: 2, dashArray: "4 4" }}/>
          {points.map((p, i) => (
            <CircleMarker key={i} center={p} radius={i === 0 ? 6 : 4}
              pathOptions={{ color: "#ff3b55", fillColor: "#ff3b55", fillOpacity: 1 }}/>
          ))}
        </>
      )}
    </>
  );
}
