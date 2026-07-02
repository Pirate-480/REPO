// components/RouteDrawLayer.jsx
// Özel rota çizimi — "DRAW_ROUTE" modundayken haritaya sırayla tıklanan
// noktalar birer waypoint olarak biriktirilir (ZoneDrawLayer/MeasureLayer ile
// aynı tıkla-ekle deseni). Çift tıklayınca (en az 2 nokta varken) onFinish
// (waypoints) çağrılır — HA'lar bu noktaları sırayla takip eder.

import { useEffect, useRef, useState } from "react";
import { useMap, Polyline, CircleMarker } from "react-leaflet";

const ROUTE_COLOR = "#00c2ff";

export default function RouteDrawLayer({ active, onFinish, onCancel }) {
  const map = useMap();
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]); // senkron okuma — onFinish'i setState updater'ı İÇİNDE çağırmamak için

  // onFinish/onCancel MapWindow'da her render'da yeniden oluşturulan
  // (memoize edilmemiş) fonksiyonlar — ref üzerinden okunur (bkz. ZoneDrawLayer).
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

    // onFinish, başka bir bileşenin (MapWindow) state'ini güncelliyor — bu yüzden
    // doğrudan olay işleyicisinde çağrılır, ASLA bir setState updater'ının içinde değil.
    const finish = () => {
      const finished = pointsRef.current;
      pointsRef.current = [];
      setPoints([]);
      if (finished.length >= 2) onFinishRef.current(finished);
    };

    const onClick = (e) => {
      const next = [...pointsRef.current, [e.latlng.lat, e.latlng.lng]];
      pointsRef.current = next;
      setPoints(next);
    };

    const onDblClick = (e) => {
      e.originalEvent?.preventDefault?.();
      if (pointsRef.current.length >= 2) finish();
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

  if (!active || points.length === 0) return null;
  return (
    <>
      {points.length > 1 && (
        <Polyline positions={points} pathOptions={{ color: ROUTE_COLOR, weight: 3, opacity: 0.85 }}/>
      )}
      {points.map((p, i) => (
        <CircleMarker key={i} center={p} radius={i === 0 ? 6 : 4}
          pathOptions={{ color: ROUTE_COLOR, fillColor: ROUTE_COLOR, fillOpacity: 1 }}/>
      ))}
    </>
  );
}
