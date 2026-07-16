// components/RouteSendButton.jsx
// TargetGoToButton.jsx ile AYNI kanıtlanmış desen (gerçek <button> DOM elemanı,
// viewer.scene.postRender ile senkronize ekran konumu) — RouteDrawLayer.jsx'in
// CesiumLabelOverlay üzerinden (salt-okunur etiket div'ini tıklanabilir yapmaya
// çalışarak) kurduğu ilk deneme güvenilir çalışmadı, bu yüzden ayrı bir
// bileşene taşındı. Seçim YOKKEN çizilip SADECE kaydedilmiş (henüz hiçbir
// İHA'ya gönderilmemiş) rotanın SON noktasında beliren "Rotayı Gönder" butonu
// (bkz. useRouteTool.js#pendingSendRouteId/confirmPendingSend).

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, groundElevationMeters } from "../engine/cesiumInteraction.js";
import Icon from "./icons/Icon.jsx";

export default function RouteSendButton({ viewer, routes, pendingRouteId, onConfirmSend }) {
  const elRef = useRef(null);
  const route = pendingRouteId != null ? routes.find(r => r.id === pendingRouteId) ?? null : null;
  const endpoint = route ? route.coordinates[route.coordinates.length - 1] : null;

  useEffect(() => {
    if (!viewer || !endpoint) return;
    const update = () => {
      const el = elRef.current;
      if (!el) return;
      // bkz. TargetGoToButton.jsx'teki AYNI düzeltme — gerçek arazi
      // yüksekliğinde projekte etmek eğik kamerada yatay kaymayı önler.
      const endpointHeight = groundElevationMeters(viewer, endpoint) ?? 0;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(endpoint, endpointHeight));
      if (!win) { el.style.display = "none"; return; }
      el.style.display = "flex";
      el.style.left = `${win.x}px`;
      el.style.top = `${win.y}px`;
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    return () => { if (!viewer.isDestroyed()) viewer.scene.postRender.removeEventListener(update); };
  }, [viewer, endpoint]);

  if (!route) return null;

  return (
    <button
      ref={elRef}
      className="target-goto-btn"
      onMouseDown={e => e.stopPropagation()} // haritanın sol-tık pan/seçim mantığıyla çakışmasın
      onClick={onConfirmSend}
      title="Send selected aircraft along this route"
    >
      <Icon name="plane-send" size={14}/> Send Route
    </button>
  );
}
