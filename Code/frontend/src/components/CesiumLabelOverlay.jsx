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

// Collision declutter — every consumer of this component (GcsLayer,
// TargetLayer, MeasureLayer, ...) plots plain absolute-positioned DOM
// labels with NO built-in collision avoidance (unlike Cesium's own
// billboard/label entities, which have an opt-in clustering feature this
// custom DOM overlay never had access to). Zoomed out far enough that
// several anchors (e.g. GCS stations a few km apart) project close together
// on screen, their labels stacked into an unreadable pile — reported as
// "GCS icons and staging labels are a mess" on a fleet with 10 GCS stations
// packed into one country-sized view. Approximate, not pixel-perfect (a
// fixed per-character width estimate, not a real getBoundingClientRect()
// measurement) — this runs on EVERY scene.postRender, so avoiding a forced
// synchronous layout reflow per label per frame matters far more than
// getting the box within a pixel or two; "don't stack labels on top of each
// other" doesn't need pixel precision to look right.
const ESTIMATED_LABEL_HEIGHT_PX = 18;
const ESTIMATED_CHAR_WIDTH_PX = 6.2;

function estimatedLabelBox(win, label) {
  const width = Math.max(30, label.length * ESTIMATED_CHAR_WIDTH_PX + 10);
  const height = ESTIMATED_LABEL_HEIGHT_PX;
  // Every .cesium-*-label variant's CSS transform anchors roughly AT the
  // point (some offset a few px to the side, some centered) — a box
  // centered on win with modest padding approximates all of them well
  // enough for "does this collide with that" without needing to duplicate
  // each variant's exact transform here.
  return { x0: win.x - width / 2, y0: win.y - height / 2, x1: win.x + width / 2, y1: win.y + height / 2 };
}

function boxesOverlap(a, b) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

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
      // Declutter pass state — see estimatedLabelBox's header comment.
      // Earlier items in this frame's array win a contested spot; a later
      // item whose estimated box overlaps an already-placed one is hidden
      // rather than drawn on top of it. Array order is each layer's own
      // prop order (e.g. GcsLayer's `stations`), not re-sorted by priority
      // here — stable enough in practice (the same station keeps winning
      // frame to frame unless the underlying list order itself changes).
      const placedBoxes = [];
      itemsRef.current.forEach(({ id, anchor, label }) => {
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
        const box = estimatedLabelBox(win, label);
        if (placedBoxes.some(placed => boxesOverlap(box, placed))) {
          el.style.display = "none";
          return;
        }
        placedBoxes.push(box);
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
