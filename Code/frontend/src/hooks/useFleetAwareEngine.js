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

// Stable empty-array identity so callers that don't pass a synchronized
// aircraft source (or whose source is momentarily empty) don't retrigger the
// fleetStore.entities/synchronizedAircraft effect below on every render.
const EMPTY_SYNCHRONIZED_AIRCRAFT = [];

export function parseFleetNumericId(fleetEntityId) {
  const n = parseInt(String(fleetEntityId).split("-").pop(), 10);
  return Number.isFinite(n) ? n : null;
}

// engine: the raw telemetry engine (this client's own live-dispatched
// aircraft, see hooks/useBackendTelemetryEngine.js's acRef).
// fleetStore: operator-configured aircraft (store/fleetStore.js).
// synchronizedAircraft: OPTIONAL additional live-aircraft source — the
// workspace-wide operational-sync channel's authoritative "runtime.aircraft"
// domain (see services/operationalSyncClient.js), which can include aircraft
// dispatched by OTHER connected GCS clients that this client's own `engine`
// has no live telemetry for. This must be merged INTO the same reconciliation
// pass as `engine`'s own live aircraft and fleetStore's configured aircraft —
// never applied as a separate, competing pipeline that can overwrite this
// hook's output (see components/MapWindow.jsx's header comment on the bug
// this replaced: a `useEffect` used to stomp `engine.acRef.current` wholesale
// with a synchronized-only projection whenever this client had no live
// telemetry of its own yet, silently discarding freshly-imported/configured
// fleetStore aircraft that this exact reconciliation had just added).
export function useFleetAwareEngine(engine, fleetStore, synchronizedAircraft = EMPTY_SYNCHRONIZED_AIRCRAFT) {
  const mergedAcRef = useRef([]);
  const synthCacheRef = useRef(new Map());
  const listenersRef = useRef(new Set());
  const fleetIdsRef = useRef("");
  const groundStatesRef = useRef(new Map());
  // The browser receives sparse (250 ms) authoritative ground frames. Keep a
  // compact local display trail derived solely from those frames so taxi,
  // take-off and loiter motion stays legible without inventing positions.
  const groundTrailRef = useRef(new Map());
  const twinStatesRef = useRef(new Map());
  const [fleetVersion, setFleetVersion] = useState(0);
  const fleetStoreRef = useRef(fleetStore);
  fleetStoreRef.current = fleetStore;
  const synchronizedAircraftRef = useRef(synchronizedAircraft);
  synchronizedAircraftRef.current = synchronizedAircraft;

  const recompute = useCallback(() => {
    const configuredAircraft = fleetStoreRef.current.entitiesRef.current.filter(e => e.type === "aircraft");
    // This client's own live telemetry always wins for an id both sources
    // report — synchronizedAircraft only fills in ids `engine` doesn't
    // already have (e.g. another operator's currently-dispatched aircraft).
    const ownLiveAircraft = engine.acRef.current;
    const extraSynchronized = synchronizedAircraftRef.current;
    const combinedLiveAircraft = extraSynchronized.length === 0
      ? ownLiveAircraft
      : (() => {
          const ownIds = new Set(ownLiveAircraft.map(ac => ac.id));
          const extras = extraSynchronized.filter(ac => !ownIds.has(ac.id));
          return extras.length === 0 ? ownLiveAircraft : [...ownLiveAircraft, ...extras];
        })();
    const merged = mergeFleetAircraft(configuredAircraft, combinedLiveAircraft, synthCacheRef.current);
    mergedAcRef.current = merged.map((aircraft) => {
      const groundState = groundStatesRef.current.get(String(aircraft.id))
        ?? groundStatesRef.current.get(String(aircraft.fleetEntityId ?? ""));
      const groundOwnsPosition = groundState?.position && groundState.phase !== "EXECUTING_COMMAND";
      const twinState = twinStatesRef.current.get(String(aircraft.id))
        ?? twinStatesRef.current.get(String(aircraft.fleetEntityId ?? ""));
      // GroundOperations and SimulationTwin are both backend services. While
      // a taxi/take-off/climb/loiter lifecycle is active, GroundOperations
      // owns the position; its status frame must not be masked by a stale
      // timeline-twin snapshot for the same aircraft.
      if (twinState?.position && !groundOwnsPosition) {
        const { lat, lon, alt = 0 } = twinState.position;
        aircraft.currentCoords = [lat, lon, alt];
        aircraft.moving = ["FOLLOWING_ROUTE", "GOING_TO_TARGET", "DIVING", "RETURNING_TO_RUNWAY", "RENDEZVOUS"].includes(twinState.state);
        aircraft.operationalState = twinState.state;
        aircraft.formationStatus = twinState.formation_status;
        aircraft.faultState = twinState.fault;
        aircraft.altitudeMslFt = alt * 3.280839895;
        aircraft.altitude = aircraft.altitudeMslFt;
        aircraft.altitudeEllipsoidFt = null;
        return aircraft;
      }
      if (!groundState?.position) return aircraft;
      // Once a route/target owns the aircraft, live mission telemetry remains
      // the display authority; the ground twin still exposes its lifecycle.
      if (groundState.phase === "EXECUTING_COMMAND" && aircraft.fleetStatus === "LIVE") {
        aircraft.groundPhase = groundState.phase;
        return aircraft;
      }
      const { lat, lon, alt = 0 } = groundState.position;
      aircraft.currentCoords = [lat, lon, alt];
      aircraft.moving = ["TAXI_OUT", "TAXIING", "TAKEOFF_ROLL", "TAKING_OFF", "INITIAL_CLIMB", "CLIMBING", "AIRBORNE", "LOITERING"].includes(groundState.phase);
      if (groundState.displayTrail?.length) {
        aircraft.trail = groundState.displayTrail;
        if (groundState.displayTrail.length > 1) {
          const previous = groundState.displayTrail.at(-2);
          const north = lat - previous[0];
          const east = (lon - previous[1]) * Math.cos(lat * Math.PI / 180);
          if (Math.abs(north) + Math.abs(east) > 1e-10) {
            aircraft.heading = (Math.atan2(east, north) * 180 / Math.PI + 360) % 360;
          }
        }
      }
      aircraft.groundPhase = groundState.phase;
      aircraft.operationalState = groundState.phase === "LOITERING" ? "LOITERING"
        : groundState.phase === "EXECUTING_COMMAND" ? "EXECUTING_COMMAND"
          : groundState.phase;
      // Ground coordinates clamp to terrain. Once rotation produces a positive
      // MSL altitude, Cesium renders the same aircraft progressively airborne.
      aircraft.altitudeEllipsoidFt = null;
      aircraft.altitudeMslFt = alt > 0 ? alt * 3.280839895 : null;
      aircraft.altitude = alt > 0 ? alt * 3.280839895 : null;
      return aircraft;
    });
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
  }, [fleetStore.entities, synchronizedAircraft, recompute]);

  const syncGroundAircraftStates = useCallback((states = []) => {
    const next = new Map();
    for (const state of states) {
      if (!state?.position) continue;
      const id = String(state.aircraft_id);
      const point = [state.position.lat, state.position.lon, state.position.alt ?? 0];
      const trail = groundTrailRef.current.get(id) ?? [];
      const last = trail.at(-1);
      if (!last || last[0] !== point[0] || last[1] !== point[1] || last[2] !== point[2]) {
        trail.push(point);
        if (trail.length > 180) trail.splice(0, trail.length - 180);
      }
      groundTrailRef.current.set(id, trail);
      next.set(id, { ...state, displayTrail: trail });
    }
    for (const id of groundTrailRef.current.keys()) {
      if (!next.has(id)) groundTrailRef.current.delete(id);
    }
    const snapshot = JSON.stringify([...next.entries()]);
    if (snapshot === groundStatesRef.current.__snapshot) return;
    next.__snapshot = snapshot;
    groundStatesRef.current = next;
    engine.syncGroundAircraftStates?.(states);
    recompute();
    listenersRef.current.forEach(listener => listener({ source: "ground-operations" }));
  }, [engine.syncGroundAircraftStates, recompute]);
  const syncSimulationState = useCallback((state = {}) => {
    const next = new Map();
    for (const aircraft of state.aircraft ?? []) {
      if (aircraft?.aircraft_id != null && aircraft?.position) next.set(String(aircraft.aircraft_id), aircraft);
    }
    const snapshot = JSON.stringify([...next.entries()]);
    if (snapshot === twinStatesRef.current.__snapshot) return;
    next.__snapshot = snapshot;
    twinStatesRef.current = next;
    engine.syncSimulationState?.(state);
    recompute();
    listenersRef.current.forEach(listener => listener({ source: "simulation-twin" }));
  }, [engine.syncSimulationState, recompute]);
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
      store.updateMany(members.map(member => ({ id: member.id, patch: { properties: { swarmId, backendSwarmId: record.swarm_id } } })));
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
      store.update(member.id, { properties: { swarmId: null, backendSwarmId: null } });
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
      store.update(member.id, { properties: { swarmId: targetLocalId, backendSwarmId: target.swarm_id } });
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
    const store = fleetStoreRef.current;
    const swarm = store.getById(swarmEntityId);
    if (!swarm) return { ok: false, error: "Swarm no longer exists." };
    const memberIds = new Set((swarm.properties?.memberIds ?? []).map(String));
    const members = store.getByType("aircraft").filter(aircraft =>
      memberIds.has(String(aircraft.id)) || memberIds.has(String(aircraft.properties?.systemId))
    );
    store.update(swarmEntityId, { properties: { assignedStartZoneId: zoneId } });
    for (const member of members) {
      // A swarm staging assignment is a real group assignment in the Fleet
      // model, not a display-only swarm flag. On unassign, leave aircraft
      // independently reassigned elsewhere untouched.
      if (zoneId != null || member.properties?.assignedStartZoneId === swarm.properties?.assignedStartZoneId) {
        store.update(member.id, { properties: { assignedStartZoneId: zoneId } });
      }
    }
    recompute();
    return { ok: true, assignedAircraftCount: members.length };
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
  const updateSwarmRecord = useCallback(async (swarmEntityId, patch) => {
    const store = fleetStoreRef.current;
    const entity = store.getById(swarmEntityId);
    if (!entity?.properties?.backendSwarmId) return { ok: false, error: "This swarm is not registered by the backend." };
    const backendPatch = {
      expected_state_version: entity.properties.stateVersion,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.formationType !== undefined ? { formation_type: patch.formationType } : {}),
      ...(patch.formationSpacingMeters !== undefined ? { formation_spacing_m: patch.formationSpacingMeters } : {}),
    };
    try {
      const record = await updateSwarm(entity.properties.backendSwarmId, backendPatch);
      store.update(swarmEntityId, { properties: {
        name: record.name,
        stateVersion: record.state_version,
        leaderId: record.leader_id,
        backupLeaderId: record.backup_leader_id,
        formationType: record.formation_type,
        formationSpacingMeters: record.formation_spacing_m,
        memberIds: record.member_ids,
        lifecycleState: record.lifecycle_state,
      } });
      recompute();
      return { ok: true, acknowledged: true, record };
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
    updateSwarmRecord,
    ensureConfiguredAircraft,
    syncGroundAircraftStates, syncSimulationState,
    commandCapabilities: { ...engine.commandCapabilities, swarmManagement: true },
  }), [
    engine, subscribe, fleetVersion, fleetStore, formSwarm, disbandSwarm, swapSwarmMembership, removeSwarmMember, moveSwarmMember,
    assignAircraftToGcs, assignAircraftToStartZone, assignSwarmToGcs, assignSwarmToStartZone,
    setSwarmLeader, updateSwarmRecord, ensureConfiguredAircraft, syncGroundAircraftStates, syncSimulationState,
  ]);
}





