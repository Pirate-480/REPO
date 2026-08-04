import { useEffect, useRef, useState } from "react";
import { createOperationalSyncClient } from "../services/operationalSyncClient.js";
import { changedAuthorityDomains } from "../services/operationalAuthority.js";
import {
  COORDINATED_MUTATION_SOURCE,
  createOperationalMutationCoordinator,
} from "../services/operationalMutationCoordinator.js";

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
  const authorityStateRef = useRef(null);
  const pendingDomainsRef = useRef(new Set());
  fleetStoreRef.current = fleetStore;
  drawingStoreRef.current = drawingStore;
  const stateRef = useRef(client.getSnapshot());
  const [view, setView] = useState(stateRef.current);
  const coordinatorRef = useRef(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = createOperationalMutationCoordinator({
      client,
      onPendingChange(domain, pending) {
        const next = new Set(pendingDomainsRef.current);
        if (pending) next.add(domain); else next.delete(domain);
        pendingDomainsRef.current = next;
      },
    });
  }
  const coordinator = coordinatorRef.current;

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
      const changedDomains = changedAuthorityDomains(authorityStateRef.current, nextView.state);
      authorityStateRef.current = nextView.state;
      const workspacePending = pendingDomainsRef.current.has("workspace");
      if (changedDomains.has("fleet") && !workspacePending && !pendingDomainsRef.current.has("fleet")) {
        fleetStoreRef.current.replaceFromAuthority(nextView.state.fleet);
      }
      if (changedDomains.has("drawings") && !workspacePending && !pendingDomainsRef.current.has("drawings")) {
        drawingStoreRef.current.replaceFromAuthority(nextView.state.drawings);
      }
    };
    const unsubscribe = client.subscribe(applyAuthority);
    client.connect();
    return () => {
      unsubscribe();
      client.disconnect();
    };
  }, [client]);

  useEffect(() => fleetStore.subscribe((_, metadata = {}) => {
    if (metadata.source === "authority" || metadata.source === COORDINATED_MUTATION_SOURCE) return;
    coordinator.enqueue("fleet", "fleet.replace", { fleet: fleetStoreRef.current.getSnapshot() });
  }), [coordinator, fleetStore.subscribe]);

  useEffect(() => drawingStore.subscribe((_, metadata = {}) => {
    if (metadata.source === "authority" || metadata.source === COORDINATED_MUTATION_SOURCE) return;
    coordinator.enqueue("drawings", "drawings.replace", {
      drawings: drawingStoreRef.current.drawingsRef.current,
    });
  }), [coordinator, drawingStore.subscribe]);

  useEffect(() => {
    const warnBeforeUnload = event => {
      if (pendingDomainsRef.current.size === 0) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, []);

  const commitFleet = () => coordinator.enqueue("fleet", "fleet.replace", {
    fleet: fleetStoreRef.current.getSnapshot(),
  });
  const commitDrawings = () => coordinator.enqueue("drawings", "drawings.replace", {
    drawings: drawingStoreRef.current.drawingsRef.current,
  });
  const commitWorkspace = () => coordinator.enqueue("workspace", "workspace.replace", {
    fleet: fleetStoreRef.current.getSnapshot(),
    drawings: drawingStoreRef.current.drawingsRef.current,
  });

  return {
    ...view,
    stateRef,
    mutate: client.mutate,
    refreshSnapshot: client.refreshSnapshot,
    commitFleet,
    commitDrawings,
    commitWorkspace,
  };
}
