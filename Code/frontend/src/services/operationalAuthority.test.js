import { describe, expect, it } from "vitest";
import { applyOperationalMessage } from "./operationalSyncClient.js";
import { changedAuthorityDomains } from "./operationalAuthority.js";

describe("operational authority domain changes", () => {
  it("does not classify runtime-only events as Fleet or drawing changes", () => {
    const initial = applyOperationalMessage(
      { revision: 0, state: null, authoritative: false },
      {
        kind: "snapshot",
        revision: 4,
        state: {
          fleet: { entities: [{ id: "gcs-1" }] },
          drawings: [{ id: "zone-1" }],
          aircraft: [],
        },
      },
    );
    const runtimeUpdate = applyOperationalMessage(initial, {
      kind: "event",
      revision: 5,
      domain: "runtime",
      state: { aircraft: [{ id: "live-1" }] },
    });

    expect(changedAuthorityDomains(initial.state, runtimeUpdate.state)).toEqual(new Set());
    expect(runtimeUpdate.state.fleet).toBe(initial.state.fleet);
    expect(runtimeUpdate.state.drawings).toBe(initial.state.drawings);
  });

  it("identifies initial authority and later domain-specific replacements", () => {
    const state = { fleet: { entities: [] }, drawings: [] };
    expect(changedAuthorityDomains(null, state)).toEqual(new Set(["fleet", "drawings"]));

    const nextState = { ...state, fleet: { entities: [{ id: "swarm-1" }] } };
    expect(changedAuthorityDomains(state, nextState)).toEqual(new Set(["fleet"]));
  });
});
