# Risk and Performance Plan — Week 1

## Top Risk: Timeline Compression

This plan was written on **2026-07-03**; Week 1 is due **2026-07-05** (1-day buffer to **2026-07-06**). That's roughly **2–3 days** to deliver the scaffold, all five tools, swarm visualization, and the timeline skeleton. This isn't a PRD risk-register entry, but it's the largest practical risk to Week 1 and should drive prioritization — see the descoping fallback in [`implementation-plan.md`](implementation-plan.md).

## PRD Risk Register — Items Relevant to Week 1

| ID | Risk | Prob. / Impact | Week 1 Relevance | Mitigation Owner |
|---|---|---|---|---|
| R-03 | CesiumJS bundle size causes unacceptable initial page load time | Low / Med | **Directly targeted for Week 1 validation** in the PRD. Use Vite code-splitting and dynamic imports; check load time once the scaffold exists. | Unassigned — recommend #20 |
| R-04 | Six or more swarms exhaust the perceptually distinct color palette | Med / Med | **Directly targeted for Week 1**: define a minimum of 8–10 distinct, accessible colors now, even though the full 6-swarm validation scenario is Week 5. | Unassigned — recommend #26 |
| R-06 | Circular drag selection conflicts with middle-button pan | Low / Med | Directly relevant to #21. Mitigated only by strict separation of mouse-button handling (INT-003, SEL-006) and enforced via code review — there's no automated test for this in the PRD's test plan. | #21, enforced in review |
| R-02 | 250-UAV performance target not achievable due to React re-render overhead | Med / High | **Not yet relevant at Week 1 scale** (5 UAVs, no live telemetry). Targeted for Week 5 validation. Included here only because #26 appears to reference it under the label "R-03" — see below. | Week 5 (not Week 1) |

## Issue #26's Risk Reference Needs Confirmation

Issue #26 states: *"Related risk: R-03 — Performance at a scale of 250 UAVs."* Cross-checking the PRD risk register:

- **R-03** (as defined in the PRD) is about **CesiumJS bundle size / initial load time**, not 250-UAV runtime performance. It's genuinely a Week 1 concern.
- **R-02** is the risk actually described by "performance at a scale of 250 UAVs" — and it's targeted for **Week 5** validation, since 250 live UAVs won't exist until the simulator integration lands in Week 3+.

At Week 1's actual scale (5 static UAVs), R-02 isn't yet testable, but R-03-as-literally-written *is* — and is more relevant to what Week 1 can actually validate. Recommend confirming with whoever wrote #26 which risk they intended, so the team validates the right thing this week rather than assuming a 250-UAV load test is somehow in scope now. See [`README.md`](README.md) open question #3.

## Additional Risks Not in the PRD's Register (Derived From This Analysis)

| Risk | Description | Why It Matters |
|---|---|---|
| Dual right-click semantics | #21 defines right-click as "cancel tool → Select." #22/#23 define right-click on an *existing* object as "open context menu / edit panel." No issue states the disambiguation rule (hit-test object-under-cursor vs. empty map). | Could cause inconsistent behavior across tools if each is built independently without a shared rule. See [`issue-mapping.md`](issue-mapping.md). |
| OQ-03 left unresolved | The persistence mechanism (localStorage / IndexedDB / stub REST API) is targeted for resolution by end of Week 1, but isn't owned by any issue. | Blocks the save/delete acceptance criteria on #23 and #24 if not decided early — a late decision here risks last-day rework. |
| Architecture scaffold has no explicit owner | #26 lists "Architecture Infrastructure — Four Layers" as a blocker, but no issue itemizes building it. | If untracked, this foundational work risks being deprioritized in favor of the more visible tool issues, which would actually block those same issues from being demoable. |

## Performance Notes Specific to Week 1

Week 1 operates at a small, static scale (5 UAVs, no WebSocket), so the PRD's 30 Hz / 5 Hz refresh architecture (Layers 3–4, §11.1) isn't load-bearing yet. The one performance item that **is** load-bearing now is R-03 (bundle size/load time) — recommend a simple manual check (time-to-interactive on a clean load) once the scaffold exists, per the PRD's own Week 1 target for this risk.
