// components/MapLasso.jsx — fare şemasının tek montaj noktası, gerçek mantık
// iki bağımsız hook'a ayrıldı (her ikisi de kendi ScreenSpaceEventHandler'ını
// kurar/söker):
//   • usePointerActions.js — moddan bağımsız: sağ tık (entity-aware menü/
//     iptal), orta tık (tek: hedefe gönder / çift: eylem menüsü / basılı-
//     sürükle: harita KAYDIRMA).
//   • useLeftClickTool.js  — mode==="SELECT"/"NORMAL"'a göre sol tık: seçim/
//     box-select veya sadece tıklama (DRAW_* modlarında hiç kurulmaz); hedef/
//     yer işareti tıklaması Go-to butonlarını da tetikler (bkz. dosya başı
//     notu — hover DEĞİL tıklama tabanlı).
//
// SOL TIK HİÇBİR MODDA HARİTAYI KAYDIRMAZ — panlamanın tek yolu orta tık
// basılı sürükleme (bkz. usePointerActions.js). Hedefe/yer işaretine tıklamak
// HER ZAMAN (seçim olsun olmasın) o türün paneli/Go-to butonunu açar —
// sürüyü hedefe gönderme eylemi artık sessiz bir tık yan etkisi DEĞİL,
// keşfedilebilir bir eylem: tıklanan hedef/işaret VE seçili bir sürü varken
// beliren "Hedefe Git" butonu (bkz. TargetGoToButton.jsx/MarkerGoToButton.jsx,
// useLeftClickTool'un sürdüğü onTargetGoToClickRef/onMarkerGoToClickRef).

import { usePointerActions } from "../hooks/usePointerActions.js";
import { useLeftClickTool } from "../hooks/useLeftClickTool.js";

export default function MapLasso({
  viewer, onTargetRef, onBoxSelectRef, onAircraftClickRef, onAirportClickRef, onSelectTargetRef,
  onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef, onMeasurementContextRef,
  onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef,
  onMarkerGoToClickRef, onRouteGoToClickRef, onClearGoToRef,
  acRef, targets = [], zones = [], routes = [],
  setGcsClass, mode = "NORMAL", editHandleActivityRef = null, pinpointActiveRef = null,
}) {
  usePointerActions({
    viewer, onTargetRef, onSelectTargetRef, onMeasurementContextRef,
    onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, targets, setGcsClass,
    editHandleActivityRef, pinpointActiveRef,
  });

  useLeftClickTool({
    viewer, mode, onBoxSelectRef, onAircraftClickRef, onAirportClickRef, onSelectTargetRef,
    onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef,
    onMarkerGoToClickRef, onRouteGoToClickRef, onClearGoToRef,
    acRef, targets, zones, routes,
    setGcsClass, pinpointActiveRef,
  });

  return null;
}
