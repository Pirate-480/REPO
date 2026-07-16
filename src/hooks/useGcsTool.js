// hooks/useGcsTool.js
// GCS placement tool: DRAW_GCS mode toggle, map-click creation into
// fleetStore (type "gcs"), and the edit/save/remove flow for the details
// popup — mirrors hooks/useTargetTool.js's shape exactly (items/active/
// toggleDraw/onMapClick/onCancel/editing/edit/save/remove/closeEditing) so
// MapWindow.jsx wires it in identically to every other draw tool.
import { useState } from "react";

const isGcs = (e) => e.type === "gcs";

export function useGcsTool({ fleetStore, interactionMode, toggle, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);
  const items = fleetStore.entities.filter(isGcs);

  const onMapClick = (latlng) => {
    const id = fleetStore.add("gcs", {
      name: "",
      callsign: "",
      coverageRadiusMeters: 5000,
      commRangeMeters: null,
      operationalState: "ACTIVE",
      designation: "PRIMARY",
      dataSource: "CONFIGURED",
      notes: "",
    }, latlng);
    setInteractionMode("NORMAL");
    setEditingId(id);
  };

  return {
    items,
    active: interactionMode === "DRAW_GCS",
    toggleDraw: () => toggle("DRAW_GCS"),
    onMapClick,
    onCancel: () => setInteractionMode("NORMAL"),
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save: (id, patch) => fleetStore.update(id, patch),
    remove: fleetStore.remove,
    closeEditing: () => setEditingId(null),
  };
}
