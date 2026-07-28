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
import { createSwarm, disbandSwarm as disbandBackendSwarm, replaceSwarmMembers, transferSwarmMember, updateSwarm } from "@proxy/backendMissionClient.js";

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

  // Fleet store is a UI mirror only. No local swarm write occurs until the
  // backend registry has accepted the operation and returned its new version.
  const formSwarm = useCallback(async (selectedIds, name) => {
    const ids = [...(selectedIds ?? [])];
    if (ids.length < 2) return { ok: false, acknowledged: false, error: "Create swarm requires at least two selected aircraft." };
    const store = fleetStoreRef.current;
    const members = ids.map(ensureConfiguredAircraft);
    try {
      const record = await createSwarm({ name: name?.trim() || undefined, member_ids: members.map(member => member.id), leader_id: members[0].id, formation_type: "FREE" });
      const swarmEntityId = store.add("swarm", { name: record.name, backendSwarmId: record.swarm_id, stateVersion: record.state_version, leaderId: record.leader_id, backupLeaderId: record.backup_leader_id, formationType: record.formation_type, memberIds: record.member_ids });
      const swarmId = parseFleetNumericId(swarmEntityId);
      store.updateMany(members.map(member => ({ id: member.id, patch: { properties: { swarmId } } })));
      recompute();
      return { ok: true, acknowledged: true, swarmId, swarmEntityId, backendSwarmId: record.swarm_id };
    } catch (error) {
      return { ok: false, acknowledged: false, error: error.message };
    }
  }, [ensureConfiguredAircraft, recompute]);

  const disbandSwarm = useCallback(async (selectedIds) => {
    const ids = [...(selectedIds ?? [])];
    if (ids.length === 0) return { ok: false, acknowledged: false, error: "Disband swarm requires a selection." };
    const store = fleetStoreRef.current;
    const selected = ids.map(ensureConfiguredAircraft);
    const swarmIds = new Set(selected.map(member => member.properties?.swarmId).filter(id => id != null));
    if (swarmIds.size !== 1) return { ok: false, acknowledged: false, error: "Select every member of exactly one swarm to disband it." };
    const localSwarmId = [...swarmIds][0];
    const swarmEntity = store.getByType("swarm").find(entity => parseFleetNumericId(entity.id) === localSwarmId);
    if (!swarmEntity?.properties?.backendSwarmId) return { ok: false, acknowledged: false, error: "This local swarm has not been migrated to the backend registry." };
    const allMembers = store.getByType("aircraft").filter(member => member.properties?.swarmId === localSwarmId);
    if (allMembers.length !== selected.length) return { ok: false, acknowledged: false, error: "Partial member removal is not available yet; select the whole swarm to disband it." };
    try {
      await disbandBackendSwarm(swarmEntity.properties.backendSwarmId, swarmEntity.properties.stateVersion);
      // This removes only the local mirror after the backend has confirmed.
      store.remove(swarmEntity.id);
      recompute();
      return { ok: true, acknowledged: true };
    } catch (error) {
      return { ok: false, acknowledged: false, error: error.message };
    }
  }, [ensureConfiguredAircraft, recompute]);

  const removeSwarmMember = useCallback(async (aircraftId) => {
    const store = fleetStoreRef.current;
    const member = ensureConfiguredAircraft(aircraftId);
    const localSwarmId = member.properties?.swarmId;
    const swarmEntity = store.getByType("swarm").find(entity => parseFleetNumericId(entity.id) === localSwarmId);
    if (!swarmEntity?.properties?.backendSwarmId) return { ok: false, error: "This local swarm has not been migrated to the backend registry." };
    const members = store.getByType("aircraft").filter(entity => entity.properties?.swarmId === localSwarmId);
    const remaining = members.filter(entity => entity.id !== member.id);
    if (remaining.length < 2) return { ok: false, error: "A swarm needs at least two members; disband the whole swarm instead." };
    const current = swarmEntity.properties;
    const leaderId = current.leaderId === member.id ? remaining[0].id : current.leaderId;
    const backupLeaderId = current.backupLeaderId === member.id ? null : current.backupLeaderId;
    try {
      const record = await replaceSwarmMembers(current.backendSwarmId, {
        member_ids: remaining.map(entity => entity.id),
        leader_id: leaderId,
        backup_leader_id: backupLeaderId,
        expected_state_version: current.stateVersion,
      });
      store.update(member.id, { properties: { swarmId: null } });
      store.update(swarmEntity.id, { properties: {
        memberIds: record.member_ids,
        leaderId: record.leader_id,
        backupLeaderId: record.backup_leader_id,
        stateVersion: record.state_version,
      } });
      recompute();
      return { ok: true, acknowledged: true };
    } catch (error) {
      return { ok: false, acknowledged: false, error: error.message };
    }
  }, [ensureConfiguredAircraft, recompute]);
  const moveSwarmMember = useCallback(async (aircraftId, targetSwarmEntityId) => {
    const store = fleetStoreRef.current;
    const member = ensureConfiguredAircraft(aircraftId);
    const sourceSwarm = store.getByType("swarm").find(entity => parseFleetNumericId(entity.id) === member.properties?.swarmId);
    const targetSwarm = store.getById(targetSwarmEntityId);
    if (!sourceSwarm?.properties?.backendSwarmId || !targetSwarm?.properties?.backendSwarmId) {
      return { ok: false, error: "Both swarms must be backend-managed." };
    }
    if (sourceSwarm.id === targetSwarm.id) return { ok: false, error: "Source and target swarms must differ." };
    try {
      const result = await transferSwarmMember({
        source_swarm_id: sourceSwarm.properties.backendSwarmId,
        target_swarm_id: targetSwarm.properties.backendSwarmId,
        aircraft_id: member.id,
        expected_source_version: sourceSwarm.properties.stateVersion,
        expected_target_version: targetSwarm.properties.stateVersion,
      });
      const source = result.source;
      const target = result.target;
      const targetLocalId = parseFleetNumericId(targetSwarm.id);
      store.update(member.id, { properties: { swarmId: targetLocalId } });
      store.update(sourceSwarm.id, { properties: { memberIds: source.member_ids, leaderId: source.leader_id, backupLeaderId: source.backup_leader_id, stateVersion: source.state_version } });
      store.update(targetSwarm.id, { properties: { memberIds: target.member_ids, leaderId: target.leader_id, backupLeaderId: target.backup_leader_id, stateVersion: target.state_version } });
      recompute();
      return { ok: true, acknowledged: true };
    } catch (error) {
      return { ok: false, acknowledged: false, error: error.message };
    }
  }, [ensureConfiguredAircraft, recompute]);
  const swapSwarmMembership = useCallback(() => ({ ok: false, acknowledged: false, error: "Backend membership transfer is not implemented yet." }), []);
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

  const setSwarmLeader = useCallback(async (swarmEntityId, leaderId, backup = false) => {
    const store = fleetStoreRef.current;
    const entity = store.getById(swarmEntityId);
    if (!entity?.properties?.backendSwarmId) return { ok: false, error: "This local swarm has not been migrated to the backend registry." };
    try {
      const record = await updateSwarm(entity.properties.backendSwarmId, { [backup ? "backup_leader_id" : "leader_id"]: leaderId, expected_state_version: entity.properties.stateVersion });
      store.update(swarmEntityId, { properties: { leaderId: record.leader_id, backupLeaderId: record.backup_leader_id, stateVersion: record.state_version } });
      recompute();
      return { ok: true, acknowledged: true };
    } catch (error) {
      return { ok: false, acknowledged: false, error: error.message };
    }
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
    removeSwarmMember,
    moveSwarmMember,
    assignAircraftToGcs,
    assignAircraftToStartZone,
    assignSwarmToGcs,
    assignSwarmToStartZone,
    setSwarmLeader,
    ensureConfiguredAircraft,
    commandCapabilities: { ...engine.commandCapabilities, swarmManagement: true },
  }), [
    engine, subscribe, fleetVersion, fleetStore, formSwarm, disbandSwarm, swapSwarmMembership, removeSwarmMember, moveSwarmMember,
    assignAircraftToGcs, assignAircraftToStartZone, assignSwarmToGcs, assignSwarmToStartZone,
    setSwarmLeader, ensureConfiguredAircraft,
  ]);
}





