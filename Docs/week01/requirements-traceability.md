# Requirements Traceability Matrix — Week 1

Maps PRD v1.0 requirement IDs to the GitHub issue(s) that implement them, for parent issue **#20** and sub-issues **#21–#26**. PRD section references point to `Docs/[EN]/PRD - Product Requirement Document/Readme.md`.

## Legend

- ✅ Covered — requirement is addressed by an issue's stated scope/acceptance criteria
- ⚠️ Partial / Gap — requirement is only partly covered, or has no clear owning issue
- ➖ Out of scope (correctly) — requirement belongs to a later week and is correctly excluded from Week 1 issues

## Matrix

| PRD ID(s) | Requirement Topic | Issue | Status |
|---|---|---|---|
| SYS-001, SYS-005, SYS-009, UI-001, §4.1, §13 (1.1) | Core 2.5D map, browser SPA, React+Vite+CesiumJS foundation | #20 (parent) | ✅ |
| UI-002 (collapsible tool panel), UI-009 (≥40% map visible under any open panel) | Panel/layout mechanics | *none* | ⚠️ No sub-issue explicitly owns this — see [`issue-mapping.md`](issue-mapping.md) §Gaps |
| SEL-001–SEL-007 | Click select, circular-drag select, selected-state highlight, direct-to-location, swarm-panel sync | #21 | ✅ |
| INT-001–INT-007, SYS-006 | Global mouse model: right-click-cancel-to-Select (all tools), middle-drag-pan (all tools), live drawing preview | #21 (right-click cancel only, stated as Select-tool scope) | ⚠️ Partial — INT-003/SEL-006 (middle-drag-pan) is a global rule but only appears under #21's scope |
| RUL-001–RUL-005 | Linear/circular/polygon measurement, m/m² display, right-click delete | #22 | ✅ |
| RUL-006 (live label update while placing vertices), RUL-007 (multiple concurrent, non-persistent measurements) | Should-Have polish | #22 (not explicit in stated acceptance criteria) | ⚠️ Minor gap — confirm in/out of scope for Week 1 |
| TGT-001, TGT-002, TGT-004–TGT-008 | Target creation on click, 3 priority levels, save/delete, right-click edit, persistent until deleted, commandable later | #23 | ✅ |
| TGT-003 | Target Details panel fields: name, color, location (WGS84/EGM96), priority | #23 | ⚠️ Needs clarification — issue lists 5 fields (WGS84 coords, EGM96 coords, Lat, Lon, Alt) that likely overlap; see [`issue-mapping.md`](issue-mapping.md) §23 |
| DRW-001–DRW-011, DRW-013–DRW-015, DRW-017 | Polyline/polygon/circle drawing, Route Details (name/vertices/coords/reverse/length), Area Details (name/color/icon/pattern/size), save/delete, edit-in-place | #24 | ✅ |
| DRW-012 (area auto-recalculated on geometry edit) | Live recompute on edit | #24 (implicit in "editing," not stated explicitly) | ⚠️ Minor gap |
| DRW-016, MSN-008 (Circle *command* issuance referencing a drawn circle) | Command issuance | *out of scope — Week 3, PRD §13 item 3.7* | ➖ Correctly excluded from #24 |
| TML-001, §13 (1.7, scaffold only) | Expander opens/closes timeline panel; empty list/timeline structure | #25 | ✅ Correctly descoped |
| TML-002–TML-009 (accordion by swarm, task add, drag-drop reorder, history vs. planned, conflict warnings) | Full timeline functionality | *out of scope — Week 4* | ➖ Correctly excluded, consistent with issue #25's explicit note |
| SWM-001 (sample 5-UAV swarm flight), SWM-009 (multiple distinguishable swarms) | Swarm data + rendering | #26 | ✅ |
| UI-005 | Clustering / density representation at distant zoom / dense overlap | #26 | ✅ |
| UI-003 | Persistent swarm summary (label, color, UAV count, status) | #26 | ✅ (issue states "swarm summary in a screen corner") |
| CAM-001–CAM-004 (Should-Have, not Must) | Camera panel, enlargement, map/camera swap | #26, #20 (parent) | ✅ |
| §11.1 (four-layer architecture: Foundation / Communication / State / Rendering) | Architecture foundation | #26 lists as a blocking dependency | ⚠️ No issue explicitly scopes building it — see [`architecture-dependencies.md`](architecture-dependencies.md) |
| R-04 (define 8–10 distinct, accessible swarm colors; validate in Week 1) | Color palette sizing | #26 (implicit in "group coloring") | ⚠️ Not an explicit acceptance criterion |
| R-03 (CesiumJS bundle size / load time; validate in Week 1) | Performance | #26 cites "R-03" but describes 250-UAV-scale performance | ⚠️ Likely mislabeled — see [`risk-and-performance-plan.md`](risk-and-performance-plan.md) |
| OQ-03 (persistence mechanism; resolution target: end of Week 1) | Save/load storage decision | Blocks #23, #24 save features | ⚠️ Blocking, unowned |
| OQ-06 (max simultaneous swarms; resolution target: Week 1) | Color palette sizing input | Relevant to #26 | ⚠️ Open, unowned |
| OQ-09 (browser/OS targets; resolution target: Week 1) | Compatibility baseline | Relevant to #20 | ⚠️ Open, unowned |

## Summary

- **21 of 24** PRD requirement groups relevant to Week 1 scope are directly covered by an issue.
- **3 requirement groups** (UI-002/UI-009 panel mechanics, the four-layer architecture setup, and the three Week-1-targeted open questions OQ-03/06/09) have **no explicit issue owner** — they're implied by the parent issue #20 but not itemized anywhere.
- **6 items** need a clarification or decision before or during implementation (detailed in [`issue-mapping.md`](issue-mapping.md) and [`README.md`](README.md)).
