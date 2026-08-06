// hooks/useThrottledSnapshot.js
// Motorun 33ms'de bir mutasyona uğrayan acRef'ini (ve missionsRef'ini),
// SidePanel/FormationBar/CameraFeed gibi 30fps'e ihtiyacı olmayan tüketiciler
// için ~5Hz'lik bir React state'e köprüler. Seçim burada anlık olarak
// birleştirilir (ac.selected) — böylece bu snapshot'ı tüketen tüm alt
// bileşenler (SidePanel, UnitDetailsPanel) hiçbir değişiklik yapmadan eskisi
// gibi `ac.selected` okuyabilir. Görevler de aynı anda özetlenip döndürülür.

import { useEffect, useReducer, useRef } from "react";
import { summarizeMissions } from "../engine/missionSummary.js";
import { UI_CONFIG } from "../config/index.js";

// Mutates `.selected` directly onto the engine's own aircraft objects
// instead of allocating a fresh wrapper object per aircraft, every tick,
// for as long as telemetry streams (a real fleet runs hundreds of aircraft;
// this ran 5x/second for the whole session — the single biggest source of
// needless re-renders cascading through MapWindow.jsx/SidePanel.jsx, per the
// perf investigation this responds to). This is NOT a new pattern:
// hooks/useSelection.js's applySelection ALREADY does exactly this in place
// on the SAME engine.acRef objects the instant selection actually changes
// (see its own header comment on why that's safe — telemetryReconciler.js
// mutates aircraft objects in place across ticks for a given id, never
// replacing them) — this just stops needlessly re-deriving and re-copying
// what useSelection already stamped on, into a brand-new object, on every
// single throttled tick regardless of whether selection changed at all.
function mergeSelected(list, selectedSet) {
  for (const ac of list) ac.selected = selectedSet.has(ac.id);
  return list;
}

function buildSnapshot(engine, selection) {
  const acs = mergeSelected(engine.acRef.current, selection.selectedRef.current);
  const missions = summarizeMissions(engine.missionsRef.current, engine.acRef.current);
  return { acs, missions };
}

export function useThrottledSnapshot(engine, selection, intervalMs = UI_CONFIG.snapshotThrottleMs) {
  const [, forceTick] = useReducer(x => x + 1, 0);
  const snapshotRef = useRef(buildSnapshot(engine, selection));

  // engine/selection are read through refs, updated every render, rather
  // than closed over directly — `engine` in particular (useFleetAwareEngine's
  // memoized return) gets a BRAND NEW object identity on every single Fleet
  // store write, including audit-only ones (CONFLICT_DETECTED/RESOLVED) that
  // don't touch acs at all. If this effect depended on `engine`/`selection`
  // themselves, each of those writes would tear down and rebuild the
  // subscription below, resetting `pending`/`timer` and silently dropping
  // whatever throttled update was about to fire — acs would freeze for as
  // long as writes kept arriving inside the throttle window (this is what
  // was causing the swarm sidebar/popup to flicker and revert: buildSnapshot
  // never got to run, so acs — and anything derived from it, like swarm
  // membership — stayed stale for seconds at a time).
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  useEffect(() => {
    let pending = false;
    let timer = null;

    const unsub = engineRef.current.subscribe(() => {
      if (pending) return;
      pending = true;
      timer = setTimeout(() => {
        pending = false;
        snapshotRef.current = buildSnapshot(engineRef.current, selectionRef.current);
        forceTick();
      }, intervalMs);
    });

    return () => { unsub(); clearTimeout(timer); };
  }, [intervalMs]);

  return snapshotRef.current;
}
