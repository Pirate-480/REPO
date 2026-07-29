// store/fleetStore.js
import { DEFAULT_FLEET_SAFETY_RULES, normalizeFleetSafetyRules } from "../config/fleetSafety.js";
import { AUDIT_CONFIG } from "../config/index.js";
// Single authoritative store for Fleet-domain entities — configured aircraft,
// swarms, and GCS (Ground Control Station) locations — mirroring
// drawingStore.js's factory/subscribe/CRUD/toJSON/loadJSON shape so the two
// stores share one mental model, but kept as its own store rather than
// folded into drawingStore: Fleet entities reference EACH OTHER by id
// (aircraft.swarmId, aircraft.assignedGcsId, swarm.leaderId, ...) and carry a
// materially different schema than a map "drawing" (polygon/line/point +
// decorative properties) — see docs on why this isn't a duplicate store: it
// is the one place aircraft-configuration/swarm/GCS records live, consumed
// identically by the sidebar, map, and popups (no per-consumer copies).
//
// Auto-persists to localStorage (same rationale as config/hudConfig.js: an
// operator's configured fleet must survive a page reload) IN ADDITION TO
// supporting explicit JSON export/import for backup/sharing between
// deployments (see hooks/useFleetStore.js).

const STORAGE_KEY = "gcs.fleet-store.v1";
const SCHEMA_VERSION = 3;
export const MAX_AUDIT_EVENTS = AUDIT_CONFIG.fleetMaxEvents;
const VALID_TYPES = new Set(["aircraft", "swarm", "gcs"]);

function isFiniteLatLng(v) {
  return Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
}

function isValidEntity(e) {
  if (!e || typeof e !== "object") return false;
  if (typeof e.id !== "string") return false;
  if (!VALID_TYPES.has(e.type)) return false;
  if (e.position !== null && e.position !== undefined && !isFiniteLatLng(e.position)) return false;
  return true;
}

function normalizeInitial(initialValue) {
  if (Array.isArray(initialValue)) return {
    entities: initialValue.filter(isValidEntity),
    history: [],
    safetyRules: { ...DEFAULT_FLEET_SAFETY_RULES },
  };
  return {
    entities: Array.isArray(initialValue?.entities) ? initialValue.entities.filter(isValidEntity) : [],
    history: Array.isArray(initialValue?.history) ? initialValue.history.slice(-MAX_AUDIT_EVENTS) : [],
    safetyRules: normalizeFleetSafetyRules(initialValue?.safetyRules),
  };
}

function validateImportedEntities(entities) {
  if (!entities.every(isValidEntity)) {
    throw new Error("Invalid Fleet file: one or more records have missing or invalid id, type, or position fields.");
  }
  const ids = new Set();
  const systemIds = new Set();
  const swarmIds = new Set(entities.filter(entity => entity.type === "swarm").map(entity => Number(String(entity.id).split("-").at(-1))));
  const gcsIds = new Set(entities.filter(entity => entity.type === "gcs").map(entity => entity.id));
  for (const entity of entities) {
    if (ids.has(entity.id)) throw new Error(`Invalid Fleet file: duplicate entity id ${entity.id}.`);
    ids.add(entity.id);
    if (entity.type !== "aircraft") continue;
    const systemId = entity.properties?.systemId;
    if (systemId != null) {
      if (!Number.isInteger(Number(systemId)) || Number(systemId) < 1 || Number(systemId) > 255) {
        throw new Error(`Invalid Fleet file: ${entity.id} has an invalid MAVLink system id.`);
      }
      if (systemIds.has(Number(systemId))) throw new Error(`Invalid Fleet file: MAVLink system id ${systemId} is duplicated.`);
      systemIds.add(Number(systemId));
    }
    if (entity.properties?.swarmId != null && !swarmIds.has(Number(entity.properties.swarmId))) {
      throw new Error(`Invalid Fleet file: ${entity.id} references a missing swarm.`);
    }
    if (entity.properties?.assignedGcsId && !gcsIds.has(entity.properties.assignedGcsId)) {
      throw new Error(`Invalid Fleet file: ${entity.id} references a missing GCS.`);
    }
  }
}

function computeStartCounter(entities) {
  return entities.reduce((max, e) => {
    const n = parseInt(String(e.id).split("-").pop(), 10);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
}

function loadPersisted() {
  if (typeof window === "undefined") return { entities: [], history: [] };
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
    return normalizeInitial(raw);
  } catch {
    return { entities: [], history: [] };
  }
}

function persist(entities, history, safetyRules) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: SCHEMA_VERSION, entities, history, safetyRules }));
  } catch {
    // Private browsing/storage denial must not block Fleet editing.
  }
}

export function createFleetStore(initial = loadPersisted()) {
  const normalized = normalizeInitial(initial);
  let entities = [...normalized.entities];
  let history = [...normalized.history];
  let safetyRules = { ...normalized.safetyRules };
  let counter = computeStartCounter(entities);
  let auditSequence = history.length;
  const listeners = new Set();

  const notify = (source = "local") => {
    persist(entities, history, safetyRules);
    listeners.forEach(fn => fn(entities, { source }));
  };
  const nextId = (type) => { counter += 1; return `${type}-${counter}`; };

  const recordAudit = (action, entityType, entityId, previousValue, newValue, detail = {}) => {
    const timestamp = Date.now();
    history.push({
      id: `FLEET-${timestamp}-${++auditSequence}`,
      timestamp,
      source: "OPERATOR",
      category: "FLEET",
      action,
      entityType,
      entityId,
      previousValue,
      newValue,
      ...detail,
    });
    if (history.length > MAX_AUDIT_EVENTS) history.splice(0, history.length - MAX_AUDIT_EVENTS);
  };

  // properties: type-specific free fields — this store deliberately does not
  // enforce a per-type schema, matching drawingStore's "properties: free
  // fields" model. See engine/fleetReconciliation.js's header comment for the
  // "aircraft" shape (the one type whose fields other code depends on by
  // name); "swarm" and "gcs" shapes are documented at their respective
  // details-panel components.
  const add = (type, properties = {}, position = null) => {
    if (!VALID_TYPES.has(type)) throw new Error(`Unsupported Fleet entity type: ${type}.`);
    if (position != null && !isFiniteLatLng(position)) throw new Error("Fleet entity position must be a finite [latitude, longitude] pair.");
    const now = Date.now();
    const id = properties.id || nextId(type);
    if (entities.some(entity => entity.id === id)) throw new Error(`Fleet entity id ${id} already exists.`);
    const entity = {
      id,
      type,
      position,
      properties: { ...properties, id: undefined },
      createdAt: now,
      updatedAt: now,
    };
    delete entity.properties.id;
    entities = [...entities, entity];
    recordAudit("CREATED", type, entity.id, null, entity);
    notify();
    return entity.id;
  };

  const update = (id, patch) => {
    const previous = entities.find(entity => entity.id === id);
    if (!previous) return false;
    entities = entities.map(e => e.id === id
      ? {
        ...e,
        ...patch,
        properties: { ...e.properties, ...patch.properties },
        updatedAt: Date.now(),
      }
      : e);
    recordAudit("UPDATED", previous.type, id, previous, entities.find(entity => entity.id === id));
    notify();
    return true;
  };

  const updateMany = (updates) => {
    const patchesById = new Map((updates ?? [])
      .filter(batchUpdate => batchUpdate?.id && batchUpdate.patch)
      .map(batchUpdate => [batchUpdate.id, batchUpdate.patch]));
    if (patchesById.size === 0) return { updatedCount: 0, missingIds: [] };

    const now = Date.now();
    const previousById = new Map();
    const updatedById = new Map();
    entities = entities.map(entity => {
      const patch = patchesById.get(entity.id);
      if (!patch) return entity;
      previousById.set(entity.id, entity);
      const updated = {
        ...entity,
        ...patch,
        properties: { ...entity.properties, ...patch.properties },
        updatedAt: now,
      };
      updatedById.set(entity.id, updated);
      return updated;
    });

    for (const [id, previous] of previousById) {
      recordAudit("UPDATED", previous.type, id, previous, updatedById.get(id), { batch: true });
    }
    if (previousById.size > 0) notify();
    return {
      updatedCount: previousById.size,
      missingIds: [...patchesById.keys()].filter(id => !previousById.has(id)),
    };
  };

  const remove = (id) => {
    const removed = entities.find(entity => entity.id === id);
    if (!removed) return false;
    const numericSwarmId = removed.type === "swarm" ? Number(String(removed.id).split("-").at(-1)) : null;
    entities = entities
      .filter(entity => entity.id !== id)
      .map(entity => {
        const properties = { ...entity.properties };
        let changed = false;
        if (removed.type === "gcs" && properties.assignedGcsId === id) {
          properties.assignedGcsId = null;
          changed = true;
        }
        if (removed.type === "swarm" && entity.type === "aircraft" && Number(properties.swarmId) === numericSwarmId) {
          properties.swarmId = null;
          changed = true;
        }
        if (removed.type === "aircraft" && entity.type === "swarm") {
          const removedAircraftIds = new Set([removed.id, removed.properties?.systemId].filter(value => value != null));
          const nextMembers = (properties.memberIds ?? []).filter(memberId => !removedAircraftIds.has(memberId));
          if (nextMembers.length !== (properties.memberIds ?? []).length) {
            properties.memberIds = nextMembers;
            changed = true;
          }
          if (removedAircraftIds.has(properties.leaderId)) { properties.leaderId = null; changed = true; }
          if (removedAircraftIds.has(properties.backupLeaderId)) { properties.backupLeaderId = null; changed = true; }
        }
        return changed ? { ...entity, properties, updatedAt: Date.now() } : entity;
      });
    recordAudit("DELETED", removed.type, id, removed, null, { relationshipsCleaned: true });
    notify();
    return true;
  };

  const clear = (type) => {
    const removed = type ? entities.filter(e => e.type === type) : [...entities];
    entities = type ? entities.filter(e => e.type !== type) : [];
    recordAudit("CLEARED", type ?? "all", type ?? "all", removed, []);
    notify();
  };

  const getAll = () => entities;
  const getByType = (type) => entities.filter(e => e.type === type);
  const getById = (id) => entities.find(e => e.id === id) ?? null;
  const getHistory = () => history;
  const getSafetyRules = () => safetyRules;
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

  const updateSafetyRules = (patch) => {
    const previous = safetyRules;
    safetyRules = normalizeFleetSafetyRules({ ...safetyRules, ...patch });
    recordAudit("SAFETY_RULES_UPDATED", "settings", "fleet-safety", previous, safetyRules);
    notify();
    return safetyRules;
  };

  const recordEvent = (action, entityType, entityId, detail = {}) => {
    const { previousValue = null, newValue = null, ...metadata } = detail;
    recordAudit(action, entityType, entityId, previousValue, newValue, metadata);
    notify();
  };

  const toJSON = () => JSON.stringify({
    version: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    entities,
    history,
    safetyRules,
  }, null, 2);

  const validateJSON = (json) => {
    let parsed;
    try {
      parsed = typeof json === "string" ? JSON.parse(json) : json;
    } catch {
      throw new Error("File is not valid JSON — it may be corrupted or incomplete.");
    }
    const list = Array.isArray(parsed) ? parsed : parsed?.entities;
    if (!Array.isArray(list)) {
      throw new Error("Invalid Fleet file: expected an array of entities (or {version, entities}).");
    }
    validateImportedEntities(list);
    return {
      version: parsed?.version ?? 1,
      entities: list,
      history: Array.isArray(parsed?.history) ? parsed.history.slice(-MAX_AUDIT_EVENTS) : [],
      safetyRules: normalizeFleetSafetyRules(parsed?.safetyRules),
    };
  };

  const loadJSON = (json) => {
    const parsed = validateJSON(json);
    const previous = entities;
    entities = parsed.entities;
    history = parsed.history.length > 0 ? parsed.history : history;
    safetyRules = parsed.safetyRules;
    counter = computeStartCounter(entities);
    recordAudit("IMPORTED", "all", "all", previous, entities, { importedVersion: parsed.version });
    notify();
    return { importedCount: entities.length, version: parsed.version };
  };

  const replaceFromAuthority = (nextFleet) => {
    const normalizedFleet = normalizeInitial(nextFleet);
    validateImportedEntities(normalizedFleet.entities);
    entities = [...normalizedFleet.entities];
    history = [...normalizedFleet.history];
    safetyRules = { ...normalizedFleet.safetyRules };
    counter = computeStartCounter(entities);
    auditSequence = history.length;
    notify("authority");
  };

  const getSnapshot = () => ({
    version: SCHEMA_VERSION,
    entities,
    history,
    safetyRules,
  });

  return {
    add, update, updateMany, remove, clear,
    getAll, getByType, getById, getHistory, getSafetyRules,
    subscribe, toJSON, validateJSON, loadJSON, updateSafetyRules, recordEvent,
    replaceFromAuthority, getSnapshot,
  };
}

export { VALID_TYPES as FLEET_ENTITY_TYPES };
