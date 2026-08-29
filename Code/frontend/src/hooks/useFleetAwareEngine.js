// hooks/useFleetAwareEngine.js
// Wraps the raw telemetry engine (hooks/useTelemetrySocket.js) with the
// Fleet-configured-aircraft merge (engine/fleetReconciliation.js) so every
// existing consumer (AircraftLayer, useSelection, useThrottledSnapshot,
// SidePanel, ...) keeps reading `engine.acRef`/`engine.subscribe` exactly as
// before — this hook is purely additive, useTelemetrySocket.js is untouched.
// It also replaces the dead MAVLink-passthrough swarm stubs (formSwarm/
// disbandSwarm/swapSwarmMembership always returned "unavailable" — see
// useTelemetrySocket.js:425-428) with real local Fleet-state operations, and
// adds GCS/start-zone assignment helpers used by the Fleet hub and details
// popups.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mergeFleetAircraft } from "../engine/fleetReconciliation.js";

const VALID_SYSTEM_ID = (n) => Number.isInteger(n) && n > 0 && n < 256;

export function parseFleetNumericId(fleetEntityId) {
  const n = parseInt(String(fleetEntityId).split("-").pop(), 10);
  return Number.isFinite(n) ? n : null;
}

export function useFleetAwareEngine(engine, fleetStore) {
  const mergedAcRef = useRef([]);
  const synthCacheRef = useRef(new Map());
  const listenersRef = useRef(new Set());
  const fleetIdsRef = useRef("");
  const [fleetVersion, setFleetVersion] = useState(0);
  const fleetStoreRef = useRef(fleetStore);
  fleetStoreRef.current = fleetStore;

  const recompute = useCallback(() => {
    const configuredAircraft = fleetStoreRef.current.entitiesRef.current.filter(e => e.type === "aircraft");
    mergedAcRef.current = mergeFleetAircraft(configuredAircraft, engine.acRef.current, synthCacheRef.current);
    const ids = mergedAcRef.current.map(a => a.id).sort((a, b) => String(a).localeCompare(String(b))).join(",");
    if (ids !== fleetIdsRef.current) {
      fleetIdsRef.current = ids;
      setFleetVersion(v => v + 1);
    }
  }, [engine]);

  // Recompute synchronously on module init and on every underlying engine
  // tick (up to 30Hz, matching AircraftLayer's own subscribe rate) AND
  // whenever the Fleet store's React-visible `entities` array changes
  // (Fleet CRUD) — both paths funnel through the same `recompute`, and
  // listeners registered on THIS hook's `subscribe` are notified either way
  // so consumers never need to know which source changed.
  if (fleetIdsRef.current === "" && mergedAcRef.current.length === 0) recompute();

  const subscribe = useCallback((listener) => {
    listenersRef.current.add(listener);
    const unsubEngine = engine.subscribe((event) => {
      recompute();
      listener(event);
    });
    return () => { listenersRef.current.delete(listener); unsubEngine(); };
  }, [engine, recompute]);

  // Fleet-store mutations don't go through engine.subscribe (they're plain
  // React state in useFleetStore, not the telemetry socket) — recompute
  // whenever this hook re-renders with a new `fleetStore.entities` reference
  // so a just-created/edited aircraft (or a swarm rename — see
  // buildSwarmGroups' label lookup) shows up immediately instead of waiting
  // for the next telemetry tick.
  //
  // BUG FIX: this used to be a useMemo that only called recompute() — it
  // updated mergedAcRef.current correctly, but never told this hook's OWN
  // subscribe() listeners (see below) that anything changed, despite the
  // comment above (unchanged) always having claimed it would. Consumers
  // that rebuild their own state ONLY in response to subscribe() firing —
  // hooks/useThrottledSnapshot.js, which is what SidePanel/FormationBar/
  // SwarmRosterPanel/the swarm popup all read `acs` from — never learned a
  // pure Fleet write happened at all. The stale acs would only catch up
  // once some UNRELATED telemetry tick or the 2s alarm poll incidentally
  // fired engine.subscribe next, which is exactly why renaming a swarm (or
  // any Fleet-only edit) looked like it "reverted" for a couple of seconds
  // before snapping to the correct value — it hadn't reverted, the UI
  // simply hadn't been told the write happened yet. useEffect (not useMemo,
  // which React only guarantees for pure value computation, not side
  // effects) is the correct tool for a side effect like notifying listeners.
  useEffect(() => {
    recompute();
    listenersRef.current.forEach(fn => fn());
  }, [fleetStore.entities, recompute]);

  const ensureConfiguredAircraft = useCallback((aircraftId) => {
    const store = fleetStoreRef.current;
    if (typeof aircraftId === "string" && aircraftId.startsWith("aircraft-")) {
      return store.getById(aircraftId);
    }
    const systemId = Number(aircraftId);
    const existing = store.getByType("aircraft").find(e => e.properties?.systemId === systemId);
    if (existing) return existing;
    const id = store.add("aircraft", { systemId: VALID_SYSTEM_ID(systemId) ? systemId : null, autoCreated: true });
    return store.getById(id);
  }, []);

  const formSwarm = useCallback((selectedIds, name) => {
    const ids = [...(selectedIds ?? [])];
    if (ids.length < 2) {
      return { ok: false, acknowledged: false, error: "Create swarm requires at least two selected aircraft." };
    }
    const store = fleetStoreRef.current;
    const swarmEntityId = store.add("swarm", {
      name: name?.trim() || undefined,
      leaderId: null,
      backupLeaderId: null,
      formationType: "FREE",
      memberIds: ids,
    });
    const swarmId = parseFleetNumericId(swarmEntityId);
    const membershipUpdates = ids.map(aircraftId => {
      const configured = ensureConfiguredAircraft(aircraftId);
      return { id: configured.id, patch: { properties: { swarmId } } };
    });
    store.updateMany(membershipUpdates);
    recompute();
    return { ok: true, acknowledged: true, swarmId, swarmEntityId };
  }, [ensureConfiguredAircraft, recompute]);

  const disbandSwarm = useCallback((selectedIds) => {
    const ids = [...(selectedIds ?? [])];
    if (ids.length === 0) {
      return { ok: false, acknowledged: false, error: "Disband swarm requires a selection." };
    }
    const store = fleetStoreRef.current;
    const affectedSwarmIds = new Set();
    const membershipUpdates = ids.map(aircraftId => {
      const configured = ensureConfiguredAircraft(aircraftId);
      if (configured.properties?.swarmId != null) affectedSwarmIds.add(configured.properties.swarmId);
      return { id: configured.id, patch: { properties: { swarmId: null } } };
    });
    store.updateMany(membershipUpdates);
    // Housekeeping: remove a swarm entity left with zero remaining members —
    // avoids orphaned empty swarm records accumulating in the store.
    for (const swarmId of affectedSwarmIds) {
      const stillHasMembers = store.getByType("aircraft").some(e => e.properties?.swarmId === swarmId);
      if (stillHasMembers) continue;
      const swarmEntity = store.getByType("swarm").find(e => parseFleetNumericId(e.id) === swarmId);
      if (swarmEntity) store.remove(swarmEntity.id);
    }
    recompute();
    return { ok: true, acknowledged: true };
  }, [ensureConfiguredAircraft, recompute]);

  const swapSwarmMembership = useCallback((idA, idB) => {
    if (idA == null || idB == null) {
      return { ok: false, acknowledged: false, error: "Swap swarm membership requires two aircraft." };
    }
    const store = fleetStoreRef.current;
    const a = ensureConfiguredAircraft(idA);
    const b = ensureConfiguredAircraft(idB);
    const swarmIdA = a.properties?.swarmId ?? null;
    const swarmIdB = b.properties?.swarmId ?? null;
    store.updateMany([
      { id: a.id, patch: { properties: { swarmId: swarmIdB } } },
      { id: b.id, patch: { properties: { swarmId: swarmIdA } } },
    ]);
    recompute();
    return { ok: true, acknowledged: true };
  }, [ensureConfiguredAircraft, recompute]);

  const assignAircraftToGcs = useCallback((aircraftId, gcsId) => {
    const configured = ensureConfiguredAircraft(aircraftId);
    fleetStoreRef.current.update(configured.id, { properties: { assignedGcsId: gcsId } });
    recompute();
    return { ok: true };
  }, [ensureConfiguredAircraft, recompute]);

  const assignAircraftToStartZone = useCallback((aircraftId, zoneId) => {
    const configured = ensureConfiguredAircraft(aircraftId);
    fleetStoreRef.current.update(configured.id, { properties: { assignedStartZoneId: zoneId } });
    recompute();
    return { ok: true };
  }, [ensureConfiguredAircraft, recompute]);

  const assignSwarmToGcs = useCallback((swarmEntityId, gcsId) => {
    const updated = fleetStoreRef.current.update(swarmEntityId, { properties: { assignedGcsId: gcsId } });
    if (!updated) return { ok: false, error: "Swarm no longer exists." };
    recompute();
    return { ok: true };
  }, [recompute]);

  const assignSwarmToStartZone = useCallback((swarmEntityId, zoneId) => {
    const updated = fleetStoreRef.current.update(swarmEntityId, { properties: { assignedStartZoneId: zoneId } });
    if (!updated) return { ok: false, error: "Swarm no longer exists." };
    recompute();
    return { ok: true };
  }, [recompute]);

  const setSwarmLeader = useCallback((swarmEntityId, leaderId, backup = false) => {
    fleetStoreRef.current.update(swarmEntityId, {
      properties: backup ? { backupLeaderId: leaderId } : { leaderId },
    });
    recompute();
    return { ok: true };
  }, [recompute]);

  return useMemo(() => ({
    ...engine,
    acRef: mergedAcRef,
    subscribe,
    fleetVersion,
    fleetStore,
    formSwarm,
    disbandSwarm,
    swapSwarmMembership,
    assignAircraftToGcs,
    assignAircraftToStartZone,
    assignSwarmToGcs,
    assignSwarmToStartZone,
    setSwarmLeader,
    ensureConfiguredAircraft,
    commandCapabilities: { ...engine.commandCapabilities, swarmManagement: true },
  }), [
    engine, subscribe, fleetVersion, fleetStore, formSwarm, disbandSwarm, swapSwarmMembership,
    assignAircraftToGcs, assignAircraftToStartZone, assignSwarmToGcs, assignSwarmToStartZone,
    setSwarmLeader, ensureConfiguredAircraft,
  ]);
}
