# Issue Mapping — Week 1 (#20–#26)

Per-issue breakdown: stated scope, PRD cross-reference, and identified gaps or clarification needs. See [`requirements-traceability.md`](requirements-traceability.md) for the full ID-level matrix.

---

## #20 — Week 1: Basic Maps and Tools (parent)

**Stated scope:** Map, five-tool basic toolset, swarm visualization (five-UAV example), multi-group coloring, UAV density representation, camera-view panel.

**PRD cross-reference:** SYS-001, SYS-005, SYS-009, UI-001, §4.1 (in-scope list), §13 Week 1 deliverables 1.1–1.11.

**Gaps:**
- UI-002 (collapsible tool panel) and UI-009 (≥40% map visible while any panel is open) aren't owned by any sub-issue — should be treated as #20's responsibility since it's the umbrella "main screen" issue.
- No issue explicitly scopes the initial project scaffold (React + Vite + CesiumJS setup) even though #26 lists it as a blocking dependency. Recommend treating scaffold setup as the first task under #20.
- R-03's Week-1 validation (bundle size / load time via Vite code-splitting) has no explicit owner; logically belongs here.
- OQ-09 (browser/OS compatibility targets) is a Week-1-resolution open question relevant to this issue's "browser-accessible" requirement.

---

## #21 — Selection Tool

**Stated scope:** Click-select UAVs/targets/drawings; middle-click-drag panning; circular multi-select drag; distinct selected-state visuals; direct selected UAVs to a map location; right-click cancels active tool → reactivates Select.

**PRD cross-reference:** SEL-001–SEL-007, SYS-006, INT-002 (right-click cancel).

**Clarifications needed:**
- **Middle-drag-pan is listed as this issue's scope**, but PRD INT-003/SEL-006 specify it as a *global* rule applying to all five tools, not Select-specific. Recommend building it once at the map/interaction layer and having every tool module simply not intercept it, rather than re-implementing per tool.
- **Right-click-cancel** is correctly scoped as global behavior here ("from every tool state" in the acceptance criteria) — but see #22/#23 below for how this interacts with those tools' own right-click behaviors on existing objects.
- This issue depends on #26 for there being UAV entities to select in the first place — see [`implementation-plan.md`](implementation-plan.md).

---

## #22 — Ruler Tool

**Stated scope:** Linear distance, circular area, and polygon area measurement; distance in meters; area in m²; right-click delete via context menu.

**PRD cross-reference:** RUL-001–RUL-005.

**Clarifications needed:**
- RUL-006 (live-updating label while placing vertices) and RUL-007 (multiple concurrent, non-persistent measurements per session) are PRD Should-Have items not explicitly named in this issue's acceptance criteria. Confirm whether they're in scope for Week 1 or deliberately deferred.
- **Right-click here means "open delete context menu on an existing measurement,"** which is a different semantic than #21's "right-click cancels the active tool." Both are valid PRD behaviors (RUL-005 vs. SYS-006) but the disambiguation rule (hit-test the object under the cursor: object → context menu, empty map → cancel tool) isn't written down anywhere. Needs a decision before implementation — see [`README.md`](README.md) open question #2.

---

## #23 — Target Tool

**Stated scope:** Click to define a target; three priority levels (Low, Important, Critical); Target Details view with name, color, location, WGS84 coordinates, EGM96 coordinates, latitude, longitude, altitude, priority; save/delete; right-click to view/update details.

**PRD cross-reference:** TGT-001–TGT-008.

**Clarifications needed:**
- **Field list likely has redundancy.** The PRD glossary defines WGS84 as the horizontal (lat/lon) reference and EGM96 as the vertical (altitude) datum. The issue lists five separate fields — "WGS84 coordinates," "EGM96 coordinates," "Latitude," "Longitude," "Altitude" — three of which may just be restating the other two. Needs a concrete field-by-field UI spec (see [`README.md`](README.md) open question #4) before the Target Details panel is built.
- **Schedule conflict with OQ-05.** The PRD's own open-questions list (OQ-05) asks "should the vertical datum be EGM96?" and targets **Week 3** for resolution — but this issue requires displaying EGM96 coordinates in **Week 1**. Recommend proceeding with EGM96 as specified (it's the PRD's stated default) but flagging that any Week 3 reversal would require revisiting the Target Details panel.
- Right-click here means "open the Target Details panel for editing," consistent with #22's "hit an object → contextual action" pattern, reinforcing the disambiguation rule above.

---

## #24 — Drawing Tool

**Stated scope:**
- *Route:* polyline/polygon/circular drawings; Route Details (name, point locations, WGS84/EGM96 coordinates); route reversal; save/delete; total length calculation.
- *Area:* name, color, icon, pattern/hatch option, size in m².

**PRD cross-reference:** DRW-001–DRW-011, DRW-013–DRW-015, DRW-017. DRW-016/MSN-008 (the "Circle *command*" that references a drawn circle) is correctly excluded — that's a Week 3 deliverable (PRD §13, item 3.7), and this issue only covers drawing the circle, not commanding a UAV to it.

**Clarifications needed:**
- DRW-012 (area size auto-recalculated whenever the polygon geometry changes) isn't explicitly stated but should be treated as implicit in "editing" support.
- Deletion mechanism for routes/areas isn't specified as right-click (like #22) or via the Details panel's Delete button (also valid per DRW-006). For consistency with #22/#23's pattern, recommend right-click-on-object for delete, panel button as a secondary path.
- Depends on OQ-03 (persistence mechanism) being resolved before "save" can be meaningfully implemented.

---

## #25 — Expander: Basic Timeline Panel

**Stated scope:** Expander button opens/closes a timeline panel; Week 1 delivers only the skeleton (empty timeline/list structure); full mission assignment is explicitly out of scope until Week 4.

**PRD cross-reference:** TML-001, PRD §13 item 1.7 ("Expander/Timeline (scaffold)"). This is fully consistent — the PRD's own six-week plan defers TML-002 through TML-009 (accordion, task add, drag-drop reorder, history distinction) to later weeks even though they're listed without a week tag in §9.7.

**Clarifications needed:** None identified. This is the lowest-risk, most clearly-scoped issue in Week 1 — good candidate for a buffer task if the schedule gets tight (see [`implementation-plan.md`](implementation-plan.md)).

---

## #26 — Swarm Visualization

**Stated scope:** Sample flight with ≥5 UAVs; multiple swarm groups; per-group coloring; swarm summary in a screen corner; density/aggregate-label representation when UAVs overlap or are too distant to render individually; camera-view panel with enlargement and map/camera swap. **Blocked by:** Architecture Infrastructure — Four Layers. **Related risk:** R-03 — "Performance at a scale of 250 UAVs."

**PRD cross-reference:** SWM-001, SWM-009, UI-005 (clustering), UI-003 (summary), CAM-001–CAM-004, §11.1 (four-layer architecture).

**Clarifications needed:**
- **The architecture blocker (§11.1) has no owning issue.** In practice this means the base React+Vite+CesiumJS render loop (Layer 1) must exist — logically part of #20 — before this issue can start. See [`architecture-dependencies.md`](architecture-dependencies.md) for what's actually required at Week 1 vs. deferred to Week 3.
- **The R-03 risk reference appears mislabeled.** In the PRD risk register, **R-03** is "CesiumJS bundle size causes unacceptable initial page load time" (targeted for Week 1 validation) — not 250-UAV-scale performance. The 250-UAV performance risk is actually **R-02**, and it's targeted for **Week 5** validation (250 UAVs won't exist in the system until the simulator integration in Week 3+). At Week 1's actual scale (5 UAVs), neither R-02 nor R-03-as-mislabeled is truly urgent, but R-03-as-literally-written (bundle size) *is* relevant now. Recommend confirming with the issue author which risk they meant — see [`risk-and-performance-plan.md`](risk-and-performance-plan.md).
- **Demo data shape.** Parent issue #20's exit criteria says "multiple swarm groups... must be supported," but PRD SWM-001 only mandates "a sample five-UAV swarm flight" (singular). Recommend the Week 1 demo data include at least two small groups (e.g., 3+2) rather than one group of five, so multi-group coloring is actually demonstrated, not just architecturally possible.
- R-04 (define a minimum of 8–10 perceptually distinct, accessible colors, validate in Week 1) and OQ-06 (max simultaneous swarms — needed to size that palette) aren't explicit acceptance criteria here but are direct inputs to "group coloring."
