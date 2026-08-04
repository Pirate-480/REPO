export const COORDINATED_MUTATION_SOURCE = "coordinated";

function createLane() {
  return {
    active: false,
    queuedBatch: null,
  };
}

function failedOutcome(error) {
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
}

export function createOperationalMutationCoordinator({ client, onPendingChange }) {
  const lanes = new Map();

  const laneFor = domain => {
    if (!lanes.has(domain)) lanes.set(domain, createLane());
    return lanes.get(domain);
  };

  const reconcileFailure = async outcome => {
    try {
      await client.refreshSnapshot();
      return outcome;
    } catch (error) {
      return { ...outcome, reconciliationError: failedOutcome(error).error };
    }
  };

  const drainLane = async (domain, lane) => {
    let pending = true;
    while (lane.queuedBatch) {
      const batch = lane.queuedBatch;
      lane.queuedBatch = null;
      let outcome;
      try {
        outcome = await client.mutate(batch.type, batch.payload);
      } catch (error) {
        outcome = failedOutcome(error);
      }
      if (!outcome.ok) {
        onPendingChange(domain, false);
        pending = false;
        outcome = await reconcileFailure(outcome);
      }
      batch.resolveReceipts.forEach(resolve => resolve(outcome));
      if (lane.queuedBatch && !pending) {
        onPendingChange(domain, true);
        pending = true;
      }
    }
    lane.active = false;
    if (pending) onPendingChange(domain, false);
  };

  const startLane = (domain, lane) => {
    lane.active = true;
    onPendingChange(domain, true);
    void drainLane(domain, lane);
  };

  const enqueue = (domain, type, payload) => {
    const lane = laneFor(domain);
    const receipt = new Promise(resolve => {
      if (lane.queuedBatch) {
        lane.queuedBatch = {
          type,
          payload,
          resolveReceipts: [...lane.queuedBatch.resolveReceipts, resolve],
        };
      } else {
        lane.queuedBatch = { type, payload, resolveReceipts: [resolve] };
      }
    });
    if (!lane.active) startLane(domain, lane);
    return receipt;
  };

  return {
    enqueue,
  };
}
