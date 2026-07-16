// store/fleetStore.js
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

function computeStartCounter(entities) {
  return entities.reduce((max, e) => {
    const n = parseInt(String(e.id).split("-").pop(), 10);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
}

function loadPersisted() {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter(isValidEntity) : [];
  } catch {
    return [];
  }
}

function persist(entities) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entities));
  } catch {
    // Private browsing/storage denial must not block Fleet editing.
  }
}

export function createFleetStore(initial = loadPersisted()) {
  let entities = [...initial];
  let counter = computeStartCounter(entities);
  const listeners = new Set();

  const notify = () => {
    persist(entities);
    listeners.forEach(fn => fn(entities));
  };
  const nextId = (type) => { counter += 1; return `${type}-${counter}`; };

  // properties: type-specific free fields — this store deliberately does not
  // enforce a per-type schema, matching drawingStore's "properties: free
  // fields" model. See engine/fleetReconciliation.js's header comment for the
  // "aircraft" shape (the one type whose fields other code depends on by
  // name); "swarm" and "gcs" shapes are documented at their respective
  // details-panel components.
  const add = (type, properties = {}, position = null) => {
    const now = Date.now();
    const entity = {
      id: properties.id || nextId(type),
      type,
      position,
      properties: { ...properties, id: undefined },
      createdAt: now,
      updatedAt: now,
    };
    delete entity.properties.id;
    entities = [...entities, entity];
    notify();
    return entity.id;
  };

  const update = (id, patch) => {
    entities = entities.map(e => e.id === id
      ? {
        ...e,
        ...patch,
        properties: { ...e.properties, ...patch.properties },
        updatedAt: Date.now(),
      }
      : e);
    notify();
  };

  const remove = (id) => {
    entities = entities.filter(e => e.id !== id);
    notify();
  };

  const clear = (type) => {
    entities = type ? entities.filter(e => e.type !== type) : [];
    notify();
  };

  const getAll = () => entities;
  const getByType = (type) => entities.filter(e => e.type === type);
  const getById = (id) => entities.find(e => e.id === id) ?? null;
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

  const toJSON = () => JSON.stringify({ version: 1, entities }, null, 2);

  const loadJSON = (json) => {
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
    if (!list.every(isValidEntity)) {
      throw new Error("Invalid Fleet file: one or more records have missing/invalid id/type/position fields.");
    }
    entities = list;
    counter = computeStartCounter(entities);
    notify();
  };

  return { add, update, remove, clear, getAll, getByType, getById, subscribe, toJSON, loadJSON };
}

export { VALID_TYPES as FLEET_ENTITY_TYPES };
