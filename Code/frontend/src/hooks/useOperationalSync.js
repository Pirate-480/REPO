import { useEffect, useRef, useState } from "react";
import { createOperationalSyncClient } from "../services/operationalSyncClient.js";

const LEGACY_BACKUP_KEY = "gcs.pre-authority-operational-backup.v1";

function preserveLegacySnapshotOnce(fleetStore, drawingStore) {
  try {
    if (window.localStorage.getItem(LEGACY_BACKUP_KEY)) return;
    window.localStorage.setItem(LEGACY_BACKUP_KEY, JSON.stringify({
      capturedAt: new Date().toISOString(),
      fleet: fleetStore.getSnapshot(),
      drawings: drawingStore.drawingsRef.current,
    }));
  } catch {
    // Migration backup is best-effort; synchronization must still initialize.
  }
}

export function useOperationalSync(fleetStore, drawingStore) {
  const clientRef = useRef(null);
  if (!clientRef.current) clientRef.current = createOperationalSyncClient();
  const client = clientRef.current;
  const fleetStoreRef = useRef(fleetStore);
  const drawingStoreRef = useRef(drawingStore);
  const appliedRevisionRef = useRef(-1);
  fleetStoreRef.current = fleetStore;
  drawingStoreRef.current = drawingStore;
  const stateRef = useRef(client.getSnapshot());
  const [view, setView] = useState(stateRef.current);

  useEffect(() => {
    preserveLegacySnapshotOnce(fleetStoreRef.current, drawingStoreRef.current);
  }, []);

  useEffect(() => {
    const applyAuthority = nextView => {
      stateRef.current = nextView;
      setView(nextView);
      if (!nextView.authoritative || !nextView.state) return;
      if (nextView.revision === appliedRevisionRef.current) return;
      appliedRevisionRef.current = nextView.revision;
      fleetStoreRef.current.replaceFromAuthority(nextView.state.fleet);
      drawingStoreRef.current.replaceFromAuthority(nextView.state.drawings);
    };
    const unsubscribe = client.subscribe(applyAuthority);
    client.connect();
    return () => {
      unsubscribe();
      client.disconnect();
    };
  }, [client]);

  useEffect(() => fleetStore.subscribe((_, metadata = {}) => {
    if (metadata.source === "authority") return;
    client.mutate("fleet.replace", { fleet: fleetStoreRef.current.getSnapshot() });
  }), [client, fleetStore.subscribe]);

  useEffect(() => drawingStore.subscribe((_, metadata = {}) => {
    if (metadata.source === "authority") return;
    client.mutate("drawings.replace", {
      drawings: drawingStoreRef.current.drawingsRef.current,
    });
  }), [client, drawingStore.subscribe]);

  return {
    ...view,
    stateRef,
    mutate: client.mutate,
    refreshSnapshot: client.refreshSnapshot,
  };
}
