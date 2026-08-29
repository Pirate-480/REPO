// components/DiveTrajectoryLayer.jsx
// Bir Immediate Dive komutu ISSUE EDILDIKTEN SONRA backend'in donduğu
// GERÇEK (authoritative, backend-hesaplı) dalış izini gösteren, DONMUŞ bir
// katman — DivePredictionLayer.jsx'in seçim değiştikçe sürekli yeniden
// hesaplanan CANLI önizlemesinden BİLEREK ayrı: burası yalnızca bir dalış
// komutu GERÇEKTEN gönderildikten sonra, o komutun kendi sabit sonucunu
// çizer (bkz. docs/MISSION_COMMAND_CONTRACT.md #7,
// kinematik/physics.py#SwarmEngine.begin_immediate_dive'in "trajectories"
// alanı — CoordinatedUAVEngine.predicted_dive_trajectory ile GERÇEKTEN
// uygulanacak begin_dive/_apply_dive fiziğinin ta kendisi, istemci tahmini
// DEĞİL).
//
// trajectoriesByAircraft: Map<aircraftId, Array<{latitude, longitude, altitude_msl}>>
// — MapWindow bunu bir dalış onaylandığında doldurur; aynı uçak için yeni
// bir dalış komutu verilirse o uçağın izi yerini yeni sonuca bırakır.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { THEME_COLORS } from "../engine/theme.js";

const COMMITTED_DIVE_COLOR = Cesium.Color.fromCssColorString(THEME_COLORS.preview);

function toPositions(rows) {
  return rows.map(row => latLngToCartesian([row.latitude, row.longitude], row.altitude_msl, HEIGHT_DATUM.EGM96_MSL));
}

export default function DiveTrajectoryLayer({ viewer, trajectoriesByAircraft }) {
  const entitiesByIdRef = useRef(new Map()); // aircraftId -> Cesium.Entity

  useEffect(() => {
    if (!viewer) return;

    const removeEntity = (id) => {
      const entity = entitiesByIdRef.current.get(id);
      if (!entity) return;
      safeViewerCleanup(viewer, () => viewer.entities.remove(entity));
      entitiesByIdRef.current.delete(id);
    };

    const activeIds = new Set();
    for (const [aircraftId, rows] of trajectoriesByAircraft ?? new Map()) {
      if (!Array.isArray(rows) || rows.length < 2) continue;
      activeIds.add(aircraftId);
      const positions = toPositions(rows);
      const terminal = positions[positions.length - 1];
      const terminalAltitudeText = `${Math.round(rows[rows.length - 1].altitude_msl)} m MSL`;

      let entity = entitiesByIdRef.current.get(aircraftId);
      if (!entity) {
        entity = viewer.entities.add({
          id: `dive-trajectory-${aircraftId}`,
          position: terminal,
          point: {
            pixelSize: 10,
            color: COMMITTED_DIVE_COLOR,
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          // Deliberately a native Cesium label, NOT the DOM CesiumLabelOverlay
          // used elsewhere — that overlay always projects at ground/terrain
          // height (see groundRenderHeightMeters), but this terminal point is
          // the dive's real target MSL altitude, routinely well above ground.
          // A ground-anchored label would visually detach from the actual 3D
          // point it's supposed to caption. Collision risk is low regardless:
          // one label per aircraft with an ACTIVE, just-issued dive command,
          // not a dense/static set.
          label: {
            text: `DIVE → ${terminalAltitudeText}`,
            font: "600 12px sans-serif",
            fillColor: Cesium.Color.WHITE,
            showBackground: true,
            backgroundColor: COMMITTED_DIVE_COLOR.withAlpha(0.85),
            backgroundPadding: new Cesium.Cartesian2(6, 3),
            pixelOffset: new Cesium.Cartesian2(0, -18),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          polyline: {
            positions,
            width: 3,
            material: COMMITTED_DIVE_COLOR.withAlpha(0.9),
          },
        });
        entitiesByIdRef.current.set(aircraftId, entity);
      } else {
        entity.position = terminal;
        entity.label.text = `DIVE → ${terminalAltitudeText}`;
        entity.polyline.positions = positions;
      }
    }

    Array.from(entitiesByIdRef.current.keys()).forEach(id => {
      if (!activeIds.has(id)) removeEntity(id);
    });
  }, [viewer, trajectoriesByAircraft]);

  useEffect(() => () => {
    if (!viewer) return;
    Array.from(entitiesByIdRef.current.values()).forEach(
      entity => safeViewerCleanup(viewer, () => viewer.entities.remove(entity)),
    );
    entitiesByIdRef.current.clear();
  }, [viewer]);

  return null;
}
