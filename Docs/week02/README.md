# Week 2 — UAV Summary, Swarm Operations and Telemetry Layer

Documentation package for Week 2 of Project-UAV, covering parent issue **#27** and sub-issues **#28–#30**. Unlike the Week 1 package (written before any code existed), this one was produced after implementation, by cross-referencing the PRD (`Project-UAV-PRD-v1.0-EN.md`, v1.0), the Original Notes and Expanded Requirements source documents against the three GitHub issues and the delivered code on `week02`.

## Status

- **Process:** two-phase gated development — a read-only Phase A baseline review and plan ([`phase-a-plan.md`](phase-a-plan.md)), approved by the repo owner, followed by Phase B implementation.
- **Exit criteria** (PRD §13 Week 2, item 2.10 / parent issue #27): formation commands functional; pointer lat/lon/DTED readout; dive-trajectory preview; full UAV summary panel; inter-swarm swap; alarm/fault display — all live-verified, see [`week02-signoff.md`](week02-signoff.md).

## Contents

| Document | Purpose |
|---|---|
| [`phase-a-plan.md`](phase-a-plan.md) | Baseline review, requirement traceability, architecture plan, assumptions, risk assessment and proposed file changes — produced *before* implementation began, per the project's gated-approval process. |
| [`requirements-traceability.md`](requirements-traceability.md) | PRD requirement ID ↔ issue mapping, with coverage status, produced *after* implementation |
| [`issue-mapping.md`](issue-mapping.md) | Per-issue (#27–#30) scope breakdown, PRD cross-check, gaps |
| [`implementation-plan.md`](implementation-plan.md) | Build order actually followed, and how it compares to a from-scratch plan |
| [`architecture-dependencies.md`](architecture-dependencies.md) | Four-layer architecture status update; new pure-data dependency chain; confirmed regression boundary |
| [`risk-and-performance-plan.md`](risk-and-performance-plan.md) | Week 2 risks, including a real formation-convergence bug found and fixed during live testing |
| [`acceptance-test-plan.md`](acceptance-test-plan.md) | Concrete verification steps per tool/feature and exit criterion |
| [`week02-signoff.md`](week02-signoff.md) | What was actually tested this session and the results — the Week 2 analogue of `week01-final-signoff.md` |

## Scope Summary

Parent issue #27 completes the UAV data-presentation layer and swarm-management features scaffolded in Week 1. The three sub-issues split this into: **#28** Formation Commands and Mouse Position (formation catalogue/eligibility/leader rules, pointer lat/lon/DTED readout, toggleable dive-trajectory preview), **#29** UAV Summary and Telemetry Panel (all seven PRD information groups, Centre UAV action), **#30** Inter-Swarm UAV Switching and Alarm/Fault Display (validated swap workflow, deterministic alarm/fault model).

## Repo State at Time of Writing

- Branch: `week02`, tracking `origin/week02`. Content-identical to `origin/dev` at the point this week's work began (confirmed via `git diff --stat origin/dev...HEAD` being empty before any Week 2 edits).
- Unlike Week 1 (a greenfield `Code/` directory), Week 2 built entirely on top of the working Week 1 codebase — every new file is additive, and the regression boundary in [`architecture-dependencies.md`](architecture-dependencies.md) lists exactly which Week 1 files received zero edits.
- `npm run build` passes cleanly with the full Week 2 addition set.

## Open Questions

Carried over from `phase-a-plan.md` §4, plus one newly surfaced while writing this package:

1. **Formation type names and spacing** — not specified anywhere in the PRD or notes. Implemented as the task specification's own fallback list (LINE/COLUMN/WEDGE/ECHELON_LEFT/ECHELON_RIGHT, 40 m spacing). Not yet formally ratified.
2. **Formation closing speed** (80 m/s) — invented, chosen only to exceed typical cruise speed. Not yet formally ratified.
3. **Fuel burn rate, wind model, centre of gravity** — all simulated placeholders with no source data. See `phase-a-plan.md` §4 for the specific values and reasoning.
4. **Alarm/fault thresholds** (15%/5% fuel, 2 s staleness) — invented, not sourced.
5. **Swarm centre-of-mass display (SWM-006, PRD §13 item 2.8)** — **not implemented.** Missed during Phase A planning (it doesn't appear in that document's traceability matrix at all), surfaced only while writing this retrospective package. Recommend a short follow-up task before Week 2 is considered fully closed — see [`implementation-plan.md`](implementation-plan.md) for a suggested approach.
6. **Reference dropdown scope** — PRD UAV-003e says "any marker or target"; only Targets are currently selectable. Small follow-up.
7. **Swap colour highlighting** — currently shown only inside the swap dialog, not as an on-map highlight of the two affected UAVs, which is closer to how the PRD's Mission Commander persona describes the requirement.
