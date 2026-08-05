// hooks/useTaxiNodePickTool.js
// Map-interactive taxi-graph-node picker for Timeline-scheduled TAXI
// commands (ExpanderPanel.jsx's CommandEditor "Pick on Map" button) —
// follows useGroundPhaseTool.js's active/onFinish-style shape and its
// pendingPath/confirmPendingPath/continueEditingPendingPath naming, but is
// NOT that hook: clicks are graph nodes (GroundNodePickLayer.jsx), not
// free-hand points, and there is no `dispatch` — this hook only produces a
// {destination_node_id, waypoint_node_ids} parameters patch that
// CommandEditor folds into its own JSON parameters state via `result`.
import { useCallback, useState } from "react";

const MODE_ID = "PICK_TAXI_NODE";

export function useTaxiNodePickTool({ interactionMode, setInteractionMode }) {
  const [context, setContext] = useState(null); // { airportId, destinationCandidateIds }
  const [pickedNodeIds, setPickedNodeIds] = useState([]);
  const [pendingSelection, setPendingSelection] = useState(null); // { destination_node_id, waypoint_node_ids }
  const [result, setResult] = useState(null);

  const active = interactionMode === MODE_ID;

  const start = useCallback((nextContext) => {
    setContext(nextContext ?? null);
    setPickedNodeIds([]);
    setPendingSelection(null);
    setInteractionMode(MODE_ID);
  }, [setInteractionMode]);

  const onNodeClick = useCallback((nodeId) => {
    setPickedNodeIds(current => current.includes(nodeId) ? current : [...current, nodeId]);
  }, []);

  const undoLast = useCallback(() => {
    setPickedNodeIds(current => current.slice(0, -1));
  }, []);

  const cancel = useCallback(() => {
    setInteractionMode("NORMAL");
    setContext(null);
    setPickedNodeIds([]);
    setPendingSelection(null);
  }, [setInteractionMode]);

  // Destination = last-clicked node (mirrors CommandEditor's own dropdown
  // convention: one destination + an optional prior waypoint chain).
  const finishPicking = useCallback(() => {
    if (pickedNodeIds.length === 0) return;
    setPendingSelection({
      destination_node_id: pickedNodeIds[pickedNodeIds.length - 1],
      waypoint_node_ids: pickedNodeIds.slice(0, -1),
    });
  }, [pickedNodeIds]);

  const confirmPendingSelection = useCallback(() => {
    if (pendingSelection) setResult(pendingSelection);
    setPendingSelection(null);
    setPickedNodeIds([]);
    setContext(null);
    setInteractionMode("NORMAL");
  }, [pendingSelection, setInteractionMode]);

  // Resumes picking WITHOUT discarding pickedNodeIds — same "continue
  // editing keeps prior points" contract as useGroundPhaseTool.js's
  // continueEditingPendingPath/resumePoints.
  const continueEditingPendingSelection = useCallback(() => {
    setPendingSelection(null);
    setInteractionMode(MODE_ID);
  }, [setInteractionMode]);

  const consumeResult = useCallback(() => setResult(null), []);

  return {
    active, context, pickedNodeIds,
    start, onNodeClick, undoLast, finishPicking, cancel,
    pendingSelection, confirmPendingSelection, continueEditingPendingSelection,
    result, consumeResult,
  };
}
