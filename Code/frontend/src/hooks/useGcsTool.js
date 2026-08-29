// hooks/useGcsTool.js
// GCS placement tool: DRAW_GCS mode toggle, map-click creation into
// fleetStore (type "gcs"), and the edit/save/remove flow for the details
// popup — mirrors hooks/useTargetTool.js's shape exactly (items/active/
// toggleDraw/onMapClick/onCancel/editing/edit/save/remove/closeEditing) so
// MapWindow.jsx wires it in identically to every other draw tool.
import { useCallback, useState } from "react";
import { useStableFilteredList } from "./useStableFilteredList.js";
import { GCS_CONFIG } from "../config/index.js";

const isGcs = (e) => e.type === "gcs";

export function useGcsTool({ fleetStore, interactionMode, toggle, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);
  // Was a plain inline `.filter()` — unlike every other tool hook, which
  // routes through useStableFilteredList. fleetStore.entities is one shared
  // array reassigned on ANY fleet mutation (an aircraft edit, a swarm
  // change, another GCS's own edit), so a fresh `.filter()` here gave
  // GcsLayer.jsx a new `stations` array reference — and therefore forced a
  // full Cesium entity rebuild — on fleet churn that had nothing to do with
  // GCS records. Also blocks GcsLayer.jsx from ever benefiting from
  // React.memo, since a changed prop reference always re-renders regardless.
  const items = useStableFilteredList(fleetStore.entities, isGcs);

  const onMapClick = useCallback((latlng) => {
    const id = fleetStore.add("gcs", {
      name: "",
      callsign: "",
      coverageRadiusMeters: GCS_CONFIG.defaultCoverageRadiusMeters,
      commRangeMeters: null,
      operationalState: "ACTIVE",
      designation: "PRIMARY",
      dataSource: "CONFIGURED",
      notes: "",
    }, latlng);
    setInteractionMode("NORMAL");
    setEditingId(id);
  }, [fleetStore, setInteractionMode]);

  const onCancel = useCallback(() => setInteractionMode("NORMAL"), [setInteractionMode]);
  const toggleDraw = useCallback(() => toggle("DRAW_GCS"), [toggle]);
  const closeEditing = useCallback(() => setEditingId(null), []);
  const save = useCallback((id, patch) => fleetStore.update(id, patch), [fleetStore]);

  return {
    items,
    active: interactionMode === "DRAW_GCS",
    toggleDraw,
    onMapClick,
    onCancel,
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save,
    remove: fleetStore.remove,
    closeEditing,
  };
}
