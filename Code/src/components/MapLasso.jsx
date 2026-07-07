import { useGlobalCancelAndPan } from "../hooks/useGlobalCancelAndPan.js";
import { useCircularSelect } from "../hooks/useCircularSelect.js";

// The single global mouse-interaction model (PRD §9.2, INT-001-007, SYS-006),
// composed from two focused hooks (R6 — split out of what used to be one
// 214-line file with two large effects doing unrelated things):
//
// 1. useGlobalCancelAndPan — right-click (cancel-in-progress-first, then
//    object hit-test, then fallback-to-Select) and middle-click/pan/menu.
//    Active for every tool, always.
// 2. useCircularSelect — left-click select + true circular drag-select.
//    Active only while Select itself is the active tool, since drawing
//    tools own left-click while they're active.
//
// No other component binds RIGHT_CLICK, MIDDLE_*, or (while Select is
// active) LEFT_* directly — this stays the single place those are owned,
// same as before the split.
export default function MapLasso({
  viewer,
  activeTool,
  setActiveTool,
  fleetRef,
  selection,
  onDirectSelectionTo,
  onOpenContextMenu,
  onOpenTargetDetails,
  onOpenRouteDetails,
  onOpenAreaDetails,
  onOpenMarkerDetails,
  onDeleteMeasurement,
  activeToolCancelRef,
}) {
  useGlobalCancelAndPan({
    viewer,
    activeTool,
    setActiveTool,
    selection,
    onDirectSelectionTo,
    onOpenContextMenu,
    onOpenTargetDetails,
    onOpenRouteDetails,
    onOpenAreaDetails,
    onOpenMarkerDetails,
    onDeleteMeasurement,
    activeToolCancelRef,
  });

  useCircularSelect({
    viewer,
    activeTool,
    fleetRef,
    selection,
    onOpenTargetDetails,
    onOpenRouteDetails,
    onOpenAreaDetails,
    onOpenMarkerDetails,
  });

  return null;
}
