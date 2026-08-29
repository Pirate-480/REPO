# Design Catalogue - Tactical HUD UI/UX Reference

This Markdown file is the portable text version of the tactical HUD design catalogue. It is meant to stand on its own beside the HTML catalogue and explain the same UI/UX language in detail.

This is a design-only reference. It does not require any project to copy real components, real filenames, real APIs, real stores, real routes, or any original application architecture. Use the patterns, not the implementation.

## Table Of Contents

| Section | Topic |
|---:|---|
| 00 | Overview |
| 01 | Color System |
| 02 | Typography |
| 03 | Spacing And Density |
| 04 | Surfaces And Z-Index |
| 05 | Component Primitives |
| 06 | Sidebar System |
| 07 | Forms And Controls |
| 08 | Modals, Toasts, And Overlays |
| 09 | Data And Map Visualization |
| 10 | Map And Work-Surface Tools |
| 11 | Planning Workflow UX |
| 12 | Authoring Workflow UX |
| 13 | Large Group UX |
| 14 | Design Architecture |
| 15 | Performance Rules |
| 16 | States And Feedback |
| 17 | Tables, Tabs, And Responsive Behavior |
| 18 | Accessibility |
| 19 | Motion |
| 20 | Layout Patterns |
| 21 | Iconography |
| 22 | Porting Checklist |
| 23 | Feature Playbook |
| 24 | Creator Prompts |

---

## 00. Overview

The design language is a dense operational interface style. It is useful for mission tools, logistics tools, monitoring systems, command dashboards, fleet tools, industrial controls, security operations, simulation interfaces, map-based planners, and any project where users need to inspect live state and act quickly.

The core feeling is:

- Dark-only instrument panel.
- Square framed panels.
- Small uppercase chrome.
- Monospace telemetry.
- Clear status color.
- Explicit modes.
- Internal scrolling.
- Fixed primary actions.
- Strong empty/error/stale states.
- Large-list safety through pagination, grouping, filtering, or virtualization.

The first screen should be the actual useful tool. Do not start with a marketing page, oversized hero section, decorative illustration, or generic welcome screen.

### Design Principles

| Principle | Meaning |
|---|---|
| Tool first | The user lands directly in the working surface. |
| Dense but readable | Many values can be shown, but spacing, alignment, and grouping remain disciplined. |
| State is explicit | Nothing important is implied by absence, disabled opacity alone, or color alone. |
| Modes are visible | If a tool is active, the UI says so. |
| Scroll locally | Long tables, logs, JSON, and editors scroll inside their own bounded region. |
| Actions stay reachable | Save, apply, cancel, download, and confirm buttons do not get pushed off screen. |
| Shape before color | Markers and icons use silhouette first, color second. |
| Large data needs scope | Group, page, cluster, sample, summarize, or virtualize before the UI becomes heavy. |

### What This Design Is Not

- Not a consumer landing page style.
- Not a decorative dashboard with large cards.
- Not a one-color neon theme.
- Not a rounded SaaS admin template.
- Not a copy of any original system.
- Not tied to any specific framework or map library.

---

## 01. Color System

The palette is intentionally narrow but not one-note. The interface is mostly near-black surfaces and cool gray text, with cyan as the main accent and semantic colors reserved for operational meaning.

### Core Tokens

| Token | Hex | Use |
|---|---:|---|
| `--tac-bg` | `#0A0D10` | Page background and deep work surface |
| `--tac-panel` | `#0E1318` | Main panel surface |
| `--tac-panel-2` | `#11161B` | Header strips, secondary panels, table heads |
| `--tac-border` | `#1F2832` | Panel borders, grid separators |
| `--tac-grid` | `#161E26` | Map/canvas grid and subtle separators |
| `--tac-text` | `#C7D0D6` | Primary text |
| `--tac-text-dim` | `#6B7A85` | Supporting labels, timestamps, muted metadata |
| `--tac-cyan` | `#00CCE0` | Primary accent, selected control, active tool |
| `--tac-cyan-dim` | `#007082` | Low-emphasis cyan |
| `--tac-amber` | `#E8A830` | Warning, pending, measurement |
| `--tac-green` | `#4ADE80` | Nominal, safe, active, success |
| `--tac-red` | `#FF3B30` | Critical, failed, destructive, danger |
| `--tac-purple` | `#8B5CF6` | Command/control, special systems, authored stations |

### Color Roles

| Role | Color | Rule |
|---|---|---|
| Primary accent | Cyan | Used for selected tabs, active tools, headers, and focus. |
| Nominal | Green | Means healthy, accepted, complete, safe, or active. |
| Warning | Amber | Means pending, degraded, measurable, caution, or needs review. |
| Critical | Red | Means failed, destructive, emergency, blocked, or dangerous. |
| Special / command | Purple | Means control station, command channel, authored special object, or privileged mode. |
| Dim / inactive | Gray | Means available but not active, historical, hidden, or secondary. |

### Color Rules

- Never use red for ordinary decoration.
- Never use green for "selected" if selected is not also safe/nominal.
- Do not replace semantic red/amber/green with theme accents.
- Avoid palettes dominated by one hue family.
- Use fill opacity for zones and overlays; use solid color for labels, borders, and critical marks.
- When colors overlap, show the overlap visibly. Do not let one area hide another.

### Contrast Guidance

The palette is designed for dark surfaces. Primary text, cyan, green, and amber are high contrast on `#0A0D10`. Dim text is for labels and supporting metadata, not essential body text.

Use:

- `#C7D0D6` for body text.
- `#6B7A85` for supporting labels only.
- Cyan/green/amber/red for values and states, not paragraphs.

---

## 02. Typography

The design uses two type personalities:

- A clean UI sans font for labels, headings, body copy, controls, and panel chrome.
- A monospaced telemetry font for IDs, counters, coordinates, timestamps, headings, numeric values, and live data.

Recommended pair:

- UI: Inter-like sans serif.
- Telemetry: JetBrains Mono-like monospaced font.

### Typography Scale

| Use | Size | Weight | Notes |
|---|---:|---:|---|
| Page heading | 22-42px | 700 | Only for page-level or modal-level titles. |
| Section heading | 16-22px | 700 | Keep compact. |
| Panel heading | 10-12px | 600-800 | Uppercase, tracked. |
| Label | 8-10px | 500-700 | Uppercase, tracked. |
| Table body | 10-12px | 400-600 | Compact but readable. |
| Telemetry value | 12-18px | 600-800 | Monospace, tabular numbers. |
| Helper text | 10-12px | 400 | Dim text, never critical. |

### Typography Rules

- Chrome labels are uppercase and tracked.
- Body text is sentence case.
- Do not use negative letter spacing.
- Do not scale text with viewport width.
- Numeric text uses tabular numbers.
- Long IDs need truncation, wrapping, or fixed-width cells.
- If text does not fit, redesign the container before shrinking below readability.
- Use monospaced values where digits update live to prevent jitter.

### Text Patterns

| Pattern | Example | Rule |
|---|---|---|
| Panel code | `FR-MAP-01` | Small mono, cyan, uppercase. |
| Status label | `ACTIVE`, `LINK LOST` | Uppercase mono. |
| Value with unit | `12.4 km`, `083 deg` | Value prominent, unit smaller and dimmer. |
| Timestamp | `[105251Z]` | Mono, dim or severity-colored by alert. |
| Table ID | `UNIT-001` | Mono, bold, no wrapping unless needed. |

---

## 03. Spacing And Density

The design is compact but not cramped. Every region should be scannable and aligned to small increments.

### Density Rules

| Element | Recommended Size |
|---|---:|
| Panel padding | 10-14px |
| Panel header height | 28-34px |
| Compact button height | 24-32px |
| Small icon button | 24-30px square |
| Table row height | 28-38px |
| Inline pill padding | 3px 7px |
| Grid gap | 8-14px |
| Status strip cell padding | 6-10px |

### Layout Rhythm

- Use tight vertical rhythm inside panels.
- Use more spacing between major sections than inside a component.
- Use border lines and header strips to separate dense data instead of large blank space.
- Keep repeated item cards to a strict grid.
- Avoid isolated floating cards unless each card is a repeated object.

### Overflow Rule

If content is long:

1. Give the content region a fixed or constrained height.
2. Scroll inside that region.
3. Keep primary controls outside the scroll region.
4. Add pagination or grouping for long tables.
5. Avoid increasing the modal/page height until controls leave the viewport.

---

## 04. Surfaces And Z-Index

### Panel Anatomy

A standard panel has:

- `#0E1318` surface.
- 1px `#1F2832` border.
- Optional top accent line.
- Optional corner brackets.
- Header strip in `#11161B`.
- Small code and title in header.
- Body with compact content.

### Surface Types

| Surface | Use | Rule |
|---|---|---|
| Main panel | Primary content frame | Square, 1px border, dark surface |
| Secondary panel | Nested strips, sub-panels | Use sparingly; avoid card nesting |
| Modal | Full-screen or centered workflow | Strong frame, internal scroll |
| Drawer | Responsive side inspector | Same panel grammar |
| Toast | Short-lived command feedback | Bottom/right, compact |
| Banner | Persistent state or risk | Full-width or panel-top |
| Tooltip | Dense facts on hover | Small, dark, high contrast |
| Confirm dialog | Destructive decision | Severity color, two buttons |

### Z-Index Scale

Use round tiers with room between them.

| Tier | Example |
|---:|---|
| 45 | Inline banners |
| 90 | Confirm overlay inside a tool |
| 200 | Map/canvas overlays |
| 600 | In-view toolbars |
| 1000 | Standard modal |
| 5500 | Docked floating popup |
| 8000 | Fullscreen popup or maximized panel |
| 9000 | Absolute top state |

### Positioning Warning

Corner-frame classes should not override fullscreen positioning. A fullscreen surface must remain fixed or absolute at the intended top layer. Do not allow a decorative wrapper to accidentally convert it into a relative panel.

---

## 05. Component Primitives

### Status Pill

Use for compact binary or categorical state.

Anatomy:

- Small uppercase text.
- 1px colored border.
- Optional LED dot.
- Transparent tinted fill.

States:

| State | Color |
|---|---|
| Active / safe | Green |
| Warning / pending | Amber |
| Critical / failed | Red |
| Selected / linked | Cyan |
| Special / command | Purple |
| Disabled | Dim gray |

### Readout

Use for key telemetry values.

Anatomy:

- Left 2px border.
- Uppercase dim label.
- Monospace value.
- Smaller unit token.

Examples:

- `Altitude 7200 ft`
- `Heading 083 deg`
- `Distance 12.4 km`
- `Fuel 68%`

### Bar Gauge

Use for compact proportional values.

Rules:

- Label and value above track.
- Track height 6-8px.
- Fill uses semantic color.
- Animated width changes are acceptable but should be quick and ease-out.

### Tape Gauge

Use for altitude, speed, heading, or any continuous scale where relative position matters.

Rules:

- Ticks on one side.
- Pointer line and value label.
- Reference line may be dashed amber.
- Keep it vertical and compact.

### Data Row

Use rows as clickable controls.

Rules:

- Row hover visible.
- Selected row gets left accent border.
- Important ID uses monospace.
- Secondary role/status line below ID.
- Do not make passive table rows if the user can select them.

---

## 06. Sidebar System

The sidebar pattern supports dense tools without permanently stealing screen space.

### Sidebar States

| State | Width | Use |
|---|---:|---|
| Minimal | 36-44px | Icon-only rail |
| Icons + labels | 110-140px | Compact navigation |
| Expanded | 220-280px | Full widget stack |
| Popout | 160-360px | Temporary focused widget |
| Fullscreen | Viewport-sized | Deep inspection or editing |

### Sidebar Rules

- Icon-only controls must have titles/tooltips.
- Expanded sidebars can show mini-panels.
- Popouts should be docked near the sidebar that opened them.
- Popouts need maximize and close controls.
- Fullscreen popouts must clearly retain their context.
- Sidebars collapse before the main work surface does.

### Good Use Cases

- Telemetry widgets.
- Map layers.
- Object details.
- Communications/logs.
- Workload summaries.
- Alerts and health panels.
- Inspector panels.

---

## 07. Forms And Controls

Form fields are the one place where the design may soften from strict square panel grammar.

### Form Field Material

- Transparent or near-black background.
- `rgba(255,255,255,.15)` border.
- 3px radius.
- Monospace value where numeric or identifier-like.
- Cyan focus border.

### Control Selection Guide

| Need | Control |
|---|---|
| Binary setting | Checkbox or toggle |
| Multiple modes | Segmented control |
| Object category | Select/menu |
| Numeric exact value | Number input |
| Numeric quick adjustment | Slider or stepper |
| Frequent command | Icon button with tooltip |
| Destructive command | Confirmed button |
| View switch | Tabs |
| Long option set | Searchable select |

### Button States

| State | Visual |
|---|---|
| Idle | Dim text, border only |
| Hover | Accent border and subtle tinted fill |
| Active | Accent text, tinted background, clear border |
| Disabled | Low opacity, no hover motion |
| Critical | Red border/fill, confirm required |

### Form UX Rules

- Use inline validation where the field is.
- Do not rely on a toast for field errors.
- Show units in labels or suffixes.
- Keep save/apply buttons visible outside scroll areas.
- Group related numeric fields together.
- Do not use placeholder text as the only label.

---

## 08. Modals, Toasts, And Overlays

### Modal Rules

Use modals for focused workflows that need context and confirmation.

Rules:

- Header contains title, state, and close.
- Body can scroll internally.
- Footer/action strip stays visible.
- Destructive actions are separated from normal actions.
- Full-screen modals preserve the top-level operational feel.

### Confirmation Dialog

Use for destructive, irreversible, or high-risk actions.

Anatomy:

- Severity-colored border.
- Severity icon/title.
- Plain explanation.
- Audit or consequence note if needed.
- Cancel button.
- Confirm button.

Do not show three or four equal-weight choices. A confirmation dialog should make the safe escape obvious.

### Toasts

Use to acknowledge short-lived command feedback.

Examples:

- Command accepted.
- Mission saved.
- Export ready.
- Import completed.
- Filter reset.

Do not use toasts for persistent risk. Persistent risk belongs in banners, panels, or status strips.

### Banners

Use banners for:

- Connecting.
- Link lost.
- Telemetry stale.
- Critical unacknowledged alert.
- Data unavailable.
- Read-only mode.

---

## 09. Data And Map Visualization

The visualization language is precise and restrained.

### Chart Colors

| Series | Color | Use |
|---|---|---|
| Primary | Cyan | Main value |
| Secondary | Amber | Comparison or pending |
| Critical | Red | Limit line or failure |
| Nominal | Green | Safe range |
| Reference | Gray | Baseline or muted history |

### Radar / Scope Pattern

Use a separate green phosphor style only where a radar/sensor convention is meaningful.

Rules:

- Near-black scope background.
- Green rings and crosshair.
- Linear sweeping motion.
- Red/amber contacts for risk states.
- Keep it round and instrument-like.

### Map Overlay Rules

- Use translucent fills.
- Use dashed strokes for constraints or draft objects.
- Use solid strokes for committed/selected objects.
- Label overlays with compact uppercase tags.
- Avoid covering markers with large opaque labels.
- Zoom-cull dense layers when labels become unreadable.

---

## 10. Map And Work-Surface Tools

The map, canvas, diagram, timeline, board, or work surface should behave like an instrumented tool surface.

### Core Tool Stack

| Mode | Purpose | Required Design |
|---|---|---|
| Select | Inspect and clear selection | Default pointer, click object selects, empty click clears |
| Goto/Search | Jump to coordinate/object | Small overlay, input fields, result marker |
| Ruler/Measure | Measure distance or relationship | Start/end click, line, distance, bearing/metric label |
| Pin/Note | Temporary local mark | Click to place, right-click/delete to remove |
| Route/Path | Ordered path/sequence | Click append, drag edit, delete point, clear path |
| No-fly/Block | Hard exclusion zone | Red polygon or area, critical crossing |
| Target/Focus | Objective or destination | Distinct focus marker |
| Avoidance/Constraint | Soft warning area | Orange polygon or area, warning crossing |
| Filter | Reduce clutter | Panel controls affect markers and clusters together |

### Universal Tool Laws

- Active mode is visibly latched.
- Right-click or explicit cancel clears transient state.
- Draft objects are visually different from saved objects.
- Saved objects can be inspected and removed.
- Tool labels use short uppercase names.
- Tool buttons do not move when active.
- Hover states do not resize the map.
- Filters affect both individual objects and grouped clusters.

### Route/Path Drafting

Required:

- Append on click.
- Show numbered points.
- Draw dashed path.
- Allow dragging points.
- Allow deleting individual points.
- Allow clearing entire route.
- Allow importing route into a planner/editor when relevant.

Guardrails:

- Protected endpoints cannot be deleted accidentally.
- Route conflict warnings should appear near the route and in the validation panel.
- Long route lists must scroll inside the editor.

### Ruler/Measure Tool

Required:

- First click sets start.
- Second click sets end.
- Third click starts a new measurement or clear action is provided.
- Label appears at line midpoint.
- Values use monospace.
- Units are explicit.

### Filter Tool

Common filter fields:

- Category.
- Callsign/name/ID.
- Region/origin.
- Altitude or value range.
- Speed or activity range.
- Object type.
- Status.

Rules:

- Show visible count and total count.
- Reset restores default visibility.
- Hidden categories must remove clusters as well as markers.
- An empty filtered result gets an empty state, not a blank map.

---

## 11. Planning Workflow UX

Use this pattern for mission planning, route planning, process planning, dispatch planning, or any ordered workflow that combines a work surface and editable sequence.

### Recommended Shell

| Region | Purpose |
|---|---|
| Header | Title, state, connection, close |
| Left panel | Mission/profile/configuration controls |
| Center | Map/canvas/work surface |
| Right panel | Waypoint/step/item editor |
| Bottom strip | Computed stats and validation |

### Planning Rules

- Planning is not a simple form page.
- The work surface and list editor must stay synchronized.
- Support more than a tiny fixed number of steps.
- Protect launch/start and target/end items.
- Middle items can be added, deleted, reordered, edited, and dragged.
- Numeric inputs should be precise and unit-labeled.
- Conflict warnings remain visible until resolved.
- Save is different from activate/apply.

### Waypoint / Step Fields

| Field | Design Rule |
|---|---|
| Latitude / X | Numeric input, precise step |
| Longitude / Y | Numeric input, precise step |
| Altitude / Level | Numeric input plus optional slider |
| Speed / Rate | Numeric input with unit |
| Loiter / Wait | Middle points only, non-negative |
| Condition | Optional text condition |
| Role / Mode | Select or segmented control |

### Planning Workflow Examples

| Workflow | UI Pattern | Guardrail |
|---|---|---|
| Add route | Active route mode and click-to-append | Right-click cancels draft |
| Edit waypoint | Row fields and marker drag sync | Endpoints protected |
| Import route | Preview route before replacing | Do not silently overwrite |
| Resolve conflict | Highlight crossing and show warning | Warning clears only after fix |
| Activate/apply | Summary checks before commit | Confirm if risk exists |

---

## 12. Authoring Workflow UX

Use this pattern when users create reusable definitions, templates, missions, workflows, plans, JSON/config objects, or operational presets.

### Authoring Shell

| Region | Purpose |
|---|---|
| Header | Name, ID, status, close |
| Left panel | Identity, metadata, environment, groups, object lists |
| Center surface | Interactive authoring surface |
| Right panel | Live preview, JSON/config, validation |
| Footer | Save, download/export, apply, cancel |

### Authoring Modes

| Mode | Input | Output |
|---|---|---|
| Select | Click object | Inspect/edit object |
| Target/focus | Click surface | Objective/focus point |
| Waypoint/step | Click surface | Ordered path step |
| Threat/risk | Click center then configure | Radius or risk object |
| Launch/source | Click origin or choose known source | Source group |
| Control/owner station | Click surface | Owner/control object |

### Multi-Group Authoring

Required for complex workflows:

- Each group has a name/ID.
- Each group has an origin/source.
- Each group has count/size/capacity.
- Each group can have offset/timing.
- Each group can have a route/path.
- Group chips select edit scope.
- Group routes use distinct colors.
- Large group lists paginate independently.

### JSON / Preview Panel Rules

The preview panel must:

- Scroll internally.
- Keep Save/Download/Apply visible.
- Keep Close visible.
- Not shrink the map/work surface into unusability.
- Provide a reopen chip when closed.
- Trigger work-surface resize/reflow after open/close.

### Authoring Validation

Show:

- Missing required identity.
- Missing target/focus.
- Empty route.
- Invalid coordinates.
- Duplicate ID.
- Group total mismatch.
- Route crosses restricted area.
- Export invalid because required fields missing.

---

## 13. Large Group UX

Use this for fleets, swarms, teams, workers, devices, vehicles, processes, queues, tasks, assets, records, or any group with many members.

### Two View Modes

| Mode | Use |
|---|---|
| Single stacked view | Compare multiple small groups together |
| Group-tab view | Focus one large group at a time |

### Scale Guidance

| Count | Design |
|---:|---|
| 1-10 | Show all rows, labels, and direct controls |
| 11-50 | Use group headers and table pagination |
| 51-100 | Prefer group tabs, compact rows, scoped stats |
| 101-300 | Use tabs by default, hide dense labels, summarize health |
| 300+ | Use pagination/virtualization, sampled visuals, aggregated status |

### Large Group Table

Suggested columns:

- Object ID.
- Role.
- Role change.
- Sequence/order.
- Status.
- Link/health/fuel/load.
- Warning/action.

Rules:

- Keep row height stable.
- Keep pagination per group.
- Keep group actions outside the scroll area.
- Use sticky group headers in single stacked view.
- Show `start-end / total`.
- Keep table from growing past modal height.

### Group Health Summary

Useful summary fields:

- Total count.
- Active count.
- Lost/failed count.
- Impacted/warning count.
- Average link quality.
- Average fuel/load/health.
- Role distribution.
- Mode/formation.

---

## 14. Design Architecture

This is not framework architecture. It is how the UI should be organized conceptually.

### Layers

| Layer | Responsibility |
|---|---|
| Shell | Top status, sidebars, center work area, bottom strip |
| Theme | Tokens, typography, panel grammar, motion |
| Primitives | Panels, pills, readouts, tables, gauges, buttons |
| Work surface | Map/canvas/timeline/diagram tools |
| State surfaces | Empty/loading/error/stale/disconnected |
| Command surfaces | Queue, confirmation, toast, banner |
| Data model | Units, objects, groups, routes, zones, commands |
| Import/export | Preview, validation, download/apply |

### Shared Object Concepts

| Concept | Meaning |
|---|---|
| Selected object | One inspected unit, marker, row, or record |
| Route draft | Temporary ordered path before commit |
| Saved route | Committed route/path |
| Zone | Polygon/radius/area constraint |
| Layer toggle | Visibility control for object categories |
| Filter result | Visible subset of data |
| Group scope | Active group for table, map, stats, and commands |
| Command queue | Pending/running/completed command history |

### Design Contract

- The shell owns navigation and global state.
- The work surface owns spatial tools.
- Sidebars own inspection and secondary tools.
- Modals own focused authoring workflows.
- Toasts own short command acknowledgement.
- Banners own persistent operational risk.
- Tables own selection and editing where row data matters.

---

## 15. Performance Rules

Performance is part of design because heavy operational UI becomes unusable if every update redraws every panel.

### Design Performance Principles

| Problem | Design Response |
|---|---|
| Many moving objects | Update markers in place and hide unreadable labels |
| Long trails | Sample trails based on count and zoom |
| Big tables | Paginate or virtualize |
| Frequent telemetry | Split fast visuals from slower panels |
| Heavy tooltips | Throttle refresh |
| Dense traffic | Cluster at low zoom |
| Many groups | Scope by group tab |
| Long JSON/logs | Internal scrolling |

### Refresh Split

Suggested mental model:

- High-frequency visual layer: markers, paths, positions, heading.
- Medium-frequency panels: counters, gauges, top stats.
- Low-frequency details: tooltips, logs, full tables, histories.

Do not push every live update through the entire UI tree if only a marker moved.

### Large Dataset Visual Rules

- Hide marker labels when they are unreadable.
- Use category shapes.
- Use clustering at low zoom.
- Use sampled paths/trails.
- Use scoped active group view.
- Keep selected object detail high quality.
- Keep non-selected object detail low cost.

---

## 16. States And Feedback

Every state should be visible and named.

### Core States

| State | UI |
|---|---|
| Empty | Centered dashed panel or small empty state |
| Loading | Shimmer or spinner plus label |
| Connected | Green status pill |
| Degraded | Amber banner/pill |
| Stale | Amber time-based warning |
| Disconnected | Persistent amber/red banner |
| Error | Red message with retry/action |
| Hidden by filter | Filter chip and count |
| No selection | Explicit "No object selected" panel |
| Read-only | Lock badge and disabled editing |

### Feedback Channels

| Channel | Use |
|---|---|
| Toast | Saved, command accepted, import completed |
| Banner | Disconnected, stale, critical unacknowledged |
| Modal | Destructive confirmation |
| Inline error | Field/validation failure |
| Status pill | Compact object or system state |
| Ticker | Ongoing alert stream |

### Alert Ticker

Rules:

- Use timestamp.
- Show severity.
- Show object/source.
- Acknowledged alerts remain visible but dim.
- Critical unacknowledged alerts can blink or pulse.
- Alerts should not permanently disappear without user acknowledgement when critical.

---

## 17. Tables, Tabs, And Responsive Behavior

### Table Rules

- Tables are row-selection controls where relevant.
- Header text is small, uppercase, and dim.
- Selected row gets left accent border.
- Hover row background is visible.
- Numeric columns align consistently.
- Long columns wrap or truncate intentionally.
- Action icons remain fixed-size.
- Pagination appears inside the table region, not outside the viewport.

### Tab Rules

Active tabs should have at least two visual signals:

- Tinted background.
- Accent text.
- Bottom underline or top accent line.

Tabs should not wrap into messy multi-line rows. If many tabs exist, use horizontal scrolling.

### Responsive Collapse

| Width | Behavior |
|---|---|
| Wide desktop | Full shell with sidebars and center |
| Medium desktop | Narrow sidebars, local scroll |
| Tablet | Center first, drawers for side panels |
| Mobile/narrow | Single column, sticky action footer |

The work surface stays primary. Secondary panels collapse before the main work surface becomes unusable.

---

## 18. Accessibility

### Required Rules

- Focus ring is always visible.
- Icon-only controls have title or aria-label.
- Do not use color as the only state indicator.
- Text fits inside containers.
- Reduced motion disables looping animation.
- Controls have reasonable hit areas.
- Critical actions have text labels and confirmation.
- Dim text is supplementary only.

### Keyboard Rules

- Tabs are reachable by keyboard.
- Buttons have visible focus.
- Modal focus stays inside modal.
- Escape closes non-destructive overlays.
- Destructive confirm requires explicit action.

### Reduced Motion

Disable:

- Sweeps.
- Pulses.
- Blinks.
- Shimmers.
- Rings.
- Ambient loops.

Keep:

- Instant or very short state changes.
- Focus outlines.
- Static status color.

---

## 19. Motion

Motion should feel like instrumentation, not entertainment.

### Timing

| Motion | Duration | Easing |
|---|---:|---|
| Hover lift | 120ms | ease-out |
| Panel enter | 180-240ms | ease-out |
| Modal enter | 160-220ms | ease-out |
| Data flash | 400-700ms | ease-out |
| Badge pop | 250-350ms | ease-out |
| Radar sweep | 4-6s loop | linear |
| Critical pulse | 1-1.5s loop | ease-in-out |
| Loading shimmer | 1.4-2s loop | linear |

### Motion Rules

- No bounce.
- No spring.
- No playful elastic curves.
- Hover motion must not shift layout.
- Blinking is reserved for critical or unacknowledged risk.
- Ambient motion must stop under reduced motion.

---

## 20. Layout Patterns

### Standard Full Tool

```
Top status bar
Optional alert ticker
Left tool/navigation rail
Center work surface
Right inspector/editor
Bottom status strip
Footer/classification/system strip
```

### Fullscreen Modal

Use for:

- Planning.
- Authoring.
- Large group control.
- Replay/debrief.
- Compare mode.
- Deep inspection.

Rules:

- Height is constrained to viewport.
- Header and footer remain visible.
- Body scrolls internally.
- Work surface remains visible unless intentionally hidden.

### Split Work Surface

Use for comparing:

- Two maps.
- Map and camera.
- Map and table.
- Replay and live view.
- Scenario A and B.

Rules:

- Each split gets its own local controls.
- Global controls stay outside the split.
- Labels must not overlap in small split panes.

---

## 21. Iconography

Use line icons for UI controls and custom silhouettes for map/work-surface markers.

### UI Icons

Rules:

- Stroke icons.
- 12-16px for most UI.
- 20px only for modal headers or big empty states.
- Use `currentColor`.
- Always provide label or tooltip.
- Do not use unlabeled icon-only controls.

### Marker Icons

Rules:

- Shape indicates object type.
- Color indicates state/category/severity.
- Rotation indicates heading/direction only when meaningful.
- Labels are optional and disappear for dense views.
- Selected objects get ring/z-index, not size increase.

### Recommended Marker Shapes

| Object | Shape |
|---|---|
| Moving own unit | Angular arrow/airframe |
| External traffic | Category-specific silhouette |
| Facility/airport | Infrastructure badge |
| Station/control | Purple station square |
| Sensor/radar | Circular scope |
| Waypoint | Numbered dot |
| Target | Crosshair/ring |
| Pin/note | Pin marker |
| Cluster | Count bubble |
| Link | Dashed line |

---

## 22. Porting Checklist

Use this order when applying the design to a new project.

1. Add the color tokens.
2. Add UI and monospaced fonts.
3. Implement square panel surfaces.
4. Implement panel headers.
5. Add corner bracket option.
6. Add status pill.
7. Add readout/value component.
8. Add compact button styles.
9. Add icon button styles with tooltips.
10. Add form field material.
11. Add tables with selected row state.
12. Add tab style.
13. Add modal and confirmation style.
14. Add toast and banner styles.
15. Add empty/loading/error states.
16. Add map/work-surface tool latches.
17. Add marker/object catalogue.
18. Add route/path editor patterns if relevant.
19. Add zone/area patterns if relevant.
20. Add large-list pagination or virtualization.
21. Add responsive collapse rules.
22. Add reduced-motion handling.
23. Add do/don't review.
24. Test longest labels and largest realistic dataset.

### CSS Token Starter

```css
:root {
  --tac-bg: #0A0D10;
  --tac-panel: #0E1318;
  --tac-panel-2: #11161B;
  --tac-border: #1F2832;
  --tac-grid: #161E26;
  --tac-text: #C7D0D6;
  --tac-text-dim: #6B7A85;
  --tac-cyan: #00CCE0;
  --tac-cyan-dim: #007082;
  --tac-amber: #E8A830;
  --tac-green: #4ADE80;
  --tac-red: #FF3B30;
  --tac-purple: #8B5CF6;
}
```

### Identity Classes

```css
.tac-panel {
  background: var(--tac-panel);
  border: 1px solid var(--tac-border);
}

.tac-corners {
  position: relative;
}

.tac-corners::before,
.tac-corners::after {
  content: "";
  position: absolute;
  width: 10px;
  height: 10px;
  border-color: var(--tac-cyan);
  border-style: solid;
  pointer-events: none;
}

.tac-corners::before {
  top: 4px;
  left: 4px;
  border-width: 1px 0 0 1px;
}

.tac-corners::after {
  bottom: 4px;
  right: 4px;
  border-width: 0 1px 1px 0;
}

.font-mono-tac {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum", "zero";
}
```

---

## 23. Feature Playbook

This section mirrors the high-value examples from the HTML catalogue in portable text form.

### 23.1 Complete Map Marker Catalogue

| Marker | Visual | Interaction | Notes |
|---|---|---|---|
| Unit | Cyan angular marker | Select, inspect, command | Rotates to heading |
| Selected unit | Marker plus gold/cyan ring | Opens details | Raised z-index |
| Lost unit | Dim marker plus red strike/ring | Still inspectable | Do not vanish immediately |
| Aircraft/external object | Category silhouette | Filter, inspect | Shape differs by category |
| Airport/facility | Cyan infrastructure vector | Snap or inspect | Not a default map pin |
| Control station | Purple station glyph | Inspect/edit owner | Separate from traffic |
| Sensor/radar | Green scope glyph | Show coverage | Scope language |
| Waypoint | Numbered green point | Drag/delete | Path vertex |
| Target/focus | Crosshair/ring | Objective detail | High priority |
| Pin/note | Amber pin | Local note | Temporary |
| Cluster | Count bubble | Tooltip categories | Risk color wins |
| Link | Dashed line | Inspect relation | Quality color |

### 23.2 Marker State Matrix

| State | Visual | Rule |
|---|---|---|
| Normal | Category shape and base color | No extra decoration |
| Hover | Tooltip/glow | No size change |
| Selected | Ring and z-index | Stable during movement |
| Warning | Amber outline/pulse | Explain reason |
| Critical | Red ring/strike | Still inspectable |
| Hidden | Removed by filter | Count remains visible |
| Clustered | Count bubble | Individual markers hidden |

### 23.3 Planning Workflow Boards

Use four visual boards:

1. Add route/path.
   - Tool latch active.
   - Dashed path.
   - Numbered points.
   - Clear route action.

2. Edit waypoint/step.
   - Selected point highlighted.
   - Right editor opens.
   - Numeric fields sync with marker.
   - Endpoints protected.

3. Resolve conflict.
   - Risk area visible.
   - Path crossing highlighted.
   - Warning badge.
   - Suggested offset or edit.

4. Activate/apply.
   - Summary stats.
   - Warnings visible.
   - Confirm if necessary.
   - Apply separate from save.

### 23.4 Large Group Examples

| Example | Design |
|---|---|
| 10 objects | Show all rows, labels, map markers, and actions |
| 50 objects | Use group tabs or stacked group headers with pagination |
| 100 objects | Prefer scoped tabs, compact rows, summarized stats |
| 300 objects | Group-tab view by default, hide labels, sample visuals, page rows |

### 23.5 JSON And Overflow Examples

JSON/config preview open:

- Work surface remains visible.
- Preview panel scrolls internally.
- Save/download/apply fixed.
- Close visible.
- Long content cannot push controls off screen.

JSON/config preview closed:

- Reopen chip remains.
- Work surface reflows.
- Route/path remains visible.
- No blank map after resize.

### 23.6 Zone Behavior Examples

| Zone | Expected Design |
|---|---|
| Hard exclusion | Red dashed area, critical crossing |
| Target/focus | Gold or red focus area |
| Avoidance | Orange warning area |
| Buffer | Translucent outer ring |
| Overlap | Intersection visible |
| Delete/edit | Popup or inspector action |

### 23.7 Tool State Catalogue

| Tool | Idle | Active | Committed |
|---|---|---|---|
| Select | Dim pointer | Default mode | Selected ring |
| Goto/Search | Closed chip | Coordinate/object overlay | Temporary result |
| Ruler/Measure | Amber button | Start/end hint | Labelled line |
| Pin/Note | Amber marker button | Click to place | Local marker |
| Route/Path | Green button | Count and clear | Dashed path |
| Zone/Area | Typed buttons | Draft vertices | Saved polygon |
| Filter | Count chip | Filter panel | Markers/clusters updated |

### 23.8 Empty, Loading, Error, Disconnect

Design four baseline boards:

- No item loaded.
- Awaiting data.
- Data unavailable.
- Connection lost.

Each board needs:

- Short label.
- Reason if known.
- Recovery action if available.
- No blank space.

### 23.9 Command Queue Examples

Show command rows with:

- Command type.
- Target/scope.
- Status.
- Time.
- Cancel action if pending.
- Failure reason if failed.

Suggested lifecycle:

`Draft -> Pending -> Accepted -> Running -> Complete`

Alternative:

`Draft -> Pending -> Failed`

or:

`Draft -> Pending -> Canceled`

### 23.10 Import/Export Examples

Import panel should include:

- File picker.
- Format label.
- Object count preview.
- Validation messages.
- Apply action.
- Cancel action.

Export panel should include:

- Format.
- Timestamp.
- Included objects.
- Disabled state when nothing exists.

### 23.11 Responsive Layout Examples

| View | Design |
|---|---|
| Desktop | Full shell |
| Laptop | Narrow sidebars |
| Tablet | Drawers and center-first |
| Narrow modal | Single column and sticky footer |
| Compressed sidebar | Icon rail with tooltips |

### 23.12 Do And Don't

| Area | Do | Don't |
|---|---|---|
| Start | Usable operational surface | Marketing hero |
| Panels | Square frames | Nested decorative cards |
| Tools | Visible active modes | Hidden mode state |
| Lists | Page or virtualize | Let rows overflow |
| Color | Semantic colors | One hue everywhere |
| Text | Fit and wrap | Clip or shrink too far |
| Icons | Tooltips/labels | Mystery icons |
| States | Explicit failures | Blank UI |

---

## 24. Creator Prompts

### Reusable Creator Prompt

```text
Apply this design catalogue to a new project UI.

Goal:
- Create a brand-neutral, project-specific interface using the tactical HUD visual language.
- This is design-only unless the user explicitly asks for implementation.
- Translate the patterns into the target project's domain. Do not copy real component names, original-system names, internal folder names, or legacy terminology.
- If the target project is not map-based, translate map concepts into equivalent project concepts: objects, workflows, zones, records, queues, timelines, alerts, dashboards, or operational surfaces.

Forbidden in the output:
- Do not mention any project name, codename, legacy name, internal folder name, private repository name, or source-system label.
- Do not expose implementation-specific component names, file names, function names, APIs, store names, or route names.
- Do not claim the UI uses real live data, real components, or real integrations unless the user provides them.
- Do not write marketing copy or a landing page.
- Do not create decorative cards, blobs, generic hero sections, or one-note color themes.

Visual language:
- Dark-only instrument-panel UI.
- Use #0A0D10 background, #0E1318 panels, #11161B secondary panels, #1F2832 borders, #161E26 grid lines.
- Use #C7D0D6 text, #6B7A85 dim text, #00CCE0 cyan accent.
- Use #4ADE80 for nominal/safe, #E8A830 for warning/measurement, #FF3B30 for critical/danger, #8B5CF6 for command/control or special systems.
- Use Inter-like UI typography and JetBrains Mono-like telemetry typography.
- Use square framed panels, 1px borders, small uppercase labels, compact icon+text buttons, and dense operational spacing.

Layout:
- Start with the usable product surface, not a hero page.
- Preserve fixed chrome when relevant: top status, center work area, sidebars or modal panes, bottom status strip.
- Long lists, editors, JSON, logs, records, command queues, and inspectors must scroll inside their own regions.
- Primary actions must remain visible; never let content push buttons below the viewport.
- If a workflow becomes large, use tabs, internal pagination, drawers, or scoped panels before increasing the page height.

Map or work-surface tools:
- If the target product uses a map, treat it as a tool surface, not a background.
- Show visible modes for select, goto/search, measure, pin/note, route/path, zone/area, target/focus, and filter when relevant.
- Objects should have distinct marker shapes, not only different colors.
- Route/path editors should support add, drag edit, delete, clear, import, and conflict warnings.
- Zone/area tools should show draft state, vertex count, close/cancel, overlap, buffer, delete/edit, and conflict state.
- Filters must affect individual markers and grouped clusters together.

Workflow surfaces:
- For planning/editing workflows, use a left configuration pane, center work surface, right inspector/editor, and bottom computed status strip when space allows.
- Support long sequences, not fixed tiny limits.
- Protect endpoints or critical records from accidental delete/reorder.
- Middle records/items can be added, deleted, reordered, dragged when visual, edited numerically/textually, and validated.
- Authoring tools should support target/focus objects, path/sequence objects, risk/constraint zones, source/origin groups, and control/owner stations when relevant.
- Multi-group workflows should support groups starting from different origins, each with its own route, count, offset, and mode.
- Preview/export panels must scroll internally and keep Save/Download/Apply controls fixed.

Large-list and group workflows:
- Support single stacked view and group-tab view.
- Large groups must paginate or virtualize rows.
- Scope maps, charts, role tables, command queues, topology, and status counts to the active group when using tabs.
- Keep group actions outside scrolling row lists.

Performance:
- Keep high-frequency visual motion separate from slower dashboard/panel refreshes.
- Update moving objects in place.
- Cache generated icons or expensive visuals where possible.
- Hide unreadable labels, sample dense trails, and throttle heavy tooltip/detail refresh for large datasets.

States:
- Define empty, loading, connected, degraded, error, and disconnected states.
- Critical actions require confirmation.
- Toasts acknowledge commands; persistent risk belongs in banners or panels.
- Hidden filters, stale data, disconnected streams, invalid imports, and empty selections must have explicit visible states.

Accessibility:
- Keep text inside its container.
- Keep focus visible.
- Respect reduced motion.
- Provide title or aria-label on icon-only controls.

Expected output:
- Deliver a UI/UX design for the user's project using these patterns.
- Include the screen structure, panels, controls, states, marker/object rules, list behavior, responsive behavior, and command/confirmation behavior.
- Use project-specific labels from the user's domain, but keep the visual language from this catalogue.
```

### Short Creator Prompt

```text
Apply this catalogue's tactical HUD UI/UX style to my project.
Make it brand-neutral and project-specific.
Do not mention original-system names, codenames, internal files, real component names, or implementation details.
Treat this as design-only unless I explicitly ask for code.
Use dark framed panels, cyan accent, semantic green/amber/red/purple, compact controls, explicit states, internal scrolling, fixed primary actions, and responsive operational layouts.
Translate map, mission, swarm, marker, route, zone, command, and import/export patterns into whatever objects and workflows my project actually has.
Build the usable product surface first, not a marketing page.
```

---

## Final Review Checklist

Before using this design in another project, check:

- No original-system names are present.
- No real component names are present unless the user asked for implementation.
- No internal files or routes are referenced.
- Primary actions are always visible.
- Long content scrolls internally.
- Empty/loading/error/stale/disconnected states exist.
- Map/work-surface tools have visible active states.
- Filters affect grouped and individual objects together.
- Large groups paginate, virtualize, or scope by tab.
- Text fits at desktop and narrow widths.
- Icon-only controls have labels or tooltips.
- Reduced motion is supported.
