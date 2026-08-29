// store/fleetStore.js
import { DEFAULT_FLEET_SAFETY_RULES, MAX_FLEET_TRACKING_ID, normalizeFleetSafetyRules } from "../config/fleetSafety.js";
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

function validateEntities(entities) {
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
    if (entity.properties?.assignedGcsId && !gcsIds.has(entity.properties.assignedGcsId)) {
      throw new Error(`Invalid Fleet file: ${entity.id} references a missing GCS.`);
    }
    if (entity.type !== "aircraft") continue;
    const systemId = entity.properties?.systemId;
    if (systemId != null) {
      if (!Number.isInteger(Number(systemId)) || Number(systemId) < 1 || Number(systemId) > MAX_FLEET_TRACKING_ID) {
        throw new Error(`Invalid Fleet file: ${entity.id} has an invalid tracking id.`);
      }
      if (systemIds.has(Number(systemId))) throw new Error(`Invalid Fleet file: tracking id ${systemId} is duplicated.`);
      systemIds.add(Number(systemId));
    }
    if (entity.properties?.swarmId != null && !swarmIds.has(Number(entity.properties.swarmId))) {
      throw new Error(`Invalid Fleet file: ${entity.id} references a missing swarm.`);
    }
  }
}

function computeStartCounter(entities) {
  return entities.reduce((max, e) => {
    const n = parseInt(String(e.id).split("-").pop(), 10);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
}

function mergeEntityPatch(entity, patch, updatedAt) {
  return {
    ...entity,
    ...patch,
    properties: { ...entity.properties, ...patch.properties },
    updatedAt,
  };
}

function aircraftAliases(entity) {
  return [entity.id, entity.properties?.systemId]
    .filter(value => value != null)
    .map(String);
}

function buildRemovalContext(removed) {
  return {
    gcsIds: new Set(removed.filter(entity => entity.type === "gcs").map(entity => entity.id)),
    swarmIds: new Set(removed
      .filter(entity => entity.type === "swarm")
      .map(entity => Number(String(entity.id).split("-").at(-1)))
      .filter(Number.isFinite)),
    aircraftIds: new Set(removed.filter(entity => entity.type === "aircraft").flatMap(aircraftAliases)),
  };
}

function cleanRemovedRelationships(entity, context, updatedAt) {
  const properties = { ...entity.properties };
  let changed = false;
  if (context.gcsIds.has(properties.assignedGcsId)) {
    properties.assignedGcsId = null;
    changed = true;
  }
  if (entity.type === "aircraft" && context.swarmIds.has(Number(properties.swarmId))) {
    properties.swarmId = null;
    changed = true;
  }
  if (entity.type === "swarm" && context.aircraftIds.size > 0) {
    const members = properties.memberIds ?? [];
    const nextMembers = members.filter(memberId => !context.aircraftIds.has(String(memberId)));
    if (nextMembers.length !== members.length) {
      properties.memberIds = nextMembers;
      changed = true;
    }
    if (context.aircraftIds.has(String(properties.leaderId))) {
      properties.leaderId = null;
      changed = true;
    }
    if (context.aircraftIds.has(String(properties.backupLeaderId))) {
      properties.backupLeaderId = null;
      changed = true;
    }
  }
  return changed ? { entity: { ...entity, properties, updatedAt }, changed: true } : { entity, changed: false };
}

function removeEntities(current, ids, updatedAt) {
  const requestedIds = new Set(ids);
  const removed = current.filter(entity => requestedIds.has(entity.id));
  if (removed.length === 0) return { entities: current, removed, relationshipUpdates: 0 };
  const context = buildRemovalContext(removed);
  let relationshipUpdates = 0;
  const remaining = current
    .filter(entity => !requestedIds.has(entity.id))
    .map(entity => {
      const result = cleanRemovedRelationships(entity, context, updatedAt);
      if (result.changed) relationshipUpdates += 1;
      return result.entity;
    });
  return { entities: remaining, removed, relationshipUpdates };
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
    const nextEntities = [...entities, entity];
    validateEntities(nextEntities);
    entities = nextEntities;
    recordAudit("CREATED", type, entity.id, null, entity);
    notify();
    return entity.id;
  };

  const addMany = (records) => {
    const candidates = Array.isArray(records) ? records : [];
    if (candidates.length === 0) return { createdCount: 0, createdIds: [] };
    const now = Date.now();
    let stagedCounter = counter;
    const existingIds = new Set(entities.map(entity => entity.id));
    const created = candidates.map(record => {
      const type = record?.type;
      if (!VALID_TYPES.has(type)) throw new Error(`Unsupported Fleet entity type: ${type}.`);
      if (record.position != null && !isFiniteLatLng(record.position)) {
        throw new Error("Fleet entity position must be a finite [latitude, longitude] pair.");
      }
      stagedCounter += 1;
      const id = record.id || record.properties?.id || `${type}-${stagedCounter}`;
      if (existingIds.has(id)) throw new Error(`Fleet entity id ${id} already exists.`);
      existingIds.add(id);
      const properties = { ...record.properties };
      delete properties.id;
      return { id, type, position: record.position ?? null, properties, createdAt: now, updatedAt: now };
    });
    const nextEntities = [...entities, ...created];
    validateEntities(nextEntities);
    entities = nextEntities;
    counter = Math.max(stagedCounter, computeStartCounter(entities));
    const createdIds = created.map(entity => entity.id);
    recordAudit("BULK_CREATED", "mixed", "bulk", null, {
      count: created.length,
      ids: createdIds,
      typeCounts: Object.fromEntries([...VALID_TYPES].map(type => [
        type,
        created.filter(entity => entity.type === type).length,
      ])),
    }, { batch: true });
    notify();
    return { createdCount: created.length, createdIds };
  };

  const update = (id, patch) => {
    const previous = entities.find(entity => entity.id === id);
    if (!previous) return false;
    const nextEntities = entities.map(entity => entity.id === id
      ? mergeEntityPatch(entity, patch, Date.now())
      : entity);
    validateEntities(nextEntities);
    entities = nextEntities;
    recordAudit("UPDATED", previous.type, id, previous, entities.find(entity => entity.id === id));
    notify();
    return true;
  };

  const updateMany = (updates, options = {}) => {
    const patchesById = new Map((updates ?? [])
      .filter(batchUpdate => batchUpdate?.id && batchUpdate.patch)
      .map(batchUpdate => [batchUpdate.id, batchUpdate.patch]));
    if (patchesById.size === 0) return { updatedCount: 0, missingIds: [] };

    const now = Date.now();
    const previousById = new Map();
    const nextEntities = entities.map(entity => {
      const patch = patchesById.get(entity.id);
      if (!patch) return entity;
      previousById.set(entity.id, entity);
      return mergeEntityPatch(entity, patch, now);
    });

    const missingIds = [...patchesById.keys()].filter(id => !previousById.has(id));
    if (previousById.size === 0) return { updatedCount: 0, missingIds };
    validateEntities(nextEntities);
    entities = nextEntities;
    const updatedIds = [...previousById.keys()];
    recordAudit("BULK_UPDATED", "mixed", "bulk", {
      count: updatedIds.length,
      ids: updatedIds,
    }, null, { batch: true });
    notify(options.source ?? "local");
    return {
      updatedCount: previousById.size,
      missingIds,
    };
  };

  const remove = (id) => {
    const result = removeEntities(entities, [id], Date.now());
    const [removed] = result.removed;
    if (!removed) return false;
    entities = result.entities;
    recordAudit("DELETED", removed.type, id, removed, null, { relationshipsCleaned: true });
    notify();
    return true;
  };

  const removeMany = (ids, options = {}) => {
    const requestedIds = [...new Set((ids ?? []).filter(id => typeof id === "string"))];
    if (requestedIds.length === 0) {
      return { removedCount: 0, removedIds: [], missingIds: [], relationshipUpdates: 0 };
    }
    const result = removeEntities(entities, requestedIds, Date.now());
    const removedIds = result.removed.map(entity => entity.id);
    const removedIdSet = new Set(removedIds);
    if (result.removed.length > 0) {
      entities = result.entities;
      recordAudit("BULK_DELETED", "mixed", "bulk", {
        count: result.removed.length,
        ids: removedIds,
      }, null, {
        batch: true,
        relationshipUpdates: result.relationshipUpdates,
      });
      notify(options.source ?? "local");
    }
    return {
      removedCount: result.removed.length,
      removedIds,
      missingIds: requestedIds.filter(id => !removedIdSet.has(id)),
      relationshipUpdates: result.relationshipUpdates,
    };
  };

  const clear = (type, options = {}) => {
    if (type && !VALID_TYPES.has(type)) throw new Error(`Unsupported Fleet entity type: ${type}.`);
    return removeMany(
      (type ? entities.filter(entity => entity.type === type) : entities).map(entity => entity.id),
      options,
    );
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
    validateEntities(list);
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
    validateEntities(normalizedFleet.entities);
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
    add, addMany, update, updateMany, remove, removeMany, clear,
    getAll, getByType, getById, getHistory, getSafetyRules,
    subscribe, toJSON, validateJSON, loadJSON, updateSafetyRules, recordEvent,
    replaceFromAuthority, getSnapshot,
  };
}

export { VALID_TYPES as FLEET_ENTITY_TYPES };
