// hooks/useOrbitTool.js
// "Çember At" aracı: orta çift-tık menüsündeki "Orbit Here" ile başlar —
// menünün açıldığı nokta (contextMenu.latlng) doğrudan çemberin MERKEZİ olur,
// kullanıcının haritada tıklayacağı BİR sonraki nokta ise kenar noktası
// (yarıçapı belirler). "DRAW_*" araçlarından farklı olarak drawingStore'a
// hiçbir şey KAYDETMEZ — bu kalıcı bir şekil değil, anlık bir komuttur
// (bkz. useSimulationEngine.js#sendOrbit / useHybridEngine.js#sendOrbit).

import { useEffect, useState } from "react";
import { haversineMeters } from "../engine/geometry.js";

const MODE = "ORBIT_PICK_RADIUS";

export function useOrbitTool({ interactionMode, setInteractionMode, engine, selection, formationRef, notify }) {
  const [center, setCenter] = useState(null);

  // Başka bir araç aktive olduğunda ya da sağ-tıkla iptal edildiğinde
  // (interactionMode bizim modumuzdan başka bir şeye geçtiğinde) bekleyen
  // merkezi temizle — aksi halde bir sonraki "Çember At" çağrısı eski
  // merkezle karışabilirdi.
  useEffect(() => {
    if (interactionMode !== MODE) setCenter(null);
  }, [interactionMode]);

  const start = (latlng) => {
    if (selection.selectedRef.current.size === 0) {
      notify("Select aircraft first, then choose \"Orbit Here\".");
      return;
    }
    setCenter(latlng);
    setInteractionMode(MODE);
  };

  const onFinish = (edgePoint) => {
    if (!center) return;
    if (selection.selectedRef.current.size === 0) {
      notify("Selection was lost — orbit canceled.");
      setInteractionMode("NORMAL");
      return;
    }
    const radiusMeters = haversineMeters(center, edgePoint);
    if (radiusMeters < 1) { setInteractionMode("NORMAL"); return; } // aynı noktaya tıklandı, anlamsız yarıçap
    engine.sendOrbit(center, radiusMeters, edgePoint, selection.selectedRef.current, formationRef.current);
    selection.clearSelection();
    setInteractionMode("NORMAL");
  };

  const onCancel = () => setInteractionMode("NORMAL");

  return {
    active: interactionMode === MODE,
    center,
    start,
    onFinish,
    onCancel,
  };
}
