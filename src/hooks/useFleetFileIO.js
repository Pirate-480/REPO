import { useRef, useState } from "react";
import { AIRCRAFT_IMPORT_TEMPLATE, parseAircraftImportPayload, aircraftAddArgsFromImportRecord } from "../engine/aircraftImport.js";

const WORKSPACE_VERSION = 1;

function workspacePayload(fleetStore, drawingStore) {
  return {
    kind: "gcs-fleet-workspace",
    version: WORKSPACE_VERSION,
    exportedAt: new Date().toISOString(),
    fleet: JSON.parse(fleetStore.toJSON()),
    drawings: JSON.parse(drawingStore.toJSON()),
  };
}

export function useFleetFileIO({ fleetStore, drawingStore }) {
  const fileInputRef = useRef(null);
  const [loadError, setLoadError] = useState(null);
  const [lastImport, setLastImport] = useState(null);

  // Separate file input/state from the whole-workspace import above — this
  // one only ever creates "aircraft" entities from the small, hand-writable
  // schema in engine/aircraftImport.js, never touches drawings/GCS/swarms.
  const aircraftFileInputRef = useRef(null);
  const [aircraftImportError, setAircraftImportError] = useState(null);
  const [lastAircraftImport, setLastAircraftImport] = useState(null);

  const triggerAircraftImport = () => aircraftFileInputRef.current?.click();

  const handleAircraftFileChange = event => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const records = parseAircraftImportPayload(reader.result);
        const createdIds = records.map(record => {
          const { properties, position } = aircraftAddArgsFromImportRecord(record);
          return fleetStore.add("aircraft", properties, position);
        });
        setAircraftImportError(null);
        setLastAircraftImport({ fileName: file.name, importedCount: createdIds.length });
      } catch (error) {
        console.error("Failed to import aircraft file:", error);
        setAircraftImportError(error.message || "Failed to import aircraft file.");
      }
    };
    reader.onerror = () => setAircraftImportError("Could not read the aircraft file.");
    reader.readAsText(file);
  };

  const downloadAircraftImportTemplate = () => {
    const serialized = JSON.stringify(AIRCRAFT_IMPORT_TEMPLATE, null, 2);
    const url = URL.createObjectURL(new Blob([serialized], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "aircraft-import-template.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const save = () => {
    const serialized = JSON.stringify(workspacePayload(fleetStore, drawingStore), null, 2);
    const url = URL.createObjectURL(new Blob([serialized], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `gcs-fleet-workspace-${Date.now()}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const triggerLoad = () => fileInputRef.current?.click();

  const handleFileChange = event => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const isWorkspace = parsed?.kind === "gcs-fleet-workspace";
        const fleetPayload = isWorkspace ? parsed.fleet : parsed;
        const drawingsPayload = isWorkspace ? parsed.drawings : null;

        // Validate every store before mutating either one. This prevents a
        // valid Fleet section paired with damaged Staging Zone geometry from
        // leaving the operator with a half-imported workspace.
        fleetStore.validateJSON(fleetPayload);
        if (drawingsPayload != null) drawingStore.validateJSON(drawingsPayload);

        const fleetSummary = fleetStore.loadJSON(fleetPayload);
        if (drawingsPayload != null) drawingStore.loadJSON(drawingsPayload);
        setLoadError(null);
        setLastImport({
          fileName: file.name,
          importedCount: fleetSummary.importedCount,
          drawingCount: drawingsPayload?.length ?? null,
          workspaceVersion: isWorkspace ? parsed.version : null,
        });
      } catch (error) {
        console.error("Failed to load Fleet file:", error);
        setLoadError(error.message || "Failed to load Fleet file.");
      }
    };
    reader.onerror = () => setLoadError("Could not read the Fleet file.");
    reader.readAsText(file);
  };

  return {
    fileInputRef,
    loadError,
    lastImport,
    clearError: () => setLoadError(null),
    clearLastImport: () => setLastImport(null),
    save,
    triggerLoad,
    handleFileChange,

    aircraftFileInputRef,
    aircraftImportError,
    lastAircraftImport,
    clearAircraftImportError: () => setAircraftImportError(null),
    clearLastAircraftImport: () => setLastAircraftImport(null),
    triggerAircraftImport,
    handleAircraftFileChange,
    downloadAircraftImportTemplate,
  };
}
