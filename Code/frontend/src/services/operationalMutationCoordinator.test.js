import { describe, expect, it, vi } from "vitest";
import { createOperationalMutationCoordinator } from "./operationalMutationCoordinator.js";

function deferred() {
  let resolve;
  const promise = new Promise(resolvePromise => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("operational mutation coordination", () => {
  it("keeps the in-flight replacement and coalesces queued replacements to the latest state", async () => {
    const firstMutation = deferred();
    const client = {
      mutate: vi.fn()
        .mockReturnValueOnce(firstMutation.promise)
        .mockResolvedValueOnce({ ok: true }),
      refreshSnapshot: vi.fn(),
    };
    const pendingChanges = [];
    const coordinator = createOperationalMutationCoordinator({
      client,
      onPendingChange: (domain, pending) => pendingChanges.push([domain, pending]),
    });

    const firstReceipt = coordinator.enqueue("fleet", "fleet.replace", { fleet: { version: 1 } });
    const secondReceipt = coordinator.enqueue("fleet", "fleet.replace", { fleet: { version: 2 } });
    const latestReceipt = coordinator.enqueue("fleet", "fleet.replace", { fleet: { version: 3 } });

    expect(client.mutate).toHaveBeenCalledTimes(1);
    firstMutation.resolve({ ok: true });
    await Promise.all([firstReceipt, secondReceipt, latestReceipt]);

    expect(client.mutate).toHaveBeenCalledTimes(2);
    expect(client.mutate.mock.calls[1]).toEqual([
      "fleet.replace",
      { fleet: { version: 3 } },
    ]);
    expect(pendingChanges).toEqual([
      ["fleet", true],
      ["fleet", false],
    ]);
  });

  it("refreshes authority before reporting a failed mutation", async () => {
    const refresh = deferred();
    const client = {
      mutate: vi.fn().mockResolvedValue({ ok: false, conflict: true, error: "conflict" }),
      refreshSnapshot: vi.fn().mockReturnValue(refresh.promise),
    };
    const pendingChanges = [];
    const coordinator = createOperationalMutationCoordinator({
      client,
      onPendingChange: (domain, pending) => pendingChanges.push([domain, pending]),
    });

    let receiptSettled = false;
    const receipt = coordinator.enqueue("fleet", "fleet.replace", { fleet: { entities: [] } })
      .then(outcome => {
        receiptSettled = true;
        return outcome;
      });
    await vi.waitFor(() => expect(client.refreshSnapshot).toHaveBeenCalledTimes(1));

    expect(receiptSettled).toBe(false);
    expect(pendingChanges).toEqual([
      ["fleet", true],
      ["fleet", false],
    ]);
    refresh.resolve();

    await expect(receipt).resolves.toMatchObject({
      ok: false,
      conflict: true,
    });
  });
});
