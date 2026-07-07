# Week 1 — Basic Maps and Tools

Planning package for Week 1 of Project-UAV (Swarm Operations C2 Interface), covering parent issue **#20** and sub-issues **#21–#26**. This package was produced before any implementation work started, per the project's review process, by cross-referencing the PRD (`Docs/[EN]/PRD - Product Requirement Document/Readme.md`, v1.0) against the six GitHub issues.

## Status

- **Due date:** 2026-07-05 (1-day buffer to 2026-07-06)
- **Entry criteria:** Project started; team access ready. Both met.
- **Exit criteria** (from parent issue #20):
  - Map renders successfully.
  - Select, Ruler, Target, Drawing, and Expander tools all work.
  - At least five UAVs visualized as swarms.
  - Multiple swarm groups, group coloring, and UAV density representation supported.

See [`risk-and-performance-plan.md`](risk-and-performance-plan.md) for why the timeline itself is the top risk this week.

## Contents

| Document | Purpose |
|---|---|
| [`requirements-traceability.md`](requirements-traceability.md) | PRD requirement ID ↔ issue mapping, with coverage status |
| [`issue-mapping.md`](issue-mapping.md) | Per-issue (#20–#26) scope breakdown, PRD cross-check, gaps |
| [`implementation-plan.md`](implementation-plan.md) | Recommended build order and rationale |
| [`architecture-dependencies.md`](architecture-dependencies.md) | Four-layer architecture, what's needed now vs. deferred, blockers |
| [`risk-and-performance-plan.md`](risk-and-performance-plan.md) | Week 1 risks and mitigation owners |
| [`acceptance-test-plan.md`](acceptance-test-plan.md) | Concrete verification steps per tool and exit criterion |

## Scope Summary

Parent issue #20 requires the main screen to include: a map, the five-tool basic toolset (Select, Ruler, Target, Drawing, Expander), swarm visualization using a five-UAV example flight, multiple-group coloring, UAV density representation, and a camera-view panel. The six sub-issues split this into: #21 Selection Tool, #22 Ruler Tool, #23 Target Tool, #24 Drawing Tool, #25 Expander (timeline skeleton only — full timeline is Week 4), #26 Swarm Visualization (blocked by the four-layer architecture setup).

## Repo State at Time of Writing

- Branch: `week01`, created from `origin/week01`. That branch's tree was completely empty (no tracked files at all) before this documentation was added.
- `Code/` is empty across the repo — this is a greenfield implementation.
- Source PRD used: the Markdown version, since the `.docx`/`.pdf` twins could not be parsed in this environment; content is confirmed identical across formats.

## Six Consolidated Open Questions

These need a decision from the user/team; each doc below flags where it matters and records the working assumption used in the meantime:

1. Merge target for `week01`: `dev` or `main`? 
- The branch will be merged into dev branch.

2. Right-click disambiguation: hit-test object-under-cursor (context menu) vs. empty map (cancel tool) — confirm this is the intended rule.
- **Implemented as:** cancel-in-progress-drawing always takes priority first (regardless of what's under the cursor); only when nothing is in progress does it fall through to hit-testing an object (opens that object's details) or, if nothing relevant is under the cursor either, ensures Select is active. This matches issue #23's own clarification note ("context menu when hovering over object, tool cancellation on empty map"). Not yet formally ratified by the team — flagging as a de facto decision, not a user sign-off.

3. Issue #26's "R-03" reference — did the author mean R-02 (250-UAV performance, Week 5) or R-03 as literally written (bundle size/load time, Week 1)?
- **Resolved during issue analysis (see #26's own updated description):** confirmed as a documentation error — R-03 is the CesiumJS bundle-size/load-time risk (Week 1 scope), R-02 is the 250-UAV performance risk (Week 5 scope). Issue #26 was updated to reference the correct risk.

4. Target Details field list — are "WGS84 coordinates" / "EGM96 coordinates" separate composite fields, or is the intent atomic Lat/Lon/Alt fields with WGS84/EGM96 as datum labels?
- **Implemented as:** atomic fields — editable lat/lon (WGS84) and a separate altitude field. The altitude is plain WGS84 ellipsoidal height; no EGM96 geoid conversion is implemented anywhere in this codebase, and the UI says so explicitly (a form hint reads "WGS84 ellipsoidal height — EGM96 conversion not yet implemented") rather than mislabeling the value. Not yet formally ratified — if the team wants true EGM96 vertical datum conversion, that is unimplemented work, not a relabeling.

5. OQ-03 persistence mechanism for save/delete (localStorage vs. IndexedDB vs. stub REST API)?
- **Implemented as: `localStorage`**, via a single JSON blob under the key `project-uav-week01:drawings` (`Code/src/store/drawingStore.js`). Rationale: Week 1 has no backend (PRD §4.2 explicitly puts server-side storage out of scope for the whole project), IndexedDB's async API adds real complexity with no benefit at this data volume (a few hundred small drawing objects at most), and a plain synchronous localStorage read/write keeps the store trivially simple while still satisfying SAVE-001–007/KYT-001–007 (save, reload, per-object delete, and explicit save-error feedback are all implemented against it). Ruler measurements are the one deliberate exception — RUL-007 requires them to be session-only, so `persist()` filters `type: "measurement"` out before writing to `localStorage`, while they remain fully usable in-memory for the rest of the session. **This is a de facto engineering decision made to unblock implementation, not a ratified team decision — issue #45 explicitly requires this decision to be made and documented by the team; recommend formal sign-off before Week 2.**

6. Should the Week 1 demo show a single 5-UAV group, or 2+ groups to prove multi-group coloring?
- Yes, this is enough for now.
