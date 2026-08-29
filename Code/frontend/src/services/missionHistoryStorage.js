import { HISTORY_CONFIG } from "../config/index.js";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

const DATABASE_NAME = "gcs-mission-history";
const DATABASE_VERSION = 1;
const STORE_NAME = "records";
export const MAX_STORED_RECORDS = HISTORY_CONFIG.maxStoredRecords;
export const MAX_PERSISTED_HISTORY_BYTES = HISTORY_CONFIG.maxPersistedHistoryBytes;
export const MAX_PERSISTED_RECORD_BYTES = HISTORY_CONFIG.maxPersistedRecordBytes;
const SAVE_DEBOUNCE_MS = HISTORY_CONFIG.saveDebounceMs;
const logger = createConsoleLogger("frontend", "mission_history_storage");

let databasePromise = null;
let saveTimer = null;
let pendingRecords = null;
let saveInProgress = null;

function indexedDbAvailable() {
  return typeof indexedDB !== "undefined";
}

function openDatabase() {
  if (!indexedDbAvailable()) return Promise.resolve(null);
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadMissionHistory() {
  const database = await openDatabase();
  if (!database) return [];
  const transaction = database.transaction(STORE_NAME, "readonly");
  const records = await requestResult(transaction.objectStore(STORE_NAME).getAll());
  return records.sort((a, b) => Number(b.startedAt) - Number(a.startedAt));
}

async function saveNow(records) {
  const database = await openDatabase();
  if (!database) return;
  const retained = selectRecordsForPersistence(records);
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    store.clear();
    retained.forEach(record => store.put(record));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export function selectRecordsForPersistence(records) {
  const retained = [];
  let retainedBytes = 0;
  for (const record of [...records]
    .sort((a, b) => Number(b.startedAt) - Number(a.startedAt))
    .slice(0, MAX_STORED_RECORDS)) {
    let recordBytes;
    try {
      recordBytes = new TextEncoder().encode(JSON.stringify(record)).byteLength;
    } catch {
      continue;
    }
    if (recordBytes > MAX_PERSISTED_RECORD_BYTES) continue;
    if (retainedBytes + recordBytes > MAX_PERSISTED_HISTORY_BYTES) continue;
    retained.push(record);
    retainedBytes += recordBytes;
  }
  return retained;
}

function flushPendingSaves() {
  if (saveInProgress) return;
  saveInProgress = (async () => {
    while (pendingRecords) {
      const next = pendingRecords;
      pendingRecords = null;
      await saveNow(next);
    }
  })().catch(error => {
    logger.warning(
      "history_persist.failed",
      "Mission history could not be persisted to browser storage.",
      { pendingRecordCount: pendingRecords?.length ?? 0, error },
    );
  }).finally(() => {
    saveInProgress = null;
    if (pendingRecords) flushPendingSaves();
  });
}

export function scheduleMissionHistorySave(records) {
  if (!indexedDbAvailable()) return;
  pendingRecords = records;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    flushPendingSaves();
  }, SAVE_DEBOUNCE_MS);
}
