// hooks/useRunwayPickTool.js
// Map-interactive runway picker for Timeline-scheduled TAKEOFF commands
// (ExpanderPanel.jsx's CommandEditor "Pick Runway on Map" button) — same
// shape as useTaxiNodePickTool.js, simpler: a single click is the whole
// selection (no chain/undo), so `onRunwayClick` stages `pendingSelection`
// directly instead of needing a separate "finish picking" step.
import { useCallback, useState } from "react";

const MODE_ID = "PICK_RUNWAY";

export function useRunwayPickTool({ interactionMode, setInteractionMode }) {
  const [context, setContext] = useState(null); // { selectableRunwayIds }
  const [pendingSelection, setPendingSelection] = useState(null); // { runway_id }
  const [result, setResult] = useState(null);

  const active = interactionMode === MODE_ID;

  const start = useCallback((nextContext) => {
    setContext(nextContext ?? null);
    setPendingSelection(null);
    setInteractionMode(MODE_ID);
  }, [setInteractionMode]);

  const onRunwayClick = useCallback((runwayId) => {
    setPendingSelection({ runway_id: runwayId });
    setInteractionMode("NORMAL");
  }, [setInteractionMode]);

  const cancel = useCallback(() => {
    setInteractionMode("NORMAL");
    setContext(null);
    setPendingSelection(null);
  }, [setInteractionMode]);

  const confirmPendingSelection = useCallback(() => {
    if (pendingSelection) setResult(pendingSelection);
    setPendingSelection(null);
    setContext(null);
  }, [pendingSelection]);

  const continueEditingPendingSelection = useCallback(() => {
    setPendingSelection(null);
    setInteractionMode(MODE_ID);
  }, [setInteractionMode]);

  const consumeResult = useCallback(() => setResult(null), []);

  return {
    active, context,
    start, onRunwayClick, cancel,
    pendingSelection, confirmPendingSelection, continueEditingPendingSelection,
    result, consumeResult,
  };
}
