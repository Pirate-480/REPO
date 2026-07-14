// hooks/useThrottledSnapshot.js
// Motorun sürekli mutasyona uğrayan acRef'ini (ve missionsRef'ini),
// SidePanel/FormationBar/CameraFeed gibi 30fps'e ihtiyacı olmayan tüketiciler
// için ~5Hz'lik bir React state'e köprüler. Seçim burada anlık olarak
// birleştirilir (ac.selected) — böylece bu snapshot'ı tüketen tüm alt
// bileşenler (SidePanel, UnitDetailsPanel) hiçbir değişiklik yapmadan eskisi
// gibi `ac.selected` okuyabilir. Görevler ARTIK burada özetlenmiyor —
// `engine.missionsRef` zaten backend'in hesapladığı hazır (progress/etaSeconds/
// status) bir dizi (bkz. useHybridEngine.js#derivedMissionsRef), olduğu gibi geçilir.

import { useEffect, useReducer, useRef } from "react";

function mergeSelected(list, selectedSet) {
  return list.map(ac => ({ ...ac, selected: selectedSet.has(ac.id) }));
}

function buildSnapshot(engine, selection) {
  const acs = mergeSelected(engine.acRef.current, selection.selectedRef.current);
  return { acs, missions: engine.missionsRef.current };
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
