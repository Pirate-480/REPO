// components/RouteGoToButton.jsx
// Kaydedilmiş HERHANGİ bir rotaya TIKLANINCA (TargetGoToButton/MarkerGoToButton
// ile AYNI tıklama-tabanlı desen, bkz. useLeftClickTool.js#handleEntityClick)
// VE seçili bir sürü varken beliren "Rotayı Git" butonu — seçili İHA'ları o
// rotanın TÜM waypoint'lerini takip ederek göndermenin keşfedilebilir yolu.
// RouteSendButton.jsx'ten FARKI: o SADECE yeni çizilmiş, henüz hiçbir İHA'ya
// gönderilmemiş TEK bir rotanın ucunda belirir; bu ise KAYDEDİLMİŞ HERHANGİ
// bir rotaya (yeni ya da eski, gönderilmiş ya da bekleyen) tıklanınca çalışır.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, groundElevationMeters } from "../engine/cesiumInteraction.js";
import Icon from "./icons/Icon.jsx";

export default function RouteGoToButton({ viewer, routes, activeRouteId, hasSelection, onGoTo }) {
  const elRef = useRef(null);
  const route = hasSelection && activeRouteId != null
    ? routes.find(r => r.id === activeRouteId) ?? null
    : null;
  const anchor = route ? route.coordinates[0] : null;

  useEffect(() => {
    if (!viewer || !anchor) return;
    const update = () => {
      const el = elRef.current;
      if (!el) return;
      // bkz. TargetGoToButton.jsx'teki AYNI düzeltme — gerçek arazi
      // yüksekliğinde projekte etmek eğik kamerada yatay kaymayı önler.
      const anchorHeight = groundElevationMeters(viewer, anchor) ?? 0;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(anchor, anchorHeight));
      if (!win) { el.style.display = "none"; return; }
      el.style.display = "flex";
      el.style.left = `${win.x}px`;
      el.style.top = `${win.y}px`;
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    return () => { if (!viewer.isDestroyed()) viewer.scene.postRender.removeEventListener(update); };
  }, [viewer, anchor]);

  if (!route) return null;

  return (
    <button
      ref={elRef}
      className="target-goto-btn"
      onMouseDown={e => e.stopPropagation()} // haritanın sol-tık pan/seçim mantığıyla çakışmasın
      onClick={() => onGoTo(route.coordinates)}
      title="Send selected aircraft along this route"
    >
      <Icon name="plane-send" size={14}/> Go to Route
    </button>
  );
}
