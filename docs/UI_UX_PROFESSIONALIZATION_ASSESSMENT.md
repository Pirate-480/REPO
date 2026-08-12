# UI/UX Professionalization Assessment

**Scope:** the full frontend UI (~70 components), assessed for "reads as a video game" vs. "reads as professional aviation/tactical ops software." Explicitly **out of scope by the user's own instruction**: adopting MIL-STD-2525/APP-6 doctrinal military symbology — every recommendation below avoids that.

**Method:** the base theme, icon system, and Timeline system were read directly (deep session knowledge). Five independent subsystems — core shell/toolbar, fleet/telemetry panels, GCS/airspace/zones, drawing tools (routes/measurements/targets/markers), and confirmation modals — were surveyed in parallel. No screenshot capability was available in this environment; every finding below is grounded in reading source (JSX structure, inline styles, CSS cross-referenced against `index.css`), not visual inspection.

---

## The headline finding: color governance is the dominant issue, and it's fixable in one pass

Every one of the five parallel audits — independently, without being told what the others found — flagged some version of the **same anti-pattern**: a component invents its own arbitrary, fully-saturated hex color for a piece of categorical or state information, instead of drawing from the theme's existing CSS custom-property palette (`--c-text`, `--c-muted`, `--c-accent`, `--c-success`, `--c-warning`, `--c-danger`).

This is exactly the pattern already fixed once this session in `swarmColors.js` (68%→38% saturation, avoiding hue collisions with the reserved alert colors). It turns out that fix addressed one instance of a much bigger, repeated habit — not the whole problem.

### Complete inventory of ungoverned/duplicate color literals found

| File | What it colors | The problem |
|---|---|---|
| `engine/routeDrawStyle.js` (`COMMAND_TYPE_STYLE`) | The actual flight-path **lines drawn on the map** — Route/Taxi/Takeoff/Climb/Landing | Bright cyan/amber/lime/lavender/coral, no legend. Flagged independently by **three separate audits** — almost certainly the single most visible "game" tell, since it's painted directly on the primary map view, not a sidebar swatch. |
| `SidePanel.jsx:1188-1204,1274,1278` | Routes-popup swatches | Uses the identical hex values as `routeDrawStyle.js` — same palette, same problem, just the sidebar copy. |
| `MissionHistoryPanel.jsx:11-15` (`colorForId`) | Aircraft tracks in mission-replay viewer | `Cesium.Color.fromHsl(hash % 360 / 360, 0.75, 0.56, 1)` — a hash-based rainbow at **0.75 saturation**, i.e. the exact `swarmColors.js` anti-pattern reintroduced independently in a different file that never got the fix. |
| `AircraftLayer.jsx:217`, `DiveTrajectoryLayer.jsx:22`, `DivePredictionLayer.jsx:19` | Dive/swap-preview states | All three hardcode the same `#ff2e88` — a neon magenta, consistently reused (good) but reads like a cyberpunk power-up indicator, not a flight-critical alert; clashes with the restrained `--c-danger`/`--c-warning` used everywhere else for consequential states. |
| `DrawingEditHandlesLayer.jsx:12-19` | Vertex-edit handles (route/zone/measurement/pinpoint) | Four more invented hex literals (`#00c2ff`, `#ff8a00`, `#ff9d00`, `#b56cff`), none routed through the theme. |
| `MeasureLayer.jsx:55` vs. `DrawingEditHandlesLayer.jsx:14` | Measurement tool | The same `#ff9d00` literal copy-pasted between two files instead of shared. |
| `MissionRouteLayer.jsx:56` | "LOITER ENTRY" label | A one-off hot-pink `#ff2fd6` for a single text label. |
| `ZoneDetailsPanel.jsx:237-240` | **Zone color, including restricted/no-fly/hazard zones** | A native `<input type="color">` swatch — any zone, including NFZs, can be painted any arbitrary RGB with zero semantic meaning. Sits right next to an already-good icon-based zone-type picker. The highest-stakes instance of this pattern, since it's applied to airspace boundaries. |
| `TargetDetailsPanel.jsx:120-124` | Target color | Same native color-picker pattern, applied to targets. |
| `AirspaceLayer.jsx:18-23` (`airspaceColor`) | NFZ/restricted/danger polygon fill | Its own parallel palette (`#ff453a`/`#ff9f0a`/`#64d2ff`) — values *close but not identical* to the real `--c-danger`/`--c-warning`/`--c-accent` tokens. No legend, no hover/click interaction on the polygons at all. |
| `GcsLayer.jsx:92,99` | GCS coverage ring | Hardcoded `#4ADE80` instead of `--c-success` — matches today by coincidence, will silently desync if the token is ever retuned. |
| `AirportLayer.jsx` / `index.css:196,211` | Airport tooltip codes | Orphaned `#5b9bd5`, not a token. |
| `FleetConflictLayer.jsx:25-31` | Conflict severity | Critical/warning correctly reuse `--c-danger`/`--c-warning` (good discipline) — but the third tier, `info`, hardcodes `#54d6e8` with no token, duplicated separately in JS and CSS. |
| `RouteDetailsPanel.jsx:248`, `MissionRouteEditPanel.jsx:155`, `index.css:2213` | "Send"/"Apply"/close buttons | Hardcode `rgba(0,230,118,...)` or `#4ade80` — a *different* green than `--c-success` (`#4ADE80`) used one line away for the same button's text. Two competing "go" greens in the same interaction. |
| `AircraftLayer.jsx:83` vs. `iconCache.js:17,113,260` | "Selected" gold | `SELECTED_COLOR = "#ffd700"` claims (via a stale code comment) to match `iconCache.js`'s selected-state color — it doesn't. `iconCache.js` actually uses `#ffd166` for aircraft/GCS selection but `#ffd700` for airport selection. Two different gold values compete depending on entity type, and the comment asserting they match is simply wrong. |
| `TelemetryData.js:74-78` (`TARGET_IMPORTANCE_LEVELS`) | Target priority | Critical color `#ff3b55` — near-but-not-equal duplicate of `--c-danger` (`#FF3B30`). |
| `index.css:23` (`--c-gold: #FFD700`) | — | A fifth ad-hoc color token that exists purely for the Target tool, outside the semantic `--c-success/warning/danger/accent` set. |

**Why this matters more than any individual instance:** `index.css:1966` already contains an **explicit, written house rule** — badges must never be flat color fill, and color must never be the sole status indicator, always paired with text. Several of the files above quietly violate a standard the codebase has already articulated for itself. This isn't a case of needing to invent new taste; it's a case of propagating discipline the app already has in one place (the badge system, `GcsDetailsPanel`, `ExpanderPanel`) into the places that don't have it yet (map-drawn lines, drawing-tool handles, zone/target color pickers, replay viewer).

**Recommended fix, in one pass:** extend the same remedy already applied to `swarmColors.js` — a small number of purpose-named, muted tokens (e.g. flight-phase colors at ~35-40% saturation instead of 68-75%, reusing `--c-danger`/`--c-warning`/`--c-success`/`--c-accent` wherever a color is *actually* meant to signal alert/success/selection rather than plain identity) — and route every file above through it instead of a locally-invented hex literal. Given the number of files touched, this should be done as its own incremental pass with a test/diff review after, not folded silently into something else.

---

## Second finding: confirmation ceremony for consequential actions is uneven

Only a minority of commands that dispatch real, hard-to-reverse actions to live aircraft actually gate on an explicit confirmation:

**Have real ceremony (checkbox + re-confirm-on-edit, or equivalent):**
- Timeline `LEAVE_SWARM` (added this session)
- `ImmediateDiveConfirmModal` — explicit "I confirm this Immediate Dive..." checkbox, unset automatically if any input changes
- `SwarmSwapModal` — same pattern
- `FleetBulkControls` delete-selected/delete-all — two-step confirm with impact copy
- `SwarmDetailsPanel` disband, `AircraftConfigPanel` delete — `useConfirmAction` flow
- Measurement/Route/Target inline delete — consistent "Delete" → "Confirm Delete?" two-click pattern reused everywhere

**One-click, despite dispatching real/batch flight commands:**
- `TakeoffBehaviorModal`, `ClimbAltitudeModal`, `LandingBehaviorModal` — each just disables the button until inputs are numerically valid, then dispatches on a single click, including to a whole batch of aircraft via `batchSize`/`batchIntervalS`.
- `JoinSwarmModal` — no warning at all, despite genuinely merging the aircraft into a live `SwarmEngine`, structurally identical to Swap (which does get a checkbox).
- `SwarmCreateModal` — shows a merge-warning banner when the selection would merge existing swarms, but doesn't gate the "Create Swarm" button on acknowledging it — a half-measure.

**Inconsistent severity signaling:** the `.btn.danger` red styling is used for Dive/Swap/Discard, but the Takeoff/Climb/Landing dispatch buttons and `SwarmCreateModal`'s "Create Swarm" (even in its own flagged merge-warning case) use plain accent-cyan. Danger styling currently correlates with "does this modal happen to have a checkbox" rather than actual operational risk.

**Recommendation:** apply the `ImmediateDiveConfirmModal`/`SwarmSwapModal` template (consequence statement + re-confirming checkbox + danger-colored button, gated together) to Takeoff/Climb/Landing/JoinSwarm/SwarmCreate. This is the same shape of fix as the Timeline `LEAVE_SWARM` checkbox already shipped — just not yet extended to its siblings.

One layout issue worth a standalone fix: `EditComparisonModal`'s footer is the one 3-button layout in the set ("Keep Editing" | "Discard Changes" | "Apply Changes"), with the destructive action sandwiched directly next to the primary action — a misclick-risk ordering nothing else in the app uses.

---

## Third finding: smaller consistency/polish items

- **`FormationBar.jsx`** renders formation-mode icons as raw Unicode dingbats (`◢ ⋮ V ☾ ≡`) instead of the `Icon.jsx` stroke system used everywhere else (`ContextActionMenu`, `ExpanderPanel`, `SidebarPopup`, `MapCommandPanel`) — the one spot that reverts to "improvised" glyphs.
- **`DivePredictionLayer.jsx`**'s ETA label is prefixed with a decorative `⤵` glyph — informal, inconsistent with the otherwise clinical telemetry typography.
- **`.formation-btn.active`** (`index.css:895`) hardcodes `color:#eafcff` and an inset accent glow instead of a token — a small "button lights up" touch inconsistent with the token discipline used by `.category-btn.active`/`.timeline-stat.is-*` elsewhere.
- **`.context-menu__input`** (used by the Timeline picker `<select>`s added this session) has no `appearance: none`/custom chevron, unlike `.telemetry-select`/`.timeline-select` elsewhere in the app, which already got that treatment — an inconsistency introduced by this session's own work, not a pre-existing issue.
- **Timeline's `WAITING` status color** (violet/purple) sits outside the rest of the app's hue family (mostly blue/amber/red/green) — worth reconsidering.
- **The backend's structured 409 rejection** (`{message, aircraft_id, command_type, current_state}`, shipped this session) isn't fully surfaced in the UI yet — the frontend still collapses it to a single toast string.

---

## Already professional — explicitly preserve these while fixing the above

- The base theme itself: `--c-text`, `--c-muted`, muted translucent borders, and the reserved `--c-success/warning/danger` triad.
- `Icon.jsx`/`paths.js` — the stroke-based icon system generally (aircraft/airport/GCS/target/marker silhouettes are genuinely well thought out, not emoji or generic pins).
- `ErrorBoundary.jsx` — a calm, monospace, non-jarring crash screen.
- `ContextActionMenu.jsx` / `MapCommandPanel.jsx` — restrained multi-step menus with sensible defaults and AGL/MSL framed as a real aviation choice.
- `CameraFeed.jsx` — a genuinely tactical HUD overlay (monospace telemetry, subtle reticle, night-vision tint keyed to the theme accent).
- `WS_STATUS_META`/`ACCENT_OPTIONS` in `SidePanel.jsx` — correctly reserve status colors regardless of the user's chosen accent theme, and limit theming to a restrained set.
- `GcsDetailsPanel.jsx` and the GCS Dashboard — sectioned layout, all-token coloring, an honest "this is an estimate, not a real radio-propagation model" disclaimer, two-click delete instead of a native `confirm()`, a real filterable/sortable activity log.
- `BlackboxReport.jsx` — real flight-data-recorder conventions: 24h clock, structured sections, JSON export. The single best model for "aviation software" in the app.
- `PointCoordinateList.jsx` — dual-datum altitude display (MSL EGM96 *and* WGS84 ellipsoid height, both labeled), 6-decimal precision, dirty-state Update/Discard commit flow.
- The `useConfirmAction` delete-confirmation pattern — applied consistently across Measurement/Route/Target/GCS/Aircraft/Swarm panels.
- `DrawingEditHandlesLayer.jsx`'s drag interaction — snap-to-geometry, live validity rejection with rollback, right-click-to-cancel, terrain height-locking. Real operational weight; it just needs re-coloring, not re-architecting.
- The Timeline swim-lane Gantt metaphor, its semantic status-color language (queued/ready/waiting/executing/failed/rejected/cancelled), and its 3-letter ATC-style command codes (TXI/TKO/CLB/RTE/GTP/GTT/GTM/RTB...).

---

## Suggested sequencing

Following the same one-item-at-a-time, test-and-review-after-each pattern already used for the swarm-color fix:

1. **Color governance pass** (the headline finding) — highest visual impact, single unifying fix, touches many files but is mechanically the same change repeated: replace an invented hex literal with a token. Natural to split into 2-3 sub-passes (map-drawn lines/handles first since they're most visible; then zone/target color pickers; then the smaller near-duplicate tokens).
2. **Confirmation ceremony extension** — apply the existing `ImmediateDiveConfirmModal`/`SwarmSwapModal`/Timeline-`LEAVE_SWARM` template to Takeoff/Climb/Landing/JoinSwarm/SwarmCreate, and fix the danger-button-color/risk mismatch.
3. **Smaller polish items** — FormationBar icons, the select-chevron inconsistency, the stray decorative glyphs, the stale "matches iconCache" comment.
