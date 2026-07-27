// components/CesiumLabelOverlay.jsx
// Cesium entity'lerinin üzerine kalıcı metin etiketi basmanın (Leaflet'teki
// <Tooltip permanent> karşılığı) dogrudan bir yolu yok — bunun yerine mutlak
// konumlu DOM <div>'ler tutuyor ve viewer'ın kendi render döngüsüne
// (scene.postRender) senkronize ederek ekran konumunu güncelliyoruz.
// TargetLayer ve MeasureLayer ikisi de bunu paylaşır.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, groundElevationMeters } from "../engine/cesiumInteraction.js";

// items: [{ id, anchor:[lat,lng], label, className }]
export default function CesiumLabelOverlay({ viewer, items }) {
  const elRefs = useRef(new Map());
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    if (!viewer) return;
    const update = () => {
      itemsRef.current.forEach(({ id, anchor }) => {
        const el = elRefs.current.get(id);
        if (!el) return;
        // anchor'ı height:0 (deniz seviyesi) ile projekte etmek, altındaki
        // şekil artık gerçek arazi yüzeyine yapışık (bkz. ZoneDrawLayer.jsx'in
        // CLAMP_TO_GROUND yorumu) olduğundan eğik kamerada paralaks kayması
        // yaratıyordu — etiket şeklin GERÇEK göründüğü yerden yatay olarak
        // kayık duruyordu ("ortadaki kutular yanlış yerde" şikâyeti). Anchor'ı
        // da aynı arazi yüksekliğinde projekte etmek bu kaymayı giderir.
        const anchorHeight = groundElevationMeters(viewer, anchor) ?? 0;
        const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(anchor, anchorHeight));
        if (!win) { el.style.display = "none"; return; }
        el.style.display = "block";
        el.style.left = `${win.x}px`;
        el.style.top = `${win.y}px`;
      });
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    // Destroy edilmiş viewer'da .scene erişimi fırlatır (bkz. useCameraTiltControl.js
    // cleanup'ındaki aynı koruma) — dinleyiciler viewer'la birlikte zaten öldü.
    return () => { if (!viewer.isDestroyed()) viewer.scene.postRender.removeEventListener(update); };
  }, [viewer]);

  return (
    <div className="cesium-label-layer">
      {items.map(({ id, label, className }) => (
        <div
          key={id}
          ref={(el) => { if (el) elRefs.current.set(id, el); else elRefs.current.delete(id); }}
          className={`cesium-label ${className || ""}`}
        >
          {label}
        </div>
      ))}
    </div>
  );
}
