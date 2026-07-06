// hooks/useBlackboxReport.js
// Kara kutu raporunun açılması (engine'in blackboxRef'inden bir anlık görüntü
// alıp özetleme) ve JSON olarak indirilmesi.

import { useState } from "react";

export function useBlackboxReport({ engine }) {
  const [show, setShow] = useState(false);
  const [log, setLog] = useState(null);

  const open = () => {
    const bb = engine.blackboxRef.current;
    setLog({
      startTime: bb.startTime,
      records:   bb.records,
      alerts:    bb.alerts,
      aircraftSummary: Object.values(bb.aircraftStats).map(s => ({
        ...s, avgSpeed: s.ticks > 0 ? Math.round(s.speedSum / s.ticks) : 0,
      })),
    });
    setShow(true);
  };

  const close = () => setShow(false);

  const download = () => {
    if (!log) return;
    const exportPayload = {
      exportedAt: new Date().toISOString(),
      aircraftCount: log.aircraftSummary.length,
      ...log,
    };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(exportPayload, null, 2)], { type: "application/json" })
    );
    a.download = `gcs-blackbox-${Date.now()}.json`;
    a.click();
  };

  return { show, log, open, close, download };
}
