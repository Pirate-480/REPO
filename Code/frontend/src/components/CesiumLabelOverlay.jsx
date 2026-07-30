// components/CesiumLabelOverlay.jsx
// Cesium entity'lerinin üzerine kalıcı metin etiketi basmanın (Leaflet'teki
// <Tooltip permanent> karşılığı) dogrudan bir yolu yok — bunun yerine mutlak
// konumlu DOM <div>'ler tutuyor ve viewer'ın kendi render döngüsüne
// (scene.postRender) senkronize ederek ekran konumunu güncelliyoruz.
// TargetLayer ve MeasureLayer ikisi de bunu paylaşır.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, groundRenderHeightMeters, safeViewerCleanup } from "../engine/cesiumInteraction.js";

// groundRenderHeightMeters samples whatever terrain LOD happens to be
// resident THIS frame (scene.globe.getHeight) — as finer tiles stream in
// during a zoom, that sampled height changes rapidly frame to frame, and
// since this runs on every scene.postRender, the label's projected window.y
// jumped/jittered right along with it ("labels flickering when zooming").
// Re-sampling height only on this cadence (while (x,y) below still tracks
// the camera every frame, so panning/zooming itself stays smooth) trades a
// bounded lag in vertical settle time for eliminating the per-frame jitter.
const HEIGHT_RESAMPLE_THROTTLE_MS = 150;

// items: [{ id, anchor:[lat,lng], label, className }]
export default function CesiumLabelOverlay({ viewer, items }) {
  const elRefs = useRef(new Map());
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const heightCacheRef = useRef(new Map()); // id -> { height, sampledAt }

  useEffect(() => {
    if (!viewer) return;
    const update = () => {
      const now = performance.now();
      const heightCache = heightCacheRef.current;
      const liveIds = new Set();
      itemsRef.current.forEach(({ id, anchor }) => {
        liveIds.add(id);
        const el = elRefs.current.get(id);
        if (!el) return;
        // anchor'ı height:0 (deniz seviyesi) ile projekte etmek, altındaki
        // şekil artık gerçek arazi yüzeyine yapışık (bkz. ZoneDrawLayer.jsx'in
        // CLAMP_TO_GROUND yorumu) olduğundan eğik kamerada paralaks kayması
        // yaratıyordu — etiket şeklin GERÇEK göründüğü yerden yatay olarak
        // kayık duruyordu ("ortadaki kutular yanlış yerde" şikâyeti). Anchor'ı
        // da aynı arazi yüksekliğinde projekte etmek bu kaymayı giderir.
        let cached = heightCache.get(id);
        if (!cached || now - cached.sampledAt >= HEIGHT_RESAMPLE_THROTTLE_MS) {
          cached = { height: groundRenderHeightMeters(viewer, anchor) ?? 0, sampledAt: now };
          heightCache.set(id, cached);
        }
        const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(anchor, cached.height));
        if (!win) { el.style.display = "none"; return; }
        el.style.display = "block";
        el.style.left = `${win.x}px`;
        el.style.top = `${win.y}px`;
      });
      // Bounds the cache to whatever's currently rendered — a label removed
      // (drawing deleted, layer hidden) must not leave its entry behind
      // forever across a long session of adding/removing many drawings.
      for (const cachedId of heightCache.keys()) {
        if (!liveIds.has(cachedId)) heightCache.delete(cachedId);
      }
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    return () => safeViewerCleanup(viewer, () => viewer.scene.postRender.removeEventListener(update));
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
