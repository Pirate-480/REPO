// components/RouteDrawLayer.jsx
// Serbest çizim rota — "DRAW_ROUTE" modundayken sol tuş basılı tutulup
// sürüklenirken haritada bir çizgi biriktirir; bırakılınca Douglas-Peucker ile
// sadeleştirip (ve gerekirse ek olarak alt örnekleyip) onFinish(waypoints) çağırır.

import { useEffect, useRef, useState } from "react";
import { useMap, Polyline } from "react-leaflet";
import { simplifyPath } from "../engine/geometry.js";

const SIMPLIFY_EPSILON = 0.0004;
const MAX_WAYPOINTS    = 15;

function downsample(points, max) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)]);
}

export default function RouteDrawLayer({ active, onFinish, onCancel }) {
  const map = useMap();
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]); // senkron okuma — onFinish'i setState updater'ı İÇİNDE çağırmamak için

  // onFinish/onCancel MapWindow'da her render'da yeniden oluşturulan (memoize
  // edilmemiş) fonksiyonlar — bunları doğrudan efekt bağımlılığına koymak,
  // ~200ms'lik throttled render döngüsünde dinleyicilerin sürekli sökülüp
  // yeniden takılmasına (ve tam da bu yüzden bir sürükleme ortasında kaybolmasına)
  // yol açardı. Bunun yerine ref'te tutulup .current üzerinden okunuyor.
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const container = map.getContainer();
    let drawing = false;

    const toLatLng = (e) => {
      const r = container.getBoundingClientRect();
      const ll = map.containerPointToLatLng([e.clientX - r.left, e.clientY - r.top]);
      return [ll.lat, ll.lng];
    };

    const onDown = (e) => {
      if (e.button !== 0 || !container.contains(e.target)) return;
      drawing = true;
      pointsRef.current = [toLatLng(e)];
      setPoints(pointsRef.current);
    };
    const onMove = (e) => {
      if (!drawing) return;
      pointsRef.current = [...pointsRef.current, toLatLng(e)];
      setPoints(pointsRef.current);
    };
    // onFinish, başka bir bileşenin (MapWindow) state'ini güncelliyor — bu yüzden
    // doğrudan olay işleyicisinde çağrılır, ASLA bir setState updater'ının içinde değil.
    const onUp = () => {
      if (!drawing) return;
      drawing = false;
      const finished = pointsRef.current;
      pointsRef.current = [];
      setPoints([]);
      if (finished.length >= 2) {
        const simplified = simplifyPath(finished, SIMPLIFY_EPSILON);
        onFinishRef.current(downsample(simplified, MAX_WAYPOINTS));
      }
    };
    const onKey = (e) => { if (e.key === "Escape") onCancelRef.current(); };

    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKey);
    };
  }, [active, map]);

  if (!active || points.length < 2) return null;
  return <Polyline positions={points} pathOptions={{ color: "#00c2ff", weight: 3, opacity: 0.85 }}/>;
}
