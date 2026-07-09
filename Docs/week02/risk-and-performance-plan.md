# Risk and Performance Plan — Week 2

## Top Risk, Realized: Formation Motion Correctness

Unlike Week 1's top risk (timeline compression — a scheduling risk), Week 2's biggest risk was a **correctness** risk flagged in advance in `phase-a-plan.md` §5 ("Formation motion vs. existing orbit model... highest regression-risk single change in Week 2") — and it materialized during live testing, not just in theory.

### What happened

While verifying formation convergence, distance-to-leader was observed to do one of two wrong things depending on conditions:

1. **Snap instantly to the target** when the simulation tick's `dt` was large (confirmed live: a backgrounded/throttled browser tab is enough to trigger this) — a direct violation of the "no teleportation" design goal repeated throughout this project's interaction model (SYS-006 lineage, INT-007, and this week's own formation requirement).
2. **Never converge at all** under normal, healthy 30 Hz ticking — distance sat flat instead of closing.

### Root causes (found via direct simulation instrumentation, not just code reading)

- **Case 1** — the original follower-tracking formula was a percentage-of-remaining-distance blend (`lat += (target - lat) * min(1, dt * rate)`). Any single large `dt` pushes the blend factor to 1, snapping the follower to the target in one frame.
- **Case 2** — the natural-orbit position loop unconditionally overwrote every UAV's `lat`/`lon` every tick, including formation followers, silently discarding the small step the formation pass had just applied before it could accumulate.

### Fix and re-verification

Replaced the percentage blend with a bounded real-world closing speed (`FORMATION_CLOSING_SPEED_MPS = 80`, comfortably faster than any swarm's 26–32 m/s cruise speed) and excluded formation followers from the orbit-reset loop so their incremental progress persists tick-to-tick. Re-verified live by polling `fleetRef` state directly over a 12+ second window: distance decreased monotonically (~3114 m → 1342 m → exact 40 m/80 m target, held stable thereafter) with Bravo (the uninvolved swarm) unaffected throughout.

**Lesson for future weeks:** a risk item flagged as "validate in isolation" in a Phase A plan is not satisfied by "the code looks right" — this bug was invisible from source-reading alone and only surfaced by directly instrumenting the running simulation and polling real values over time.

## PRD Risk Register — Items Relevant to Week 2

| ID | Risk | Week 2 Relevance | Status |
|---|---|---|---|
| R-04 | Six or more swarms exhaust the perceptually distinct colour palette | Not newly triggered — Week 2 didn't add swarms, and the `SwarmSummary`/`FormationPanel` alert badges reuse the existing `getSwarmColor` palette from Week 1. | No action needed this week. |
| R-11 | Real-time dive-trajectory preview introduces 30 Hz overhead degrading 250-UAV performance | Directly relevant — `DiveProjectionLayer.jsx` is exactly this feature. Mitigated exactly as the PRD specifies: applies only to the selected UAV (never all UAVs), off by default (`diveEnabled` starts `false`). | Mitigated per PRD's own R-11 strategy; not independently load-tested (no 250-UAV scenario exists until Week 5). |
| R-10 | Immediate Dive accidentally issued to the wrong swarm/UAV | **Not yet applicable.** Week 2 has no "Immediate Dive" mission *command* (DIVE-001) — only the standing preview. R-10 becomes live risk in Week 4 when the command itself is built. | Deferred to Week 4, correctly. |
| R-06 | Circular drag selection conflicts with middle-button pan | Re-confirmed low-risk this week: zero edits to `useCircularSelect.js`/`useGlobalCancelAndPan.js` (see [`architecture-dependencies.md`](architecture-dependencies.md)). | No new exposure. |

## New Risks Identified This Week (Not in the PRD's Register)

| Risk | Description | Why It Matters | Status |
|---|---|---|---|
| Formation-motion teleport/stall (see above) | Percentage-blend + unconditional orbit-reset combination | Directly contradicts the "no accidental/uncontrolled large-scale motion" design principle (PRD §2.3 principle 3) | **Fixed and re-verified this session.** |
| Backgrounded-tab timer throttling exposes `dt`-sensitive logic | Chromium (and this Electron-based test environment) throttles `setInterval` for inactive tabs, producing large, irregular `dt` values | Any future feature using a percentage-of-remaining-distance or similar `dt`-scaled blend is at risk of the same failure mode; the fix pattern here (bound by real-world speed, not by percentage) should be the default going forward | Documented as a standing implementation note for future formation-like features. |
| Swap doesn't rekey formation membership cleanly if left alone | An in-progress formation for either affected swarm could reference a member/leader that's no longer accurate after a swap | Mitigated: `handleSwapUavs` in `App.jsx` explicitly clears any active formation for both affected swarms rather than leaving it stale | Mitigated by design, live-verified (swap while a formation was active correctly cleared it). |
| Right-click/middle-click regression coverage gap | Synthetic right-click dispatch is unreliable in this session's preview browser (same limitation Week 1's `week01-final-signoff.md` documented) | Right-click/middle-click logic received zero edits this week, so risk is low by inspection, but wasn't re-exercised live | Recommend a manual click-through pass before treating Week 2 as fully closed — see [`acceptance-test-plan.md`](acceptance-test-plan.md). |

## Performance Notes Specific to Week 2

Week 2 still operates at Week 1's small, static scale (5 UAVs, no WebSocket) — the PRD's 250-UAV/30 Hz performance targets (PERF-001–007) remain untested until Week 5, correctly. The one new per-tick cost this week is the formation-follower pass (`stepFleet`'s second loop) — bounded to `O(members-in-formation)` per active formation, not `O(n²)`, so it scales the same way the existing clustering-risk note in Week 1's plan already flagged as the thing to watch at 250 UAVs.
