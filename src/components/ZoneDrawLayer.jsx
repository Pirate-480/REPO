// components/ZoneDrawLayer.jsx
// Yasak bölge (çokgen) çizimi ve render'ı. "DRAW_ZONE" modundayken haritaya
// sırayla tıklanan noktaları biriktirir; kapanış üç yoldan biriyle olur:
// ilk noktaya yakın tıklama, çift tık, veya Close Zone butonu/Enter. Mevcut
// bölgeler mod ne olursa olsun her zaman kendi renk/tarama ayarlarıyla
// çokgen olarak render edilir. id'ler "zone-" önekiyle etiketlenir,
// useLeftClickTool bu öneki tıklama yönlendirmesinde tanır (ZoneDetailsPanel'i
// açmak için).

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, pixelDistance, latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { filledPolygonCentroid, filledPolygonFaces, isFillableBoundary } from "../engine/geometry.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { ZONE_KIND, ZONE_KIND_DEFAULTS, ZONE_KIND_LABELS, zoneKindOf } from "../config/zoneKinds.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const CLOSE_HIT_PX = 16; // imleç ilk noktaya bu kadar piksel yaklaşınca "kapatmaya hazır" sayılır
const ZONE_CLOSE_COLOR = Cesium.Color.fromCssColorString("#4ade80");

export default function ZoneDrawLayer({
  viewer,
  zones,
  active,
  activeKind = ZONE_KIND.RESTRICTED,
  onFinish,
  onCancel,
  visible = true,
  showLabels = true,
  snapEnabled = false,
  snapCandidates = [],
  onInvalid = () => {},
}) {
  const previewColor = Cesium.Color.fromCssColorString(
    (ZONE_KIND_DEFAULTS[activeKind] ?? ZONE_KIND_DEFAULTS[ZONE_KIND.RESTRICTED]).color,
  );
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]); // senkron okuma — onFinish'i setState updater'ı İÇİNDE çağırmamak için
  const [hoverPoint, setHoverPoint] = useState(null); // fare imlecinin anlık, henüz tıklanmamış konumu
  const [nearClose, setNearClose] = useState(false); // imleç kapatma mesafesinde mi

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const onInvalidRef = useRef(onInvalid);
  onInvalidRef.current = onInvalid;

  // Mod her açıldığında temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
    setHoverPoint(null);
    setNearClose(false);
  }, [active]);

  // Fare takibi — throttle'lı (~20Hz), her ham mousemove'da pick+setState
  // çalıştırmamak için.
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
      setNearClose(
        pointsRef.current.length >= 3 &&
        pixelDistance(viewer, pointsRef.current[0], e.endPosition) < CLOSE_HIT_PX
      );
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active, snapEnabled, snapCandidates]);

  // Kapanış tek giriş noktası — ilk noktaya tıklama, çift tık, Enter ve Close
  // Zone butonunun hepsi buraya gelir. Self-crossing boundaries are accepted
  // whenever they enclose at least one bounded face.
  const finish = (candidatePoints = pointsRef.current) => {
    if (!isFillableBoundary(candidatePoints)) {
      onInvalidRef.current("The boundary cannot close yet. Add points until it encloses an area.");
      return;
    }
    const finished = candidatePoints;
    pointsRef.current = [];
    setPoints([]);
    setHoverPoint(null);
    setNearClose(false);
    onFinishRef.current(finished);
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const picked = pickGroundLatLng(viewer, e.position);
      const ll = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      if (!ll) return;
      if (pointsRef.current.length >= 3 && pixelDistance(viewer, pointsRef.current[0], e.position) < CLOSE_HIT_PX) {
        finish();
        return;
      }
      const next = [...pointsRef.current, ll];
      pointsRef.current = next;
      setPoints(next);
    },
    onDoubleClick: (e) => {
      const picked = pickGroundLatLng(viewer, e.position);
      const finalPoint = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      const finalPoints = [...pointsRef.current];
      while (finalPoints.length && pixelDistance(viewer, finalPoints[finalPoints.length - 1], e.position) < 8) {
        finalPoints.pop();
      }
      if (finalPoint) finalPoints.push(finalPoint);
      finish(finalPoints);
    },
    onCancel,
  });

  const undoLastPoint = () => {
    const next = pointsRef.current.slice(0, -1);
    pointsRef.current = next;
    setPoints(next);
    setNearClose(false);
  };

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        undoLastPoint();
      } else if (event.key === "Enter" && isFillableBoundary(pointsRef.current)) {
        event.preventDefault();
        finish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  // Kalıcı bölgeler — mod ne olursa olsun her zaman render edilir. Dejenere
  // (< 3 geometrik olarak ayrı nokta) bir halka CLAMP_TO_GROUND polygon'da
  // Cesium'u "cartesian has a NaN component" ile çökertir; the fillable-boundary
  // guard prevents invalid geometry from reaching Cesium.
  useEffect(() => {
    if (!viewer || !visible) return;
    const validZones = zones.filter(z => isFillableBoundary(z.coordinates));
    const entities = validZones.flatMap(z => {
      const color = Cesium.Color.fromCssColorString(z.properties.color || "#ff3b55");
      const fills = filledPolygonFaces(z.coordinates).map((face, faceIndex) => viewer.entities.add({
        id: `zone-${z.id}#face${faceIndex}`,
        polygon: {
          hierarchy: new Cesium.PolygonHierarchy(face.map(p => latLngToCartesian(p))),
          classificationType: Cesium.ClassificationType.BOTH,
          arcType: Cesium.ArcType.GEODESIC,
          material: z.properties.hatch
            ? new Cesium.StripeMaterialProperty({
                evenColor: color.withAlpha(0.32), oddColor: color.withAlpha(0.12), repeat: 12,
              })
            : color.withAlpha(0.24),
          // CLAMP_TO_GROUND polygon'larda outline sessizce yok sayılır — kesin
          // kenar çizgisi ayrı bir polyline entity'si olarak eklenir (aşağıda).
          outline: false,
        },
      }));
      // Ground Start Zones get a dashed border on top of their distinct
      // default color — a shape/pattern difference, not color alone, so the
      // kind still reads correctly for an operator who can't distinguish
      // the two colors (see iconCache.js's GCS icon for the same principle).
      const isStartZone = zoneKindOf(z) === ZONE_KIND.GROUND_START;
      const ring = [...z.coordinates, z.coordinates[0]].map(p => latLngToCartesian(p));
      const border = viewer.entities.add({
        id: `zone-${z.id}#border`,
        polyline: {
          positions: ring,
          width: 2.2,
          clampToGround: true,
          material: isStartZone
            ? new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.92), dashLength: 12 })
            : color.withAlpha(0.92),
        },
      });
      return [...fills, border];
    });
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, zones, visible]);

  // Devam eden çizim önizlemesi — dolgu + rubber-band çizgi + köşe noktaları.
  // Kapatma mesafesindeyken çizgi hoverPoint'e değil doğrudan ilk noktaya
  // kapanır, kullanıcı TAM OLARAK nasıl kapanacağını tıklamadan önce görür.
  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    const linePoints = hoverPoint && !nearClose ? [...points, hoverPoint] : points;

    for (const face of filledPolygonFaces(linePoints)) {
      entities.push(viewer.entities.add({
        polygon: {
          hierarchy: new Cesium.PolygonHierarchy(face.map(p => latLngToCartesian(p))),
          classificationType: Cesium.ClassificationType.BOTH,
          arcType: Cesium.ArcType.GEODESIC,
          material: previewColor.withAlpha(0.2),
          outline: false,
        },
      }));
    }
    if (linePoints.length > 1) {
      entities.push(viewer.entities.add({
        polyline: {
          positions: linePoints.map(p => latLngToCartesian(p)),
          width: 2.2,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color: previewColor.withAlpha(0.95), dashLength: 8 }),
        },
      }));
    }
    if (nearClose && points.length >= 3) {
      entities.push(viewer.entities.add({
        polyline: {
          positions: [points[points.length - 1], points[0]].map(p => latLngToCartesian(p)),
          width: 2.4,
          clampToGround: true,
          material: ZONE_CLOSE_COLOR,
        },
      }));
    }
    points.forEach((p, i) => entities.push(viewer.entities.add({
      position: latLngToCartesian(p),
      point: {
        pixelSize: i === 0 ? (nearClose ? 16 : 12) : 10,
        color: i === 0 && nearClose ? Cesium.Color.WHITE.withAlpha(0.92) : previewColor,
        outlineColor: i === 0 && nearClose ? ZONE_CLOSE_COLOR : Cesium.Color.WHITE.withAlpha(0.9),
        outlineWidth: i === 0 && nearClose ? 3 : 1,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    })));
    if (hoverPoint && points.length > 0 && !nearClose) {
      entities.push(viewer.entities.add({
        position: latLngToCartesian(hoverPoint),
        point: {
          pixelSize: 11,
          color: Cesium.Color.WHITE.withAlpha(0.9),
          outlineColor: previewColor,
          outlineWidth: 3,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }));
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, active, points, hoverPoint, nearClose]);

  useEffect(() => {
    if (!viewer || !active || !nearClose || !points[0]) return undefined;
    const startedAt = performance.now();
    const indicator = viewer.entities.add({
      position: latLngToCartesian(points[0]),
      point: {
        pixelSize: new Cesium.CallbackProperty(() => 20 + Math.sin((performance.now() - startedAt) / 150) * 3, false),
        color: ZONE_CLOSE_COLOR.withAlpha(0.12),
        outlineColor: ZONE_CLOSE_COLOR,
        outlineWidth: 2,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    return () => removeCesiumEntities(viewer, [indicator]);
  }, [viewer, active, nearClose, points]);

  const labelItems = visible && showLabels ? zones.filter(z => isFillableBoundary(z.coordinates)).map(z => ({
    id: z.id,
    anchor: filledPolygonCentroid(z.coordinates),
    label: (z.properties.name || z.id.replace("zone-", "ZONE-"))
      + (zoneKindOf(z) === ZONE_KIND.GROUND_START ? " (START ZONE)" : ""),
    className: "cesium-zone-label",
  })) : [];

  const canClose = isFillableBoundary(points);

  return (
    <>
      <CesiumLabelOverlay viewer={viewer} items={labelItems} />
      {active && (
        <div className="zone-draw-controls" onPointerDown={event => event.stopPropagation()}>
          <div className="zone-draw-controls__status">
            <span>{ZONE_KIND_LABELS[activeKind]?.toUpperCase() ?? "ZONE"}</span>
            <strong>{nearClose ? "MERGE READY" : `${points.length} ${points.length === 1 ? "POINT" : "POINTS"}`}</strong>
          </div>
          <button type="button" onClick={undoLastPoint} disabled={points.length === 0} title="Undo last point (Backspace)">
            Undo
          </button>
          <button type="button" className="zone-draw-controls__close" onClick={() => finish()} disabled={!canClose} title="Close zone (Enter)">
            Close Zone
          </button>
          <button type="button" className="zone-draw-controls__cancel" onClick={onCancel} title="Cancel drawing (Esc)">
            Cancel
          </button>
        </div>
      )}
    </>
  );
}
