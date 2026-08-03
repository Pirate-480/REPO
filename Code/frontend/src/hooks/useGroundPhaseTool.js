// hooks/useGroundPhaseTool.js
// Shared draw+dispatch hook for Taxi/Takeoff/Climb — three commands that,
// unlike Route/Zone/Measurement, are NOT persisted as editable drawingStore
// entities: each is a one-shot "draw a path, dispatch it now" command, much
// closer in spirit to Immediate Dive/Leave Swarm than to a saved Route. A
// single shared hook (used three times, parameterized by `phase`) avoids
// repeating RouteDrawLayer.jsx/ZoneDrawLayer.jsx/MeasureLayer.jsx's own
// documented interaction-shell duplication for a THIRD, FOURTH, FIFTH time —
// see docs/WEEK4_MISSION_COMMAND_SYSTEM_AUDIT.md §6/§9 for that finding.
//
// `maxPoints` (Takeoff only, =2) auto-finishes the draw the instant the
// second point lands — a takeoff leg is always exactly runway-threshold to
// liftoff-point, never a multi-vertex path.
//
// Two finish modes:
//  - `dispatch` (Taxi): path finishes -> sent immediately, exactly like Go
//    to Point/Leave Swarm's one-step commands.
//  - `onPathReady` (Takeoff, Climb): path finishes -> handed to the caller
//    instead of being sent, because both need one more piece of information
//    collected via a confirmation modal before the real dispatch — Takeoff's
//    post-liftoff behavior (see TakeoffBehaviorModal.jsx) / Climb's target
//    altitude (see ClimbAltitudeModal.jsx). Exactly one of the two must be
//    provided.

import { useCallback } from "react";

export function useGroundPhaseTool({
  phase, // "TAXI" | "TAKEOFF" | "CLIMB"
  maxPoints = null,
  interactionMode, toggle, setInteractionMode,
  selection, formationRef, notify,
  dispatch = null, // (points, selectedIds, formationMode) => Promise<{ok, error}>
  onPathReady = null, // (points) => void — stages the path for a follow-up modal instead
}) {
  const modeId = `DRAW_${phase}`;

  const toggleDraw = useCallback(() => toggle(modeId), [toggle, modeId]);
  const onCancel = useCallback(() => setInteractionMode("NORMAL"), [setInteractionMode]);

  const onFinish = useCallback(async (points) => {
    setInteractionMode("NORMAL");
    if (selection.selectedRef.current.size === 0) {
      const label = phase.charAt(0) + phase.slice(1).toLowerCase();
      notify(`${label} path drawn but not sent — select one or more aircraft first.`);
      return;
    }
    if (onPathReady) {
      onPathReady(points);
      return;
    }
    const result = await dispatch(points, selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) notify(result.error);
    else selection.clearSelection();
  }, [setInteractionMode, selection, formationRef, notify, dispatch, onPathReady, phase]);

  return {
    active: interactionMode === modeId,
    maxPoints,
    toggleDraw,
    onFinish,
    onCancel,
  };
}
