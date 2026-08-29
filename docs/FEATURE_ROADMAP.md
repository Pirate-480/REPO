# Feature Roadmap — What Could Improve the System Next

A forward-looking companion to [`PROGRESS_REPORT.md`](./PROGRESS_REPORT.md) (which tracks PRD compliance). This one is just: given everything now known about this codebase, what's worth building next? Grouped by effort so it can double as a backlog, not just a wishlist.

---

## Quick wins (hours, not days)

These are small, self-contained, and high-value given what already exists in the codebase.

- **Target position editing.** `TargetDetailsPanel.jsx` still shows lat/lng as read-only text — it was out of scope for this session's point-editor work (which covered Route/Zone/Measurement) but the exact same `PointCoordinateList` + `onRequestPinpoint` pattern now exists and would drop in directly. This is the most glaring inconsistency left: every other drawing type is now fully editable both ways, targets aren't.
- **Save-success feedback.** `useDrawingFileIO.js`'s `save()` triggers a silent browser download with no in-app confirmation — the load path already has an error toast (`loadError`), the save path has nothing. A one-line "Drawings saved" toast closes the loop.
- **A small "reverted" / "point updated" toast** after a pin-on-map or confirmed typed edit — right now the only feedback is the map/panel updating; a brief toast (reusing the existing `.error-toast`/`.pinpoint-hint` visual language) would make it unambiguous the edit actually landed, especially for edits made far from the visible map area.
- **HUD CFG persistence.** `hudConfig` (density/accent/panel visibility/snap toggle) is plain `useState` in `MapWindow.jsx` — it resets to defaults on every reload. A user who sets amber accent + comfortable density has to redo it every session. `localStorage` persistence is a ~10-line addition (read on mount, write on change) and meaningfully improves day-to-day usability.
- **Keyboard shortcuts for tool switching** (1–5 for Select/Ruler/Target/Draw/Expander, matching the toolbar order) — cheap, and every operator-facing tool in this genre has this.

## Medium features (a focused session or two)

- **Undo/redo for drawing edits.** This session added three independent ways to move a point (drag, pin-on-map, typed+confirmed) — an undo stack (`drawingStore` already has a clean, centralized `update()`/`remove()` choke point to hook into) would let an operator recover from a bad edit without hunting for the old coordinates. Even a shallow "last 10 actions, Ctrl+Z" would cover the common case.
- **Bulk edit for drawings.** Right now editing is strictly one-drawing-at-a-time via its details popup. Multi-select in the Zones/Routes list (SidePanel already has the list UI) with a bulk "change color" / "delete selected" action would help once a session has more than a handful of drawings.
- **Search/filter in the drawing lists.** `SidePanel.jsx`'s Zones/Routes/Targets/Measurements popups list everything flatly — fine at a dozen items, unwieldy at fifty. A simple text filter (matching on name) is a small, self-contained addition.
- **GeoJSON/KML export alongside the existing custom JSON.** The current save format is a bespoke schema (`{id, type, coordinates, properties}`) that only this app can read. Exporting to GeoJSON (a few dozen lines — the schema is already close: `coordinates` is already `[lat,lng]` pairs) would let drawings round-trip through QGIS, Google Earth, or any other GIS tool operators might already use for mission planning.
- **Reconsider the "Reverse" pattern for zones/measurements.** Routes have `Reverse Route`; there's no equivalent "rotate polygon start vertex" for zones, which occasionally matters for area drawings where vertex order affects rendering/labeling. Low priority, but a natural sibling to the point-editing work just done.
- **A visible command/action log** in the UI, not just the downloadable Blackbox report. `missionsRef`/`alertLogRef` already track this data — surfacing the last N actions as a scrollable panel (with the new thin-scrollbar styling) would give the "what just happened" visibility the PRD's Timeline was aiming for, without needing the full drag-and-drop scheduling system.

## Larger initiatives (real scoped projects)

These map to the biggest gaps identified in the PRD audit, restated here with an implementation angle:

- **Real timeline task scheduling.** `ExpanderPanel.jsx` is explicit in its own comment that this was deferred — `TASK_TYPES` already exists in `TelemetryData.js` ready to be consumed. This is the single largest remaining functional gap (see `PROGRESS_REPORT.md` §9) and the one most likely to change how operators actually plan missions, not just execute them ad hoc.
- **Immediate Dive as a real command**, not just the current live prediction overlay — with the PRD's own required named-recipient confirmation pop-up (this app already has the `useConfirmAction` pattern and `SwarmSwapModal`-style confirmation dialogs to build it from).
- **Bulk mission cancellation**, gated on the real backend eventually supporting more than one concurrent mission (`MAX_BACKEND_N`/single-mission-at-a-time constraints in `useHybridEngine.js` are the actual blocker, not the UI).
- **The StrictMode/Cesium viewer race** flagged separately (see the background task just filed) — worth fixing before any of the above, since a noisy console makes every future debugging session harder.

## Smaller polish ideas worth naming (not prioritized)

- Distance/bearing live readout while dragging a route/zone/measurement point (not just after release).
- A mini-map / overview inset for spatial context when zoomed in tight on one area.
- Metric/imperial unit toggle for measurements (currently metric-only).
- Virtualizing the aircraft/drawing lists if fleet sizes regularly approach the PRD's 250-UAV target — `UnitDetailsPanel`'s multi-select picker and `SidePanel`'s lists are both plain `.map()` renders today.
- WebSocket auto-reconnect with backoff for the live (WS) data source, rather than requiring the operator to manually toggle data source off/on after a drop.

---

*None of the above is committed work — this is a menu, not a plan. Happy to scope and build any of these on request.*
