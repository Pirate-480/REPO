// components/DivePredictionLayer.jsx
// Seçili uçak(lar) için "şimdi 25° ile dalışa geçseydi nereye/ne zaman
// çarparlardı" tahminini haritada gösteren OPSİYONEL katman (bkz.
// engine/divePrediction.js'in saf hesaplaması) — FormationBar'daki "Dalış
// Tahmini" butonuyla açılıp kapanır (enabled prop).
//
// AircraftLayer ile AYNI imperatif desen: React hiçbir zaman N tane <Entity>
// reconcile etmez, engine.subscribe ile her tick'te ilgili entity'lerin
// position/polyline/label'ı DOĞRUDAN mutasyona uğratılır. Entity API (raw
// BillboardCollection değil) tercih edildi çünkü kapsam SADECE seçili
// uçaklarla sınırlı (bkz. FormationBar sorusu) — yüzlerce değil, en fazla
// birkaç düzine entity, TargetLayer.jsx'teki gibi viewer.entities.add yeterli.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { computeDivePoint } from "../engine/divePrediction.js";
import { latLngToCartesian, aircraftDisplayHeight } from "../engine/cesiumInteraction.js";

const DIVE_COLOR = Cesium.Color.fromCssColorString("#ff2e88");

function formatLabel(dive) {
  const km = (dive.horizontalDistanceM / 1000).toFixed(dive.horizontalDistanceM < 10000 ? 1 : 0);
  const eta = Math.round(dive.etaSeconds);
  const etaText = eta >= 60 ? `${Math.floor(eta / 60)}m ${eta % 60}s` : `${eta}s`;
  return `⤵ ${km} km · ${etaText}`;
}

export default function DivePredictionLayer({ viewer, engine, selection, enabled }) {
  const entitiesByIdRef = useRef(new Map()); // aircraftId -> Cesium.Entity

  useEffect(() => {
    if (!viewer) return;

    const removeEntity = (id) => {
      const entity = entitiesByIdRef.current.get(id);
      if (!entity) return;
      // Destroy edilmiş viewer'da .entities erişimi fırlatır (unmount cleanup
      // buradan da geçer — bkz. useCameraTiltControl.js'teki aynı koruma).
      if (!viewer.isDestroyed()) viewer.entities.remove(entity);
      entitiesByIdRef.current.delete(id);
    };
    const clearAll = () => {
      Array.from(entitiesByIdRef.current.keys()).forEach(removeEntity);
    };

    if (!enabled) { clearAll(); return; }

    const applyFrame = () => {
      const selected = selection.selectedRef.current;
      const stillActiveIds = new Set();

      for (const ac of engine.acRef.current) {
        if (!ac || !selected.has(ac.id)) continue;
        const dive = computeDivePoint(ac);
        if (!dive) continue;
        stillActiveIds.add(ac.id);

        const fromPos = latLngToCartesian(ac.currentCoords, aircraftDisplayHeight(ac));
        const toPos = latLngToCartesian(dive.point);
        const labelText = formatLabel(dive);

        let entity = entitiesByIdRef.current.get(ac.id);
        if (!entity) {
          entity = viewer.entities.add({
            id: `divepredict-${ac.id}`,
            position: toPos,
            point: {
              pixelSize: 12,
              color: DIVE_COLOR.withAlpha(0.85),
              outlineColor: DIVE_COLOR,
              outlineWidth: 2,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
            label: {
              text: labelText,
              font: "600 12px sans-serif",
              fillColor: Cesium.Color.WHITE,
              showBackground: true,
              backgroundColor: DIVE_COLOR.withAlpha(0.85),
              backgroundPadding: new Cesium.Cartesian2(6, 3),
              pixelOffset: new Cesium.Cartesian2(0, -18),
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
            polyline: {
              positions: [fromPos, toPos],
              width: 1.5,
              material: new Cesium.PolylineDashMaterialProperty({ color: DIVE_COLOR.withAlpha(0.7), dashLength: 10 }),
            },
          });
          entitiesByIdRef.current.set(ac.id, entity);
        } else {
          entity.position = toPos;
          entity.label.text = labelText;
          entity.polyline.positions = [fromPos, toPos];
        }
      }

      // Artık seçili olmayan/tahmin üretemeyen (örn. hız eşiğin altına düşen) uçakların entity'sini kaldır.
      Array.from(entitiesByIdRef.current.keys()).forEach(id => {
        if (!stillActiveIds.has(id)) removeEntity(id);
      });
    };

    const unsub = engine.subscribe(applyFrame);
    applyFrame();
    return () => { unsub(); clearAll(); };
  }, [viewer, engine, selection, enabled]);

  return null;
}
