// components/AircraftLayer.jsx
// Uçak marker + iz (trail) katmanı — TAMAMEN imperatif Leaflet API'si ile.
// React hiçbir zaman N tane <Marker>/<Polyline> reconcile etmez; bu bileşen
// null render eder, markerları bir kere kurar ve her tick'te doğrudan
// marker.setLatLng()/setIcon() ile günceller. 300 uçak x 30fps'te React
// reconciliation'ı devre dışı bırakan asıl performans değişikliği burada.

import { useEffect, useRef } from "react";
import { useMap } from "react-leaflet";
import L from "leaflet";
import { getCachedIcon } from "../engine/iconCache.js";
import { getSwarmColor } from "../engine/swarmColors.js";

// Alarm/RTB/seçim yokken iz rengi sürünün rengini yansıtır — 1.Hafta'daki
// "sürülerin farklı renklendirilmesi" isteri burada karşılanıyor.
function colorForState(ac) {
  if (ac.geofenceAlert || ac.collisionAlert) return "#ff3b55";
  if (ac.rtb) return "#f5a623";
  return getSwarmColor(ac.swarmId);
}

function colorForStateSelected(ac, isSelected) {
  if (ac.geofenceAlert || ac.collisionAlert) return "#ff3b55";
  if (ac.rtb) return "#f5a623";
  if (isSelected) return "#00c2ff";
  return getSwarmColor(ac.swarmId);
}

export default function AircraftLayer({ engine, selection, aircraftCount }) {
  const map = useMap();
  const markersRef    = useRef(new Map()); // id -> L.Marker
  const polylinesRef  = useRef(new Map()); // id -> L.Polyline
  const groupRef      = useRef(null);

  // ── Marker/polyline kurulumu — SADECE filo değiştiğinde (uçak sayısı/reset) ──
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    groupRef.current = group;
    markersRef.current.clear();
    polylinesRef.current.clear();

    engine.acRef.current.forEach(ac => {
      const line = L.polyline(ac.trail, {
        color: colorForState(ac), weight: 1.2, opacity: 0.3, dashArray: "3 5",
      }).addTo(group);
      polylinesRef.current.set(ac.id, line);

      const marker = L.marker(ac.currentCoords, {
        icon: getCachedIcon(ac.heading, false, ac.rtb, ac.geofenceAlert, ac.collisionAlert),
      }).addTo(group);
      marker.on("mousedown", (e) => {
        if (e.originalEvent.button === 0) {
          e.originalEvent.stopPropagation();
          selection.toggleAircraft(ac.id);
        }
      });
      markersRef.current.set(ac.id, marker);
    });

    return () => group.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, engine, aircraftCount]);

  // ── Her tick'te imperatif güncelleme — motora doğrudan abone, throttle YOK ──
  useEffect(() => {
    const applyFrame = () => {
      const selected = selection.selectedRef.current;
      for (const ac of engine.acRef.current) {
        const marker = markersRef.current.get(ac.id);
        if (!marker) continue;

        marker.setLatLng(ac.currentCoords);
        const isSel = selected.has(ac.id);
        const nextIcon = getCachedIcon(ac.heading, isSel, ac.rtb, ac.geofenceAlert, ac.collisionAlert);
        if (marker.options.icon !== nextIcon) marker.setIcon(nextIcon);
        marker.setZIndexOffset(isSel ? 200 : 0);

        const line = polylinesRef.current.get(ac.id);
        if (line) {
          line.setLatLngs(ac.trail);
          line.setStyle({ color: colorForStateSelected(ac, isSel) });
        }
      }
    };

    const unsub = engine.subscribe(applyFrame);
    applyFrame();
    return unsub;
  }, [engine, selection]);

  return null;
}
