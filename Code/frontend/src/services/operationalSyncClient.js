import { WS_RECONNECT_BACKOFF, BACKEND_CONFIG } from "../config/index.js";

const CACHE_KEY = "gcs.operational-state-cache.v1";
const CLIENT_ID_KEY = "gcs.operational-client-id.v1";
const BACKOFF_INITIAL_MS = WS_RECONNECT_BACKOFF.initialMs;
const BACKOFF_MAX_MS = WS_RECONNECT_BACKOFF.maxMs;
const BACKOFF_JITTER = WS_RECONNECT_BACKOFF.jitter;

export const OPERATIONAL_SYNC_STATUS = Object.freeze({
  IDLE: "IDLE",
  CONNECTING: "CONNECTING",
  SYNCING: "SYNCING",
  OPEN: "OPEN",
  RECONNECTING: "RECONNECTING",
  DEGRADED: "DEGRADED",
  CLOSED: "CLOSED",
});

function apiBaseUrl() {
  return import.meta.env.VITE_OPERATIONAL_API_URL
    || import.meta.env.VITE_BACKEND_API_URL
    || BACKEND_CONFIG.apiBaseUrl;
}

function wsBaseUrl() {
  return import.meta.env.VITE_OPERATIONAL_WS_URL
    || import.meta.env.VITE_BACKEND_WS_URL
    || BACKEND_CONFIG.wsBaseUrl;
}

function apiToken() {
  return import.meta.env.VITE_OPERATIONAL_API_TOKEN || "";
}

function storageRead(storage, key) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function storageWrite(storage, key, serialized) {
  try {
    storage?.setItem(key, serialized);
  } catch {
    // A cache/persistent client id is optional. The backend remains authority.
  }
}

function getClientId() {
  const existing = storageRead(window.sessionStorage, CLIENT_ID_KEY);
  if (existing) return existing;
  const created = crypto.randomUUID();
  storageWrite(window.sessionStorage, CLIENT_ID_KEY, created);
  return created;
}

function cachedWorkspace(workspaceId) {
  const serialized = storageRead(window.localStorage, CACHE_KEY);
  if (!serialized) return null;
  try {
    const cached = JSON.parse(serialized);
    return cached.workspaceId === workspaceId ? cached : null;
  } catch {
    return null;
  }
}

function applyDomain(state, event) {
  if (event.domain === "workspace") return event.state;
  if (event.domain === "runtime") return { ...state, ...event.state };
  return { ...state, [event.domain]: event.state };
}

function mutationDomain(type) {
  if (type === "runtime.replace") return "runtime";
  if (type === "bootstrap") return "workspace";
  return type.split(".")[0];
}

function domainState(state, domain) {
  if (domain === "workspace") {
    return {
      fleet: state?.fleet,
      drawings: state?.drawings,
    };
  }
  if (domain === "runtime") {
    return {
      aircraft: state?.aircraft,
      missions: state?.missions,
      commands: state?.commands,
      trails: state?.trails,
      simulation: state?.simulation,
    };
  }
  return state?.[domain];
}

function sameState(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function applyOperationalMessage(current, message) {
  if (message.kind === "snapshot") {
    if (current.authoritative && message.revision < current.revision) return current;
    return {
      revision: message.revision,
      state: message.state,
      authoritative: true,
      gapDetected: false,
    };
  }
  if (message.kind !== "event" || message.revision <= current.revision) return current;
  if (message.requiresSnapshot || message.revision !== current.revision + 1) {
    return { ...current, gapDetected: true };
  }
  return {
    revision: message.revision,
    state: applyDomain(current.state, message),
    authoritative: true,
    gapDetected: false,
  };
}

function snapshotUrl(baseUrl, workspaceId) {
  const url = new URL("/operational/snapshot", `${baseUrl}/`);
  url.searchParams.set("workspace_id", workspaceId);
  return url;
}

function websocketUrl(baseUrl, workspaceId, revision, authoritative) {
  const url = new URL("/ws/operational", `${baseUrl}/`);
  url.searchParams.set("workspace", workspaceId);
  if (authoritative) url.searchParams.set("since", String(revision));
  const token = apiToken();
  if (token) url.searchParams.set("token", token);
  return url;
}

function requestHeaders() {
  const token = apiToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function createOperationalSyncClient(options = {}) {
  const workspaceId = options.workspaceId
    ?? import.meta.env.VITE_OPERATIONAL_WORKSPACE_ID
    ?? "default";
  const originClientId = options.clientId ?? getClientId();
  const fetchRequest = options.fetchRequest ?? window.fetch.bind(window);
  const WebSocketConstructor = options.WebSocketConstructor ?? window.WebSocket;
  const cached = cachedWorkspace(workspaceId);
  let current = cached ?? { revision: 0, state: null, authoritative: false };
  let status = OPERATIONAL_SYNC_STATUS.IDLE;
  let lastError = null;
  let socket = null;
  let reconnectTimer = null;
  let backoffMs = BACKOFF_INITIAL_MS;
  let closed = false;
  let refreshPromise = null;
  let mutationChain = Promise.resolve();
  const listeners = new Set();

  const view = () => ({
    ...current,
    workspaceId,
    clientId: originClientId,
    status,
    lastError,
  });

  const notify = () => {
    if (current.authoritative) {
      storageWrite(window.localStorage, CACHE_KEY, JSON.stringify({
        workspaceId,
        revision: current.revision,
        state: current.state,
        authoritative: true,
      }));
    }
    listeners.forEach(listener => listener(view()));
  };

  const setStatus = (nextStatus, error = null) => {
    status = nextStatus;
    lastError = error;
    notify();
  };

  const replaceFromSnapshot = (snapshot) => {
    current = applyOperationalMessage(current, { kind: "snapshot", ...snapshot });
    setStatus(OPERATIONAL_SYNC_STATUS.OPEN);
  };

  const refreshSnapshot = () => {
    if (refreshPromise) return refreshPromise;
    const url = snapshotUrl(options.apiBaseUrl ?? apiBaseUrl(), workspaceId);
    refreshPromise = fetchRequest(url, { headers: requestHeaders() })
      .then(response => {
        if (!response.ok) throw new Error(`Operational snapshot failed (HTTP ${response.status}).`);
        return response.json();
      })
      .then(snapshot => {
        replaceFromSnapshot(snapshot);
        return snapshot;
      })
      .catch(error => {
        setStatus(OPERATIONAL_SYNC_STATUS.DEGRADED, error.message);
        throw error;
      })
      .finally(() => {
        refreshPromise = null;
      });
    return refreshPromise;
  };

  const applyEvent = (event) => {
    current = applyOperationalMessage(current, event);
    if (current.gapDetected) {
      refreshSnapshot().catch(() => {});
      return;
    }
    setStatus(OPERATIONAL_SYNC_STATUS.OPEN);
  };

  const applyServerMessage = (message) => {
    if (message.kind === "snapshot") {
      replaceFromSnapshot(message);
    } else if (message.kind === "replay") {
      message.events.forEach(applyEvent);
    } else if (message.kind === "event") {
      applyEvent(message);
    } else if (message.kind === "ready") {
      setStatus(OPERATIONAL_SYNC_STATUS.OPEN);
    } else if (message.kind === "resync_required") {
      refreshSnapshot().catch(() => {});
    }
  };

  const scheduleReconnect = () => {
    if (closed || reconnectTimer != null) return;
    status = OPERATIONAL_SYNC_STATUS.RECONNECTING;
    const jitter = backoffMs * BACKOFF_JITTER * (Math.random() * 2 - 1);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, Math.max(0, backoffMs + jitter));
    backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs * 2);
    notify();
  };

  const openSocket = () => {
    if (closed || socket) return;
    setStatus(OPERATIONAL_SYNC_STATUS.CONNECTING);
    const url = websocketUrl(
      options.wsBaseUrl ?? wsBaseUrl(),
      workspaceId,
      current.revision,
      current.authoritative,
    );
    socket = new WebSocketConstructor(url);
    socket.onopen = () => {
      backoffMs = BACKOFF_INITIAL_MS;
      setStatus(OPERATIONAL_SYNC_STATUS.SYNCING);
    };
    socket.onmessage = event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        setStatus(OPERATIONAL_SYNC_STATUS.DEGRADED, "Operational WebSocket sent invalid JSON.");
        socket?.close(4002, "invalid_json");
        return;
      }
      applyServerMessage(message);
    };
    socket.onerror = () => {};
    socket.onclose = () => {
      socket = null;
      scheduleReconnect();
    };
  };

  const sendMutation = async (type, payload, commandId, allowUnrelatedConflictRetry = true) => {
    if (!current.authoritative) {
      return { ok: false, error: "Operational state has not finished synchronizing." };
    }
    const domain = mutationDomain(type);
    const baseDomainState = domainState(current.state, domain);
    const url = new URL("/operational/mutations", `${options.apiBaseUrl ?? apiBaseUrl()}/`);
    let response;
    try {
      response = await fetchRequest(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...requestHeaders() },
        body: JSON.stringify({
          workspace_id: workspaceId,
          command_id: commandId,
          client_id: originClientId,
          expected_revision: current.revision,
          type,
          payload,
        }),
      });
    } catch (error) {
      setStatus(OPERATIONAL_SYNC_STATUS.DEGRADED, error.message);
      return { ok: false, error: error.message };
    }
    if (response.status === 409) {
      await refreshSnapshot();
      if (
        allowUnrelatedConflictRetry
        && sameState(baseDomainState, domainState(current.state, domain))
      ) {
        return sendMutation(type, payload, commandId, false);
      }
      return {
        ok: false,
        conflict: true,
        error: "Operational state changed before this update was accepted.",
      };
    }
    if (!response.ok) {
      let message = `Operational mutation failed (HTTP ${response.status}).`;
      try {
        const body = await response.json();
        if (body?.detail) message = typeof body.detail === "string" ? body.detail : message;
      } catch {
        // Keep the HTTP fallback.
      }
      setStatus(OPERATIONAL_SYNC_STATUS.DEGRADED, message);
      return { ok: false, error: message };
    }
    const event = await response.json();
    applyEvent(event);
    return { ok: true, event };
  };

  const mutate = (type, payload, commandId = crypto.randomUUID()) => {
    const run = () => sendMutation(type, payload, commandId);
    mutationChain = mutationChain.then(run, run);
    return mutationChain;
  };

  const connect = () => {
    if (socket || status === OPERATIONAL_SYNC_STATUS.CONNECTING) return;
    closed = false;
    openSocket();
  };

  const disconnect = () => {
    closed = true;
    if (reconnectTimer != null) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (socket) {
      socket.onclose = null;
      socket.close(1000, "client_closed");
      socket = null;
    }
    setStatus(OPERATIONAL_SYNC_STATUS.CLOSED);
  };

  return {
    connect,
    disconnect,
    mutate,
    refreshSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      listener(view());
      return () => listeners.delete(listener);
    },
    getSnapshot: view,
  };
}
