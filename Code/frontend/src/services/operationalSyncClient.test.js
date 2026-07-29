import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyOperationalMessage,
  createOperationalSyncClient,
  OPERATIONAL_SYNC_STATUS,
} from "./operationalSyncClient.js";

class FakeWebSocket {
  static instances = [];

  constructor(url) {
    this.url = String(url);
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.onopen?.();
  }

  message(payload) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  close(code = 1000, reason = "") {
    this.closed = { code, reason };
    this.onclose?.({ code, reason });
  }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

afterEach(() => {
  FakeWebSocket.instances = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useRealTimers();
});

describe("operational synchronization ordering", () => {
  it("applies snapshots, runtime domains, and contiguous events exactly once", () => {
    const snapshot = applyOperationalMessage(
      { revision: 0, state: null, authoritative: false },
      {
        kind: "snapshot",
        revision: 4,
        state: { fleet: { entities: [] }, aircraft: [] },
      },
    );
    const updated = applyOperationalMessage(snapshot, {
      kind: "event",
      revision: 5,
      domain: "runtime",
      state: { aircraft: [{ id: 12 }], missions: [{ id: "m1" }] },
    });
    const duplicate = applyOperationalMessage(updated, {
      kind: "event",
      revision: 5,
      domain: "aircraft",
      state: [{ id: 99 }],
    });
    const gap = applyOperationalMessage(updated, {
      kind: "event",
      revision: 7,
      domain: "aircraft",
      state: [{ id: 13 }],
    });

    expect(updated.state.aircraft).toEqual([{ id: 12 }]);
    expect(updated.state.missions).toEqual([{ id: "m1" }]);
    expect(duplicate).toBe(updated);
    expect(gap.gapDetected).toBe(true);
    expect(gap.revision).toBe(5);
  });

  it("sends expected revision and command id, then ignores its WebSocket echo", async () => {
    const fetchRequest = vi.fn().mockResolvedValue(jsonResponse(200, {
      kind: "event",
      revision: 1,
      domain: "fleet",
      state: { entities: [{ id: "aircraft-1" }] },
    }));
    const client = createOperationalSyncClient({
      clientId: "client-a",
      fetchRequest,
      WebSocketConstructor: FakeWebSocket,
      apiBaseUrl: "http://test.local",
      wsBaseUrl: "ws://test.local",
    });
    const views = [];
    client.subscribe(view => views.push(view));
    client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.message({
      kind: "snapshot",
      workspaceId: "default",
      revision: 0,
      state: { fleet: { entities: [] }, drawings: [] },
    });

    const result = await client.mutate(
      "fleet.replace",
      { fleet: { entities: [{ id: "aircraft-1" }] } },
      "00000000-0000-4000-8000-000000000001",
    );
    socket.message({
      kind: "event",
      revision: 1,
      domain: "fleet",
      state: { entities: [{ id: "wrong-echo" }] },
    });

    const requestBody = JSON.parse(fetchRequest.mock.calls[0][1].body);
    expect(requestBody.expected_revision).toBe(0);
    expect(requestBody.command_id).toBe("00000000-0000-4000-8000-000000000001");
    expect(result.ok).toBe(true);
    expect(client.getSnapshot().revision).toBe(1);
    expect(client.getSnapshot().state.fleet.entities[0].id).toBe("aircraft-1");
    expect(views.at(-1).status).toBe(OPERATIONAL_SYNC_STATUS.OPEN);
    client.disconnect();
  });

  it("refreshes after a stale-write conflict instead of overwriting authority", async () => {
    const fetchRequest = vi.fn()
      .mockResolvedValueOnce(jsonResponse(409, {
        detail: { currentRevision: 2 },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        workspaceId: "default",
        revision: 2,
        state: { fleet: { entities: [{ id: "server-winner" }] }, drawings: [] },
      }));
    const client = createOperationalSyncClient({
      clientId: "client-a",
      fetchRequest,
      WebSocketConstructor: FakeWebSocket,
      apiBaseUrl: "http://test.local",
      wsBaseUrl: "ws://test.local",
    });
    client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.message({
      kind: "snapshot",
      workspaceId: "default",
      revision: 1,
      state: { fleet: { entities: [] }, drawings: [] },
    });

    const result = await client.mutate(
      "fleet.replace",
      { fleet: { entities: [{ id: "stale-client" }] } },
      "00000000-0000-4000-8000-000000000002",
    );

    expect(result).toMatchObject({ ok: false, conflict: true });
    expect(client.getSnapshot().revision).toBe(2);
    expect(client.getSnapshot().state.fleet.entities[0].id).toBe("server-winner");
    client.disconnect();
  });

  it("retries a workspace replacement when only runtime state caused the conflict", async () => {
    const replacement = {
      fleet: { entities: [{ id: "operator-change" }] },
      drawings: [{ id: "zone-1" }],
    };
    const acceptedEvent = {
      kind: "event",
      revision: 3,
      domain: "workspace",
      state: {
        ...replacement,
        aircraft: [{ id: "runtime-update" }],
      },
    };
    const fetchRequest = vi.fn()
      .mockResolvedValueOnce(jsonResponse(409, { detail: { currentRevision: 2 } }))
      .mockResolvedValueOnce(jsonResponse(200, {
        workspaceId: "default",
        revision: 2,
        state: {
          fleet: { entities: [] },
          drawings: [],
          aircraft: [{ id: "runtime-update" }],
        },
      }))
      .mockResolvedValueOnce(jsonResponse(200, acceptedEvent));
    const client = createOperationalSyncClient({
      clientId: "client-a",
      fetchRequest,
      WebSocketConstructor: FakeWebSocket,
      apiBaseUrl: "http://test.local",
      wsBaseUrl: "ws://test.local",
    });
    client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.message({
      kind: "snapshot",
      workspaceId: "default",
      revision: 1,
      state: { fleet: { entities: [] }, drawings: [], aircraft: [] },
    });

    const result = await client.mutate(
      "workspace.replace",
      replacement,
      "00000000-0000-4000-8000-000000000003",
    );

    expect(result.ok).toBe(true);
    expect(fetchRequest).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchRequest.mock.calls[2][1].body).expected_revision).toBe(2);
    client.disconnect();
  });

  it("closes malformed WebSocket JSON with an application-valid code", () => {
    const client = createOperationalSyncClient({
      clientId: "client-a",
      fetchRequest: vi.fn(),
      WebSocketConstructor: FakeWebSocket,
      apiBaseUrl: "http://test.local",
      wsBaseUrl: "ws://test.local",
    });
    client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();

    socket.onmessage({ data: "{" });

    expect(socket.closed).toEqual({ code: 4002, reason: "invalid_json" });
    expect(client.getSnapshot().status).toBe(OPERATIONAL_SYNC_STATUS.RECONNECTING);
    expect(client.getSnapshot().lastError).toBe("Operational WebSocket sent invalid JSON.");
    client.disconnect();
  });
});
