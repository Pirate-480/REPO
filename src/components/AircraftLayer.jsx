// components/AircraftLayer.jsx
// Uçak billboard + iz (trail) katmanı — TAMAMEN imperatif Cesium API'si ile.
// React hiçbir zaman N tane <Entity> reconcile etmez; bu bileşen null render
// eder, bir BillboardCollection/PolylineCollection kurar ve her tick'te
// doğrudan billboard.position/rotation günceller. 500 uçak x 30fps'te
// React reconciliation'ı devre dışı bırakan asıl performans değişikliği
// burada (Leaflet sürümündeki aynı tasarımın Cesium karşılığı).

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { getAircraftStateKey, AIRCRAFT_ICON_CANVASES } from "../engine/iconCache.js";
import { getSwarmColor } from "../engine/swarmColors.js";

// İz her tick'te (33ms) değil, ~200ms'de bir güncellenir — bir iz çizgisinin
// göze çarpır şekilde her karede değişmesi gerekmiyor, 500 uçak x 110 nokta
// için gereksiz maliyet.
const TRAIL_UPDATE_EVERY_N_TICKS = 6;

// ac.altitude gerçek metre değeridir (300-15000) — 6km menzilden izlenen bu
// eğik kamerada ham değer uçakları çerçevenin çok üstüne fırlatır (irtifa,
// filonun birkaç yüz metrelik yatay yayılımına kıyasla orantısız büyük).
// Göreli irtifa farkını yine de görünür kılmak için ölçeklenerek kullanılır —
// simülasyon verisini değil sadece görüntülemeyi etkiler.
const ALTITUDE_DISPLAY_SCALE = 0.05;
function displayHeight(ac) { return ac.altitude * ALTITUDE_DISPLAY_SCALE; }

function colorForState(ac) {
  if (ac.geofenceAlert || ac.collisionAlert) return Cesium.Color.fromCssColorString("#ff3b55");
  if (ac.rtb) return Cesium.Color.fromCssColorString("#f5a623");
  return Cesium.Color.fromCssColorString(getSwarmColor(ac.swarmId));
}

function colorForStateSelected(ac, isSelected) {
  if (ac.geofenceAlert || ac.collisionAlert) return Cesium.Color.fromCssColorString("#ff3b55");
  if (ac.rtb) return Cesium.Color.fromCssColorString("#f5a623");
  if (isSelected) return Cesium.Color.fromCssColorString("#00c2ff");
  return Cesium.Color.fromCssColorString(getSwarmColor(ac.swarmId));
}

function trailPositions(trail, height) {
  return trail.map(p => Cesium.Cartesian3.fromDegrees(p[1], p[0], height));
}

export default function AircraftLayer({ viewer, engine, selection, aircraftCount }) {
  const billboardByIdRef = useRef(new Map());
  const polylineByIdRef  = useRef(new Map());
  const stateKeyByIdRef  = useRef(new Map());

  // ── Billboard/polyline kurulumu — SADECE filo değiştiğinde (uçak sayısı/reset) ──
  useEffect(() => {
    if (!viewer) return;

    const billboards = new Cesium.BillboardCollection({ scene: viewer.scene });
    const polylines = new Cesium.PolylineCollection();
    viewer.scene.primitives.add(billboards);
    viewer.scene.primitives.add(polylines);
    billboardByIdRef.current.clear();
    polylineByIdRef.current.clear();
    stateKeyByIdRef.current.clear();

    engine.acRef.current.forEach(ac => {
      const line = polylines.add({
        positions: trailPositions(ac.trail, displayHeight(ac)),
        width: 1.2,
        material: Cesium.Material.fromType(Cesium.Material.PolylineDashType, {
          color: colorForState(ac).withAlpha(0.3),
          dashLength: 8,
        }),
      });
      polylineByIdRef.current.set(ac.id, line);

      const billboard = billboards.add({
        position: Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], displayHeight(ac)),
        width: 34, height: 34,
        rotation: Cesium.Math.toRadians(-ac.heading),
        alignedAxis: Cesium.Cartesian3.ZERO, // ekran-uzayı rotasyon (kuzey/heading tabanlı, dünya ekseni değil)
        disableDepthTestDistance: Number.POSITIVE_INFINITY, // zemin/bölge poligonlarının arkasında kaybolmasın
        id: ac.id,
      });
      const key = "idle";
      billboard.setImage(`aircraft-${key}`, AIRCRAFT_ICON_CANVASES[key]);
      stateKeyByIdRef.current.set(ac.id, key);
      billboardByIdRef.current.set(ac.id, billboard);
    });

    return () => {
      viewer.scene.primitives.remove(billboards);
      viewer.scene.primitives.remove(polylines);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, engine, aircraftCount]);

  // ── Her tick'te imperatif güncelleme — motora doğrudan abone, throttle YOK ──
  useEffect(() => {
    if (!viewer) return;
    let frame = 0;

    const applyFrame = () => {
      frame++;
      const updateTrail = frame % TRAIL_UPDATE_EVERY_N_TICKS === 0;
      const selected = selection.selectedRef.current;

      for (const ac of engine.acRef.current) {
        const billboard = billboardByIdRef.current.get(ac.id);
        if (!billboard) continue;

        billboard.position = Cesium.Cartesian3.fromDegrees(ac.currentCoords[1], ac.currentCoords[0], displayHeight(ac));
        billboard.rotation = Cesium.Math.toRadians(-ac.heading);

        const isSel = selected.has(ac.id);
        const key = getAircraftStateKey(isSel, ac.rtb, ac.geofenceAlert, ac.collisionAlert);
        if (stateKeyByIdRef.current.get(ac.id) !== key) {
          billboard.setImage(`aircraft-${key}`, AIRCRAFT_ICON_CANVASES[key]);
          stateKeyByIdRef.current.set(ac.id, key);
        }
        billboard.scale = key === "alarm"
          ? 1 + 0.15 * Math.sin(performance.now() / 300) // eski SMIL "spin ring" yerine dikkat çeken nabız
          : (isSel ? 1.15 : 1);

        if (updateTrail) {
          const line = polylineByIdRef.current.get(ac.id);
          if (line) {
            line.positions = trailPositions(ac.trail, displayHeight(ac));
            line.material.uniforms.color = colorForStateSelected(ac, isSel).withAlpha(0.3);
          }
        }
      }
    };

    const unsub = engine.subscribe(applyFrame);
    applyFrame();
    return unsub;
  }, [viewer, engine, selection]);

  return null;
}
