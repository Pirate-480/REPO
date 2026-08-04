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
//  - `dispatch` (Taxi/Takeoff): path finishes -> STAGED (see confirmRequired
//    below), not sent immediately.
//  - `onPathReady` (Climb): path finishes -> handed to the caller instead of
//    being sent, because Climb needs one more piece of information (target
//    altitude) collected via a confirmation modal before the real dispatch
//    — see ClimbAltitudeModal.jsx. Exactly one of the two must be provided.
//
// `confirmRequired` (Taxi only — spec's "(a) taksi rotası çizimi") routes a
// finished `dispatch`-mode draw through the same Onayla/Düzenlemeye devam et
// step RouteConfirmModal.jsx gives Route drawing, instead of sending
// immediately. Takeoff keeps the old immediate-dispatch behavior — it is a
// fixed 2-point runway leg, not the spec's "drawn route" concept.

import { useCallback, useState } from "react";

export function useGroundPhaseTool({
  phase, // "TAXI" | "TAKEOFF" | "CLIMB"
  maxPoints = null,
  interactionMode, toggle, setInteractionMode,
  selection, formationRef, notify,
  dispatch = null, // (points, selectedIds, formationMode) => Promise<{ok, error}>
  onPathReady = null, // (points) => void — stages the path for a follow-up modal instead
  confirmRequired = false,
}) {
  const modeId = `DRAW_${phase}`;
  const [pendingPath, setPendingPath] = useState(null);
  const [resumePoints, setResumePoints] = useState(null);

  const toggleDraw = useCallback(() => { setResumePoints(null); toggle(modeId); }, [toggle, modeId]);
  const onCancel = useCallback(() => setInteractionMode("NORMAL"), [setInteractionMode]);

  const runDispatch = useCallback(async (points) => {
    if (selection.selectedRef.current.size === 0) {
      const label = phase.charAt(0) + phase.slice(1).toLowerCase();
      notify(`${label} path drawn but not sent — select one or more aircraft first.`);
      return;
    }
    const result = await dispatch(points, selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) notify(result.error);
    else selection.clearSelection();
  }, [selection, formationRef, notify, dispatch, phase]);

  const onFinish = useCallback(async (points) => {
    setInteractionMode("NORMAL");
    if (onPathReady) {
      onPathReady(points);
      return;
    }
    if (confirmRequired) {
      setPendingPath(points);
      return;
    }
    await runDispatch(points);
  }, [setInteractionMode, onPathReady, confirmRequired, runDispatch]);

  const confirmPendingPath = useCallback(async () => {
    const points = pendingPath;
    setPendingPath(null);
    setResumePoints(null);
    if (points) await runDispatch(points);
  }, [pendingPath, runDispatch]);

  const continueEditingPendingPath = useCallback(() => {
    setResumePoints(pendingPath);
    setPendingPath(null);
    setInteractionMode(modeId);
  }, [pendingPath, setInteractionMode, modeId]);

  return {
    active: interactionMode === modeId,
    maxPoints,
    toggleDraw,
    onFinish,
    onCancel,
    pendingPath,
    confirmPendingPath,
    continueEditingPendingPath,
    resumePoints,
  };
}
