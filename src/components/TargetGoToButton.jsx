// components/TargetGoToButton.jsx
// Bir Hedef'e TIKLANINCA (artık hover DEĞİL — bkz. MapLasso.jsx'in dosya başı
// yorumu, hover sürekli fare-konumu izleme + eşik civarında titreme
// sorunluydu) VE seçili bir sürü varken beliren "Hedefe Git" butonu — sürüyü
// o hedefin koordinatına göndermenin keşfedilebilir yolu. Aynı tıklama detay
// panelini de açar (bkz. useLeftClickTool.js#handleEntityClick), ikisi
// birbirini engellemez. CesiumLabelOverlay.jsx'teki AYNI scene.postRender
// senkronizasyon deseniyle ekran konumu her karede güncellenir.

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, groundElevationMeters, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import Icon from "./icons/Icon.jsx";

export default function TargetGoToButton({
  viewer,
  targets,
  hoveredTargetId,
  hasSelection,
  commandEnabled = true,
  unavailableReason = "Backend connection unavailable",
  onGoTo,
}) {
  const elRef = useRef(null);
  const [sending, setSending] = useState(false);
  const target = hasSelection && hoveredTargetId != null
    ? targets.find(t => t.id === hoveredTargetId) ?? null
    : null;

  useEffect(() => {
    if (!viewer || !target) return;
    const update = () => {
      const el = elRef.current;
      if (!el) return;
      // CesiumLabelOverlay.jsx'teki AYNI düzeltme: height:0 (deniz seviyesi)
      // ile projekte etmek, eğik kamerada gerçek arazi yüzeyine yapışık
      // (CLAMP_TO_GROUND) render edilen noktadan yatay olarak kaymış bir
      // ekran konumu üretiyordu — buton hedefin GÖRÜNDÜĞÜ yerden uzakta
      // beliriyordu. Anchor'ı gerçek arazi yüksekliğinde projekte etmek bu
      // kaymayı giderir.
      const targetHeight = groundElevationMeters(viewer, target.coordinates) ?? 0;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(target.coordinates, targetHeight));
      if (!win) { el.style.display = "none"; return; }
      el.style.display = "flex";
      el.style.left = `${win.x}px`;
      el.style.top = `${win.y}px`;
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    return () => safeViewerCleanup(viewer, () => viewer.scene.postRender.removeEventListener(update));
  }, [viewer, target]);

  if (!target) return null;

  return (
    <button
      ref={elRef}
      className="target-goto-btn"
      onMouseDown={e => e.stopPropagation()} // haritanın sol-tık pan/seçim mantığıyla çakışmasın
      onClick={async () => {
        setSending(true);
        try { await onGoTo(target.coordinates); }
        finally { setSending(false); }
      }}
      disabled={!commandEnabled || sending}
      title={commandEnabled ? "Send selected aircraft to this target" : unavailableReason}
    >
      <Icon name="target" size={14}/> {sending ? "Awaiting ACK" : commandEnabled ? "Go to Target" : "Command Link Offline"}
    </button>
  );
}
