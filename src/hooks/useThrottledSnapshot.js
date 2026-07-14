// hooks/useThrottledSnapshot.js
// Motorun 33ms'de bir mutasyona uğrayan acRef'ini (ve missionsRef'ini),
// SidePanel/FormationBar/CameraFeed gibi 30fps'e ihtiyacı olmayan tüketiciler
// için ~5Hz'lik bir React state'e köprüler. Seçim burada anlık olarak
// birleştirilir (ac.selected) — böylece bu snapshot'ı tüketen tüm alt
// bileşenler (SidePanel, UnitDetailsPanel) hiçbir değişiklik yapmadan eskisi
// gibi `ac.selected` okuyabilir. Görevler de aynı anda özetlenip döndürülür.

import { useEffect, useReducer, useRef } from "react";
import { summarizeMissions } from "../engine/telemetryConstants.js";

function mergeSelected(list, selectedSet) {
  return list.map(ac => ({ ...ac, selected: selectedSet.has(ac.id) }));
}

function buildSnapshot(engine, selection) {
  const acs = mergeSelected(engine.acRef.current, selection.selectedRef.current);
  const missions = summarizeMissions(engine.missionsRef.current, engine.acRef.current);
  return { acs, missions };
}

export function useThrottledSnapshot(engine, selection, intervalMs = 200) {
  const [, forceTick] = useReducer(x => x + 1, 0);
  const snapshotRef = useRef(buildSnapshot(engine, selection));

  useEffect(() => {
    let pending = false;
    let timer = null;

    const unsub = engine.subscribe(() => {
      if (pending) return;
      pending = true;
      timer = setTimeout(() => {
        pending = false;
        snapshotRef.current = buildSnapshot(engine, selection);
        forceTick();
      }, intervalMs);
    });

    return () => { unsub(); clearTimeout(timer); };
  }, [engine, selection, intervalMs]);

  return snapshotRef.current;
}
