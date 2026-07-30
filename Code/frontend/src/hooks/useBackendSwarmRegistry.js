import { useCallback, useEffect, useRef, useState } from "react";
import { listSwarms } from "@proxy/backendMissionClient.js";

const isActiveRecord = record => record?.lifecycle_state !== "DISBANDED";

function sameMembers(left = [], right = []) {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/**
 * Backend SwarmRegistry is the operational source of truth. fleetStore keeps
 * only a UI mirror for local-only configuration fields. A successful empty
 * response removes legacy local mirrors so localStorage cannot invent a swarm.
 */
export function useBackendSwarmRegistry(fleetStore, { intervalMs = 1200 } = {}) {
  const [swarms, setSwarms] = useState([]);
  const [status, setStatus] = useState("CONNECTING");
  const mountedRef = useRef(true);
  const fleetStoreRef = useRef(fleetStore);
  fleetStoreRef.current = fleetStore;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const reconcileMirror = useCallback((records) => {
    const store = fleetStoreRef.current;
    const activeIds = new Set(records.map(record => record.swarm_id));
    store.getByType("swarm")
      .filter(entity => !activeIds.has(entity.properties?.backendSwarmId))
      .forEach(entity => store.remove(entity.id));

    const mirrorByBackendId = new Map(
      store.getByType("swarm")
        .filter(entity => activeIds.has(entity.properties?.backendSwarmId))
        .map(entity => [entity.properties.backendSwarmId, entity]),
    );

    for (const record of records) {
      let mirror = mirrorByBackendId.get(record.swarm_id);
      const patch = {
        name: record.name,
        backendSwarmId: record.swarm_id,
        stateVersion: record.state_version,
        leaderId: record.leader_id,
        backupLeaderId: record.backup_leader_id,
        formationType: record.formation_type,
        formationSpacingMeters: record.formation_spacing_m,
        memberIds: record.member_ids,
        lifecycleState: record.lifecycle_state,
      };
      if (!mirror) {
        const id = store.add("swarm", patch);
        mirror = store.getById(id);
        mirrorByBackendId.set(record.swarm_id, mirror);
      } else {
        const previous = mirror.properties ?? {};
        if (previous.name !== patch.name || previous.stateVersion !== patch.stateVersion ||
            previous.leaderId !== patch.leaderId || previous.backupLeaderId !== patch.backupLeaderId ||
            previous.formationType !== patch.formationType || previous.formationSpacingMeters !== patch.formationSpacingMeters ||
            previous.lifecycleState !== patch.lifecycleState || !sameMembers(previous.memberIds, patch.memberIds)) {
          store.update(mirror.id, { properties: patch });
          mirror = store.getById(mirror.id);
          mirrorByBackendId.set(record.swarm_id, mirror);
        }
      }
    }

    // Legacy numeric swarmId is only a compatibility projection for older
    // forms/layers. Canonical panels and Timeline use record.swarm_id directly.
    const memberSwarmIds = new Map();
    for (const record of records) {
      const mirror = mirrorByBackendId.get(record.swarm_id);
      const localId = Number(String(mirror?.id ?? "").split("-").at(-1));
      if (!Number.isFinite(localId)) continue;
      record.member_ids.forEach(memberId => memberSwarmIds.set(String(memberId), {
        localId, backendId: record.swarm_id,
      }));
    }
    store.getByType("aircraft").forEach(aircraft => {
      const expected = memberSwarmIds.get(String(aircraft.id)) ?? null;
      const expectedLocalId = expected?.localId ?? null;
      const expectedBackendId = expected?.backendId ?? null;
      if ((aircraft.properties?.swarmId ?? null) !== expectedLocalId ||
          (aircraft.properties?.backendSwarmId ?? null) !== expectedBackendId) {
        store.update(aircraft.id, { properties: {
          swarmId: expectedLocalId, backendSwarmId: expectedBackendId,
        } });
      }
    });
  }, []);

  const refresh = useCallback(async () => {
    const response = await listSwarms();
    const records = Array.isArray(response) ? response.filter(isActiveRecord) : [];
    reconcileMirror(records);
    if (mountedRef.current) {
      setSwarms(records);
      setStatus("READY");
    }
    return records;
  }, [reconcileMirror]);

  useEffect(() => {
    let cancelled = false;
    const poll = () => refresh().catch(error => {
      if (!cancelled && mountedRef.current) setStatus(`UNAVAILABLE: ${error.message}`);
    });
    poll();
    const timer = window.setInterval(poll, intervalMs);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [refresh, intervalMs]);

  return { swarms, status, refresh };
}