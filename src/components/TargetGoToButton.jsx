// components/TargetGoToButton.jsx
// Fare bir Hedef'in üzerine gelince (hover) VE seçili bir sürü varken beliren
// "Hedefe Git" butonu — sürüyü o hedefin koordinatına göndermenin keşfedilebilir
// yolu (bkz. MapLasso.jsx'in dosya başı yorumu — eskiden bu sessizce tıklamada
// oluyordu, artık tıklama HER ZAMAN detay panelini açıyor, gönderme SADECE
// buradan). CesiumLabelOverlay.jsx'teki AYNI scene.postRender senkronizasyon
// deseniyle ekran konumu her karede güncellenir.

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import Icon from "./icons/Icon.jsx";

export default function TargetGoToButton({
  viewer,
  targets,
  hoveredTargetId,
  hasSelection,
  commandEnabled = false,
  unavailableReason = "MAVLink command link unavailable",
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
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(target.coordinates));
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
