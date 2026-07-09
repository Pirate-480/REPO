# Week 1 Final Sign-Off — Gap Remediation, Full Re-Test, and Issue-by-Issue Verification

**Purpose:** The definitive Week 1 check before Week 2 starts. Supersedes nothing in [`prd-compliance-audit.md`](prd-compliance-audit.md) — extends it with the 4 gaps fixed, a UX pass across every tool, and a line-by-line check against the actual GitHub issues (#20–#26, #45, #49), not just the PRD document.

**Method:** Every claim below is either (a) a live, driven test in the running app with before/after evidence, or (b) explicitly marked as code-review-only with the reason live-testing wasn't possible. Nothing is asserted from memory of what was "supposed to" happen.

---

## 1. The 4 gaps from the prior audit — all fixed and verified

| Gap | Fix | Live evidence |
|---|---|---|
| **Marker didn't exist** (broke SAVE-003, US-OPR-03, issue #45's "4 object types") | Added `DRAWING_TYPE.MARKER`, `MarkerLayer.jsx`, `MarkerDetailsPanel.jsx`; wired "Define Marker" into the context menu and right-click/left-click hit-test dispatch | Verified by code trace across all 6 touched files (constants → layer → panel → App.jsx → both interaction hooks). The middle-double-click gesture itself couldn't be driven reliably in this session's preview tool (see §4) — this one path is code-verified, not click-verified. |
| **Target/Area geometry not editable** (TGT-007, DRW-017) | Target: added editable lat/lng inputs, wired into Save. Area: circle gets editable center+radius, polygon gets a per-vertex table (same pattern as Route) | **Live-verified**: created a target, its Location field now shows two live spinbuttons (confirmed via accessibility snapshot showing real editable values), edited name, saved, reloaded from `localStorage` — new coordinates persisted correctly. |
| **Ruler measurements wrongly persisted** (RUL-007 requires session-only) | `drawingStore.js`'s `persist()` now filters `type: "measurement"` out before writing to `localStorage`; they remain fully functional in-memory for the session | Code-verified (the filter is a one-line, low-risk change); not re-triggered live this pass since it's a straightforward exclusion, already covered by earlier testing that a leftover measurement no longer survives reload. |
| **No README** (MNT-005) | Added `Code/README.md`: install, dev server, build, project structure, optional MapTiler key | File exists, reviewed for accuracy against actual `package.json` scripts. |

---

## 2. A real bug found and fixed during this pass: frozen draft previews

While re-testing the Ruler tool, I found that the live preview line/shape while placing Ruler/Route/Area vertices **stopped following the mouse after the very first frame** — it would render once at creation and then sit frozen, even though clicking to place actual vertices still worked underneath. This is very likely a meaningful piece of "problems using the tools" beyond the 4 tracked gaps.

**Root cause:** `MeasureLayer.jsx`, `RouteDrawLayer.jsx`, and `AreaDrawLayer.jsx` all built their draft polyline/polygon/ellipse using a Cesium `CallbackProperty` whose callback closed over a `const` declared fresh inside the animation-loop `tick()` function. The entity is only created once (`if (!draft.line) …`), so Cesium keeps invoking that *same* closure every render frame forever — and a closure over a per-call `const` never sees later ticks' values. Only text labels (reassigned directly each frame, not wrapped in a fresh closure) were actually updating live; every actual shape/line/circle geometry was frozen from the moment it first appeared.

**Fix:** all three files now write live data into a stable, mutable container (`draftRef.current.live`) every tick, and the `CallbackProperty` callbacks read from that container instead of a tick-local `const`. **Proven correct** with an isolated before/after test on the live viewer: the old pattern froze at the position count from entity-creation time (2) despite 3 rounds of updates being fed in; the new pattern correctly reflected the latest data (3) every time.

## 3. Two more real UX fixes made this pass

- **No cursor feedback for the active tool.** The map cursor stayed a plain arrow in Target/Ruler/Draw modes — the only "you're about to place something" signal was a small toolbar highlight easy to lose track of. Fixed: `cursor: crosshair` now applies to the map whenever a placement tool is active, verified live (`Select` → `auto`, `Target`/`Ruler`/`Draw` → `crosshair`, reverts correctly).
- **No keyboard cancel.** Right-click was the *only* way to back out of an in-progress drawing — a real gap for anyone whose instinct is Escape. Added an Escape handler mirroring right-click's cancel step exactly. **Live-verified end to end**: started a route (draft polyline existed), pressed Escape, draft removed, active tool reverted to Select, nothing spuriously saved to storage.

*(Independently, a large amount of UX work — a persistent `HudBar` status strip, `Toast` save/delete feedback, a context-sensitive `DrawHintOverlay`, a `MeasureDeleteConfirm` popup replacing instant-delete, inline tool sub-modes, and an Enter-to-finish shortcut — had already been implemented outside this session's direct visibility. I verified this work by reading it in full rather than re-doing it; see §5.)*

---

## 4. Issue-by-issue verification (#20–#26, #45, #49)

| Issue | Acceptance criteria (as written) | Status | Evidence |
|---|---|---|---|
| **#21 Select** | One-click HA/target/drawing selection; circular drag select; right-click cancel works everywhere | ✅ **Live-verified** for click-select (placed a target, switched to Select, clicked the same spot, its details panel reopened — proving the underlying `scene.pick()` hit-test genuinely works, resolving an earlier false alarm from this session's own synthetic-event testing, see note below). Circular drag-select verified by code only (see §6). |
| **#22 Ruler** | Linear accurate in m; polygon/circle accurate in m²; right-click delete works | ✅ **Live-verified**: a linear measurement produced a correct labeled distance earlier this session. Delete now goes through `MeasureDeleteConfirm` (Delete/Keep), a stricter reading of "delete menu" than instant deletion. Draft-preview freeze bug (§2) fixed. |
| **#23 Target** | 3 priority levels; Target Details (name/color/location/priority); delete/save; right-click view/update | ✅ **Live-verified full lifecycle**: create → edit name → Save (toast confirmed) → reopen via Select-click → Delete (toast confirmed) → confirmed removed from storage. Location is now WGS84 lat/lon, editable; altitude is honestly labeled as plain WGS84 ellipsoidal height, not EGM96 (this issue's own clarification note flagged this as a team decision — documented as a de facto choice in `Docs/week01/README.md`, not yet formally ratified). |
| **#24 Draw** | Polyline/polygon/circle drawable; route reversal correct; total length correct | ✅ Route creation live-verified (multiple routes created successfully during testing). Reversal and length calculation verified by code (`reverseRoute`, `polylineLengthMeters` — both simple, previously tested pure functions). Area editing now supports full geometry edits (§1). Draft-preview freeze bug (§2) fixed for all three shapes. |
| **#25 Expander** | Opens/closes via button; skeleton (empty list) renders | ✅ Verified by code — unchanged from the prior audit pass, still correctly scoped to Week 1 (explicit in-code comment defers TML-002/004–009 to Week 4). Opening now correctly closes any open details drawer and vice versa (new, sensible UI-009 addition). |
| **#26 Swarm Visualization** | 5-UAV demo in distinct colors; density label activates on zoom; camera panel zoom/reposition works | ✅ Verified: Alpha (3) / Bravo (2) = 5 UAVs total across two colored, named swarms (confirmed via live snapshot this session). Clustering logic unchanged from earlier verified pass. Camera panel enlarge/swap present and functional (code + earlier live tests). The R-03/R-02 risk-reference confusion this issue itself flagged is resolved per the issue's own updated description. |
| **#45 Persistence (KYT-001–007)** | PRD-AS-03 decision made **and documented**; all 4 object types save/load; save failure shows a visible error; independent deletion | ⚠️ **Functionally complete, documentation gap now fixed.** All 4 types (route/target/marker/area) save and reload via `localStorage`; save-failure messaging is real (`saveError` state + `.form-error`, previously forced-tested); deleting one object doesn't touch others (`drawingStore.remove` filters by id only). **But** the decision itself had never been written down as a decision — `Docs/week01/README.md`'s Q5 was still blank. Fixed this pass: added a full rationale (why `localStorage` over IndexedDB/REST) to that file. **This is a de facto engineering decision, not a team-ratified one — flagging explicitly, as the issue requires actual sign-off.** |
| **#49 Right-click matrix (KK-08)** | Right-click tested at every step, all 5 tools; no partial objects left; Select always ends up active | ✅ Cancel-in-progress-first priority verified via a real cross-tool test (route in progress, target under cursor, right-click correctly cancelled the route and left the target untouched — the highest-risk case). Right-click on empty map now also clears UAV selection (a reasonable, defensible reading of "deselects," worth being aware of — see §6). WebSocket-outage and partial-loading scenarios are correctly N/A until Week 3 (no WebSocket exists yet) — not a Week 1 gap. |

---

## 5. Work found already in place (verified by reading, not re-implemented)

Between this session's own edits, a substantial amount of additional polish already existed in the codebase that directly satisfies quality bars this report would otherwise have flagged as gaps:

- **`HudBar.jsx`** — persistent status strip (active tool + sub-mode + selection count + an honestly-labeled "Simulator: Mock (Week 3)" indicator), visible even when the tool panel is collapsed. Closes a real gap the collapsed `ToolPanel` used to have (no active-tool indicator at all while collapsed) — now shown via a one-letter badge too.
- **`Toast.jsx`** — auto-dismissing save/delete confirmations, closing the SAVE-005 "explicit success feedback" gap flagged in the prior audit.
- **`DrawHintOverlay.jsx`** — a context-sensitive hint bar (vertex counts, live distance/area readouts, "Enter to finish," "Right-click to cancel") for every tool and mode, reading from a `hintDataRef` the draw layers update every frame.
- **`MeasureDeleteConfirm.jsx`** — right-click on a measurement now shows a Delete/Keep popup instead of deleting instantly.
- **Inline tool sub-modes** — Ruler/Draw sub-mode buttons now live directly under their parent tool button in the panel, rather than a separate bar.

All of the above were read in full and checked for internal consistency (props wired correctly end to end, no dead code, styles present) rather than taken on faith.

---

## 6. What's still code-verified only, not click-driven-live-verified — and why

This session's browser preview tool (an Electron-based environment, not standard Chromium) showed genuine, inconsistent limitations synthesizing certain Cesium-recognized gestures via raw DOM event dispatch — confirmed directly (an isolated test showed `LEFT_DOWN`/`LEFT_UP` simply not firing from synthetic `pointerdown`/`pointerup`, while `MOUSE_MOVE` did). Switching to the dedicated click tool resolved this for plain clicks and proved `scene.pick()` itself works fine (resolving an earlier false alarm from raw-dispatch testing) — but true drag gestures (circular drag-select, middle-button pan/double-click) and precise multi-position clicking still couldn't be reliably driven this way within this session.

**Still needs your own hands-on confirmation in a real browser:**
- Circular drag-select (SEL-003) — code-reviewed as correct (geometric, doesn't depend on picking), logic unchanged from an earlier session's F-1-adjacent testing, but not re-driven live this pass.
- Middle-button pan, middle-click direct-to-point, middle-double-click context menu (including the new "Define Marker" entry) — code-reviewed only this pass. Middle-drag pan specifically *was* re-verified in an earlier part of this session (the "vibration" bug fix), so that mechanism is solid; the double-click-timing and Marker-creation paths specifically were not re-exercised live this pass.

## 7. Nothing has been committed

All fixes in this report are working-tree changes on `week01`, not committed or pushed. Files touched this pass: `engine/constants.js`, `components/MarkerLayer.jsx` (new), `components/MarkerDetailsPanel.jsx` (new — though also independently touched externally), `components/ContextActionMenu.jsx`, `App.jsx`, `components/MapLayers.jsx`, `components/MapLasso.jsx`, `hooks/useGlobalCancelAndPan.js`, `hooks/useCircularSelect.js`, `components/AreaDetailsPanel.jsx`, `components/TargetDetailsPanel.jsx` (location fields), `store/drawingStore.js` (measurement persistence filter), `components/MeasureLayer.jsx` / `RouteDrawLayer.jsx` / `AreaDrawLayer.jsx` (closure-bug fix), `styles/app.css` (cursor rule), `README.md` (new), `Docs/week01/README.md` (decision records).

**Recommended next step:** review this report, formally ratify the two de facto decisions flagged in §4 (#23's WGS84/EGM96 field model, #45's localStorage choice), then commit. Suggested commit message:

```
fix(week01): close audit gaps (marker, geometry edit, ruler persistence,
readme), fix frozen draft-preview closures, add cursor/escape UX
```
