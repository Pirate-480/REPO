// Single, framework-agnostic source of truth for every user-created map
// object: targets, routes, areas (polygon/circle), markers, and ruler
// measurements. Adapted from the maps-sim prototype's drawingStore (audited
// as a strong, reusable pattern) with localStorage persistence added as the
// Week 1 answer to OQ-03 (browser storage vs. IndexedDB vs. server REST —
// see Docs/week01/architecture-dependencies.md). Swappable later without
// changing any calling code, since the public API stays the same.
//
// Schema: { id, type, coordinates, properties, createdAt }
//   type:        "target" | "route" | "area" | "marker" | "measurement"
//   coordinates: [[lat,lng], ...] (polyline/polygon) or [lat,lng] (point)
//   properties:  free-form, type-specific fields (name, color, priority, etc.)
//
// Measurements are the one type PRD RUL-007 requires to be non-persistent
// ("cleared on session end") — everything else (SAVE-001-004) must survive
// a reload. Rather than a second store, `persist()` below filters
// measurements out of what actually reaches localStorage; they still live
// fully in the in-memory `drawings` array for the rest of this module's API
// (add/update/remove/getAll/getByType all still work on them normally
// within the session), so nothing about how MeasureLayer uses this store
// needs to change — only what a reload sees.

const STORAGE_KEY = "project-uav-week01:drawings";
const PERSISTED_TYPE = (type) => type !== "measurement";

function computeStartCounter(drawings) {
  return drawings.reduce((max, d) => {
    const n = parseInt(String(d.id).split("-").pop(), 10);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
}

function loadFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function createDrawingStore(initial = loadFromStorage()) {
  let drawings = [...initial];
  let counter = computeStartCounter(drawings);
  const listeners = new Set();
  let lastSaveError = null;

  const notify = () => listeners.forEach((fn) => fn(drawings));
  const nextId = (type) => {
    counter += 1;
    return `${type}-${counter}`;
  };

  const persist = () => {
    try {
      const toPersist = drawings.filter((d) => PERSISTED_TYPE(d.type));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(toPersist));
      lastSaveError = null;
      return true;
    } catch (e) {
      lastSaveError = e.message || "Save failed";
      return false;
    }
  };

  const add = (type, coordinates, properties = {}) => {
    const drawing = { id: nextId(type), type, coordinates, properties, createdAt: Date.now() };
    drawings = [...drawings, drawing];
    const ok = persist();
    notify();
    return { id: drawing.id, ok };
  };

  const update = (id, patch) => {
    drawings = drawings.map((d) =>
      d.id === id
        ? { ...d, ...patch, properties: { ...d.properties, ...(patch.properties || {}) } }
        : d
    );
    const ok = persist();
    notify();
    return ok;
  };

  const remove = (id) => {
    drawings = drawings.filter((d) => d.id !== id);
    persist();
    notify();
  };

  const clear = (type) => {
    drawings = type ? drawings.filter((d) => d.type !== type) : [];
    persist();
    notify();
  };

  const getAll = () => drawings;
  const getByType = (type) => drawings.filter((d) => d.type === type);
  const getById = (id) => drawings.find((d) => d.id === id);
  const subscribe = (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  const getLastSaveError = () => lastSaveError;

  return { add, update, remove, clear, getAll, getByType, getById, subscribe, getLastSaveError };
}

export const drawingStore = createDrawingStore();
