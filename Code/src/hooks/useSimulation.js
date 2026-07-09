import { useEffect, useRef } from "react";
import { createInitialFleet, stepFleet } from "../engine/mockTelemetry.js";

const TICK_MS = 33; // ~30 Hz, matching the PRD's eventual telemetry rate (TEL-001)

// PRD §11.3/§11.4: telemetry lives outside React entirely. This hook owns a
// plain array in a ref, mutated in place every tick, and notifies raw
// subscribers (the Cesium rendering layer) directly — no setState here, so
// no React re-render is ever triggered by a position update (PERF-006).
// Week 3 swaps `stepFleet` for a WebSocket message handler; nothing else
// downstream (AircraftLayer, panels) needs to change.
//
// `subscribe`'s identity must stay stable across renders: it's passed down
// as an effect dependency in AircraftLayer, and a subscribe function that's
// a new closure every render would tear down and rebuild that effect (and
// wipe its entities) on every App re-render instead of once.
export function useSimulation() {
  const fleetRef = useRef(createInitialFleet());
  const listenersRef = useRef(new Set());
  // Week 2 (Issue #28): swarmId -> { type, leaderId }, mutated directly by
  // whatever commands a formation (App.jsx) — kept as a plain ref, not React
  // state, for the same reason fleetRef is: read every tick, must never
  // trigger a re-render on its own.
  const formationsRef = useRef(new Map());
  const subscribeRef = useRef((fn) => {
    listenersRef.current.add(fn);
    return () => listenersRef.current.delete(fn);
  });

  useEffect(() => {
    let last = performance.now();
    const interval = setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      stepFleet(fleetRef.current, dt, formationsRef.current);
      listenersRef.current.forEach((fn) => fn(fleetRef.current));
    }, TICK_MS);
    return () => clearInterval(interval);
  }, []);

  return { fleetRef, subscribe: subscribeRef.current, formationsRef };
}
