# Implementation Plan — Week 1

## Timeline Note

This plan was written on **2026-07-03**. Week 1 is due **2026-07-05**, with a 1-day buffer to **2026-07-06** — roughly **2–3 days** to deliver the full scope: scaffold, five tools, swarm visualization, and the timeline skeleton. Sequencing below is chosen to unblock parallel work as fast as possible, not to do everything serially, and includes a descoping fallback if time runs out.

## Recommended Build Order

### 1. Scaffold (part of #20)
React + Vite + CesiumJS project setup; base 2.5D map render. Resolve **OQ-09** (browser/OS targets) and validate **R-03** (bundle size / load time via code-splitting) immediately, since both are explicitly targeted for Week 1 and get harder to fix the more is built on top. This unblocks every other issue.

### 2. Swarm Visualization (#26)
5-UAV sample data — structured as **at least two small groups** (e.g., 3+2), not one group of five, so multi-group coloring is actually demonstrated (see [`issue-mapping.md`](issue-mapping.md) §26). Resolve the color-palette question (**R-04**: 8–10 distinct, accessible colors; **OQ-06**: max simultaneous swarms) before finalizing the palette. Add density/clustering (UI-005) and a camera-panel placeholder. This needs to land before Select is meaningful, since there's nothing to select otherwise.

### 3. Select Tool (#21)
Click select, circular-drag select, selected-state highlighting, direct-to-location. Build the **global** right-click-cancel-to-Select and middle-drag-pan mechanisms here, but at the map/interaction layer rather than nested inside the Select tool module specifically — #22/#23/#24 all need to hook into the same cancel behavior.

### 4. Ruler, Target, Draw (#22, #23, #24) — parallelizable
These three are largely independent of each other and of #26 (they operate on drawings/targets/measurements, not UAVs), so they're good candidates to split across contributors once step 3's shared interaction layer exists. Before wiring up Save:
- Resolve **OQ-03** (persistence mechanism) — blocks the save/delete acceptance criteria on #23 and #24.
- Nail down the Target Details field list (see [`issue-mapping.md`](issue-mapping.md) §23) before building that panel, to avoid rework.

### 5. Expander/Timeline scaffold (#25)
Lowest effort, lowest risk, no dependencies. Good fit for a gap in the schedule, including doing it last as a buffer task if other work overruns.

### 6. Cross-tool pass
Reconcile the right-click semantics across all tools (empty map → cancel active tool; existing object → contextual menu/edit — see the open question in [`README.md`](README.md)), and walk the right-click-cancellation matrix end-to-end (equivalent to PRD acceptance criterion AC-08) across all five tools before calling Week 1 done.

## If Time Runs Out

The PRD marks the Camera Panel (CAM-001–CAM-004) as **Should-Have [S]**, not Must-Have [M] — unlike the five tools and swarm visualization, which are all Must-Have. It's the safest item to descope under time pressure: a static placeholder panel satisfies #20's literal "camera-view panel" exit criterion without needing full enlarge/swap polish. RUL-006/RUL-007 (live label updates, multiple concurrent measurements) are similarly Should-Have and can be trimmed from Ruler if needed.

## Explicit Non-Goals for Week 1

Per the PRD's six-week plan and the issues' own scoping, the following are correctly **out of scope** this week and should not be pulled forward:
- Full timeline functionality (task assignment, drag-and-drop reorder, history) — Week 4.
- The "Circle" mission command referencing a drawn circle — Week 3 (only drawing the circle is in scope now).
- WebSocket/simulator integration, live telemetry, 250-UAV performance validation — Weeks 3 and 5.
- Formation commands, UAV swap, centre-of-mass display, "Centre UAV" action — Week 2.
