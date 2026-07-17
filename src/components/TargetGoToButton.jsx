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
  markers = [],
  hoveredTargetId,
  hoveredMarkerId = null,
  hasSelection,
  commandEnabled = false,
  unavailableReason = "MAVLink command link unavailable",
  onFocus,
  onCommand,
}) {
  const elRef = useRef(null);
  const [sending, setSending] = useState(false);
  const target = hoveredTargetId != null
    ? targets.find(t => t.id === hoveredTargetId) ?? null
    : hoveredMarkerId != null
      ? markers.find(marker => marker.id === hoveredMarkerId) ?? null
      : null;
  const label = hoveredMarkerId != null ? "marker" : "target";
  const labelText = `${label[0].toUpperCase()}${label.slice(1)}`;
  const titleLabel = target?.properties?.label || target?.properties?.name || labelText;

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

  const disabled = hasSelection && (!commandEnabled || !onCommand || sending);
  const buttonLabel = hasSelection
    ? sending ? "Awaiting ACK" : commandEnabled ? `Go to ${labelText}` : "Command Link Offline"
    : `Show ${labelText}`;
  const buttonTitle = hasSelection
    ? commandEnabled ? `Send selected aircraft to ${titleLabel}` : unavailableReason
    : `Focus the camera on ${titleLabel}`;

  return (
    <button
      ref={elRef}
      className="target-goto-btn"
      onMouseDown={e => e.stopPropagation()} // haritanın sol-tık pan/seçim mantığıyla çakışmasın
      onClick={async () => {
        if (disabled) return;
        if (hasSelection && onCommand) {
          setSending(true);
          try { await onCommand(target.coordinates); }
          finally { setSending(false); }
          return;
        }
        onFocus?.(target.coordinates);
      }}
      disabled={disabled}
      title={buttonTitle}
    >
      <Icon name={hasSelection ? "plane-send" : hoveredMarkerId != null ? "marker-pin" : "locate"} size={14}/> {buttonLabel}
    </button>
  );
}
