// store/drawingStore.js
// Haritaya çizilen HER ŞEYİN (yasak bölge, rota, hedef, cetvel ölçümü) tutulduğu
// tek merkezi kaynak. Bilerek React'tan ve Leaflet'ten bağımsız saf JS —
// harita motoruna "rastgele" bırakılmak yerine tüm çizimler burada, tek bir
// şemayla yaşar: { id, type, coordinates, properties, createdAt }.
//   type:        "zone" | "route" | "target" | "measurement" | "marker" (genişletilebilir)
//   coordinates: [[lat,lng], ...] (çokgen/çizgi) veya [lat,lng] (tekil nokta)
//   properties:  türe özgü serbest alanlar (ad, renk, önem seviyesi, vb.)
// toJSON/loadJSON sayesinde aynı obje hem panelden düzenlenebilir hem de
// dışa/içe aktarılabilir (Kaydet/Yükle isterleri).

import { AUDIT_CONFIG } from "../config/index.js";

const VALID_TYPES = new Set(["zone", "route", "target", "measurement", "marker"]);
const STORAGE_KEY = "gcs.drawing-store.v1";
const STORAGE_VERSION = 1;

// In-memory-only action log (deliberately NOT persisted — this store itself
// isn't either; drawings only become durable via the existing Save/Load JSON
// file flow). A silent audit trail: each entry is a single array push behind
// an already-required notify(), no extra timers/writes/renders of its own —
// see fleetStore.js's recordAudit for the sibling implementation this
// mirrors (same shape) so a caller can merge both into one activity feed.
export const MAX_DRAWING_AUDIT_EVENTS = AUDIT_CONFIG.drawingMaxEvents;

function isFiniteLatLng(v) {
  return Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
}

// coordinates ya tekil bir nokta ([lat,lng]) ya da bir dizi noktadır
// ([[lat,lng], ...]) — her iki şekilde de HER koordinat çiftinin sonlu sayı
// olması gerekir. Bu kontrol olmadan örn. ["a","b"] gibi "şekli geçerli"
// ama içeriği bozuk bir koordinat, isValidDrawing'i geçip render katmanında
// (Cesium entity oluşturma) yakalanmamış bir istisnaya yol açabilirdi.
function isValidCoordinates(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length === 0) return false;
  if (isFiniteLatLng(coordinates)) return true;
  return coordinates.every(isFiniteLatLng);
}

// Yüklenen bir kaydın { id, type, coordinates } şemasına uyup uymadığını kontrol
// eder — bozuk/elle düzenlenmiş bir dosyanın diğer kodun her yerinde varsaydığı
// alanları (bkz. dosya başındaki şema yorumu) sessizce eksik bırakmasını önler.
function isValidDrawing(d) {
  if (!d || typeof d !== "object") return false;
  if (typeof d.id !== "string" && typeof d.id !== "number") return false;
  if (!VALID_TYPES.has(d.type)) return false;
  if (!isValidCoordinates(d.coordinates)) return false;
  return true;
}

function computeStartCounter(drawings) {
  return drawings.reduce((max, d) => {
    const n = parseInt(String(d.id).split("-").pop(), 10);
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
}

function loadPersistedDrawings() {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
    const records = Array.isArray(parsed) ? parsed : parsed?.drawings;
    return Array.isArray(records) ? records.filter(isValidDrawing) : [];
  } catch {
    return [];
  }
}

function persistDrawings(drawings) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      version: STORAGE_VERSION,
      drawings,
    }));
  } catch {
    // Storage denial/private browsing must never block drawing on the map.
  }
}

export function createDrawingStore(initial, options = {}) {
  const persist = options.persist === true;
  const initialDrawings = initial === undefined && persist ? loadPersistedDrawings() : (initial ?? []);
  let drawings = [...initialDrawings];
  let counter = computeStartCounter(drawings);
  let history = [];
  let auditSequence = 0;
  const listeners = new Set();

  const notify = (source = "local") => {
    if (persist) persistDrawings(drawings);
    listeners.forEach(fn => fn(drawings, { source }));
  };
  const nextId = (type) => { counter += 1; return `${type}-${counter}`; };

  const recordAudit = (action, entityType, entityId, previousValue, newValue, detail = {}) => {
    const timestamp = Date.now();
    history.push({
      id: `DRAWING-${timestamp}-${++auditSequence}`,
      timestamp,
      source: "OPERATOR",
      category: "DRAWING",
      action,
      entityType,
      entityId,
      previousValue,
      newValue,
      ...detail,
    });
    if (history.length > MAX_DRAWING_AUDIT_EVENTS) history.splice(0, history.length - MAX_DRAWING_AUDIT_EVENTS);
  };

  const add = (type, coordinates, properties = {}) => {
    const drawing = { id: nextId(type), type, coordinates, properties, createdAt: Date.now() };
    drawings = [...drawings, drawing];
    recordAudit("CREATED", type, drawing.id, null, drawing);
    notify();
    return drawing.id;
  };

  const update = (id, patch) => {
    const previous = drawings.find(d => d.id === id);
    drawings = drawings.map(d => d.id === id
      ? { ...d, ...patch, properties: { ...d.properties, ...patch.properties } }
      : d);
    if (previous) recordAudit("UPDATED", previous.type, id, previous, drawings.find(d => d.id === id));
    notify();
  };

  const updateMany = (updates, options = {}) => {
    const patchesById = new Map((updates ?? [])
      .filter(batchUpdate => batchUpdate?.id && batchUpdate.patch)
      .map(batchUpdate => [batchUpdate.id, batchUpdate.patch]));
    if (patchesById.size === 0) return { updatedCount: 0, missingIds: [] };
    const previousById = new Map();
    const nextDrawings = drawings.map(drawing => {
      const patch = patchesById.get(drawing.id);
      if (!patch) return drawing;
      previousById.set(drawing.id, drawing);
      return { ...drawing, ...patch, properties: { ...drawing.properties, ...patch.properties } };
    });
    const missingIds = [...patchesById.keys()].filter(id => !previousById.has(id));
    if (previousById.size === 0) return { updatedCount: 0, missingIds };
    drawings = nextDrawings;
    recordAudit("BULK_UPDATED", "mixed", "bulk", null, { count: previousById.size }, { batch: true });
    notify(options.source ?? "local");
    return {
      updatedCount: previousById.size,
      missingIds,
    };
  };

  const remove = (id) => {
    const removed = drawings.find(d => d.id === id);
    drawings = drawings.filter(d => d.id !== id);
    if (removed) recordAudit("DELETED", removed.type, id, removed, null);
    notify();
  };

  const removeMany = (ids, options = {}) => {
    const requestedIds = [...new Set(ids ?? [])];
    if (requestedIds.length === 0) return { removedCount: 0, removedIds: [], missingIds: [] };
    const requestedSet = new Set(requestedIds);
    const removed = drawings.filter(drawing => requestedSet.has(drawing.id));
    const removedIds = removed.map(drawing => drawing.id);
    const removedSet = new Set(removedIds);
    if (removed.length > 0) {
      drawings = drawings.filter(drawing => !requestedSet.has(drawing.id));
      recordAudit("BULK_DELETED", "mixed", "bulk", {
        count: removed.length,
        ids: removedIds,
      }, null, { batch: true });
      notify(options.source ?? "local");
    }
    return {
      removedCount: removed.length,
      removedIds,
      missingIds: requestedIds.filter(id => !removedSet.has(id)),
    };
  };

  // type verilmezse tüm çizimleri temizler (örn. Yükle öncesi sıfırlama)
  const clear = (type, options = {}) => {
    return removeMany(
      (type ? drawings.filter(drawing => drawing.type === type) : drawings).map(drawing => drawing.id),
      options,
    );
  };

  const getAll = () => drawings;
  const getByType = (type) => drawings.filter(d => d.type === type);
  const getHistory = () => history;
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

  const toJSON = () => JSON.stringify(drawings, null, 2);

  // Bozuk JSON veya beklenmeyen şema durumunda anlaşılır bir Error fırlatır —
  // JSON.parse'ın kendi hatası (senkron SyntaxError) ve şema uyuşmazlığı burada
  // tek bir yerde yakalanıp kullanıcıya gösterilebilir bir Türkçe mesaja çevrilir
  // (bkz. çağıran taraf: MapWindow.jsx'in handleLoadDrawingsFile'ı).
  const validateJSON = (json) => {
    let parsed;
    try {
      parsed = typeof json === "string" ? JSON.parse(json) : json;
    } catch {
      throw new Error("File is not valid JSON — it may be corrupted or incomplete.");
    }
    if (!Array.isArray(parsed)) {
      throw new Error("Invalid drawing file: expected an array at the top level.");
    }
    if (!parsed.every(isValidDrawing)) {
      throw new Error("Invalid drawing file: one or more records have missing/invalid id/type/coordinates fields.");
    }
    return parsed;
  };

  const loadJSON = (json) => {
    drawings = validateJSON(json);
    counter = computeStartCounter(drawings);
    recordAudit("LOADED", "file", null, null, { count: drawings.length });
    notify();
  };

  const replaceFromAuthority = (nextDrawings) => {
    drawings = [...validateJSON(nextDrawings)];
    counter = computeStartCounter(drawings);
    notify("authority");
  };

  return {
    add, update, updateMany, remove, removeMany, clear, getAll, getByType, getHistory, subscribe,
    toJSON, validateJSON, loadJSON, replaceFromAuthority,
  };
}
