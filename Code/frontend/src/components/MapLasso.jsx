// components/MapLasso.jsx — fare şemasının tek montaj noktası, gerçek mantık
// iki bağımsız hook'a ayrıldı (her ikisi de kendi ScreenSpaceEventHandler'ını
// kurar/söker):
//   • usePointerActions.js — moddan bağımsız: sağ tık (entity-aware menü/
//     iptal), orta tık (tek: hedefe gönder / çift: eylem menüsü / basılı-
//     sürükle: harita KAYDIRMA), hedef hover tespiti.
//   • useLeftClickTool.js  — mode==="SELECT"/"NORMAL"'a göre sol tık: seçim/
//     box-select veya sadece tıklama (DRAW_* modlarında hiç kurulmaz).
//
// SOL TIK HİÇBİR MODDA HARİTAYI KAYDIRMAZ — panlamanın tek yolu orta tık
// basılı sürükleme (bkz. usePointerActions.js). Hedefe tıklamak HER ZAMAN
// (seçim olsun olmasın) detay panelini açar — sürüyü hedefe gönderme eylemi
// artık sessiz bir tık yan etkisi DEĞİL, keşfedilebilir bir eylem: fare
// hedefin üzerine gelince (hover) ve seçili bir sürü varken beliren
// "Hedefe Git" butonu (bkz. TargetGoToButton.jsx, usePointerActions'ın
// sürdüğü onTargetHoverRef).

import { usePointerActions } from "../hooks/usePointerActions.js";
import { useLeftClickTool } from "../hooks/useLeftClickTool.js";

export default function MapLasso({
  viewer, onTargetRef, onBoxSelectRef, onAircraftClickRef, onClusterClickRef, onAirportClickRef, onSelectTargetRef,
  onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef, onSelectGcsRef, onMeasurementContextRef,
  onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, onMarkerHoverRef, onShapeHoverRef,
  acRef, targets = [], markers = [], zones = [], routes = [],
  setGcsClass, mode = "NORMAL", editHandleActivityRef = null, pinpointActiveRef = null,
}) {
  usePointerActions({
    viewer, onTargetRef, onSelectTargetRef, onMeasurementContextRef,
    onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, onMarkerHoverRef, onShapeHoverRef, targets, markers, setGcsClass,
    editHandleActivityRef, pinpointActiveRef,
  });

  useLeftClickTool({
    viewer, mode, onBoxSelectRef, onAircraftClickRef, onClusterClickRef, onAirportClickRef, onSelectTargetRef,
    onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef, onSelectGcsRef, acRef, targets, zones, routes,
    setGcsClass, pinpointActiveRef,
  });

  return null;
}
