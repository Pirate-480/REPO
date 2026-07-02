// components/TargetLayer.jsx
// "Hedef" aracı — DRAW_TARGET modundayken haritaya tıklanan noktaya yeni bir
// hedef ekler (MapWindow → drawingStore.add). Mevcut hedefler her zaman (mod ne
// olursa olsun) önem seviyesine göre renklendirilmiş işaretçi olarak render
// edilir; üzerine tıklanınca detay paneli açılır (MapWindow → onSelectTarget).

import { useEffect, useRef } from "react";
import { useMap, CircleMarker, Tooltip } from "react-leaflet";

export default function TargetLayer({ targets, active, onMapClick, onCancel, onSelectTarget }) {
  const map = useMap();

  // onMapClick/onCancel MapWindow'da her render'da yeniden oluşturulan
  // (memoize edilmemiş) fonksiyonlar — MapWindow ~200ms'lik throttled render'da
  // sürekli değiştiği için doğrudan efekt bağımlılığına konulmaz, ref üzerinden
  // okunur (bkz. ZoneDrawLayer).
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!active) return;
    const onClick = (e) => onMapClickRef.current([e.latlng.lat, e.latlng.lng]);
    const onKey = (e) => { if (e.key === "Escape") onCancelRef.current?.(); };
    map.on("click", onClick);
    window.addEventListener("keydown", onKey);
    return () => {
      map.off("click", onClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [active, map]);

  return (
    <>
      {targets.map(t => (
        <CircleMarker
          key={t.id}
          center={t.coordinates}
          radius={9}
          pathOptions={{
            color: t.properties.color, weight: 2,
            fillColor: t.properties.color, fillOpacity: 0.55,
          }}
          eventHandlers={{ click: () => onSelectTarget(t.id) }}
        >
          <Tooltip direction="top" offset={[0, -8]} opacity={0.9}>
            {t.properties.name || "Hedef"}
          </Tooltip>
        </CircleMarker>
      ))}
    </>
  );
}
