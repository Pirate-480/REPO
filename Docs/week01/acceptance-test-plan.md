# Acceptance Test Plan — Week 1

Verification steps for the parent issue #20 exit criteria and each sub-issue's stated acceptance criteria, cross-referenced against the PRD's own test areas (§14.2) where applicable. This is a manual test plan — Week 1 has no live simulator, so all scenarios use static/mock data.

## Exit Criteria (Issue #20)

| Criterion | Test |
|---|---|
| Map renders successfully | Load the app in a browser with no console errors; confirm the 2.5D CesiumJS map is the dominant workspace (PRD UI-001) and occupies the majority of the screen. |
| Select, Ruler, Target, Drawing, Expander tools all work | Run each tool's acceptance criteria below, tool by tool. |
| At least five UAVs visualized as swarms | Confirm 5 UAV entities render on the map, grouped into swarm(s), each with a tail number and swarm membership. |
| Multiple swarm groups, group coloring, density representation supported | Confirm ≥2 visually distinct swarm groups render simultaneously with different colors; zoom out or overlap UAVs to confirm they merge into an aggregate "N UAVs" label (PRD UI-005). |

## Global Interaction Model (cross-cutting, applies to every tool)

| Behavior | Test |
|---|---|
| Right-click cancels active tool → returns to Select | For each of the 5 tools, activate it, start an interaction (e.g., place one vertex), right-click over empty map, confirm: tool reverts to Select, any in-progress/partial object is discarded, no leftover artifacts remain (PRD INT-007). Repeat at every interaction depth per tool (equivalent to PRD acceptance criterion AC-08). |
| Right-click on an existing object opens its contextual action | Right-click an existing ruler measurement → delete menu appears (#22). Right-click an existing target → details/edit panel opens (#23). Confirm this does **not** also trigger tool cancellation. *(Depends on the disambiguation rule being confirmed — see [`README.md`](README.md) open question #2.)* |
| Middle-button drag pans the map in every tool | With each of the 5 tools active, middle-drag the map; confirm it pans and is never intercepted by the active tool's own logic (PRD INT-003). |
| Cesium default drag controls do not fight custom tools | Left-drag circular selection and middle-drag panning should not rotate, tilt, or right-drag-zoom the Cesium camera; mouse-wheel zoom remains available. |

## #21 — Selection Tool

- Single left-click selects a UAV / target / drawing; selected item shows a distinct visual state (color/outline change).
- Left-click-and-drag defines a circular region; all UAVs whose position falls inside it become selected; multiple selected UAVs share the same "selected" visual treatment.
- Selecting a UAV in a swarm simultaneously highlights it in the swarm summary panel (PRD SEL-007).
- After a circular selection, the selected group can be directed to a clicked map location.

## #22 — Ruler Tool

- Linear mode: click two points; distance label displays in meters; value is numerically correct for the map's coordinate system.
- Circular mode: click center + drag; area label displays in m²; value is correct for the resulting circle.
- Polygon mode: click ≥3 vertices, close the shape; area label displays in m²; value is correct for the resulting polygon.
- Right-click an existing measurement opens a context menu with a Delete action; confirm deletion removes it from the map.

## #23 — Target Tool

- Left-click with Target tool active opens the Target Details panel for that location.
- Create a target at each of the three priority levels (Low, Important, Critical); confirm each renders with a visually distinct treatment.
- Target Details panel shows: name, color, location, WGS84/EGM96 coordinate fields (per the field spec resolved from the open question in [`issue-mapping.md`](issue-mapping.md) §23), priority.
- Save persists the target (survives a page reload, once OQ-03's persistence mechanism is implemented); Delete removes it from the map.
- Right-click an existing target opens the details panel in an editable state; edited fields (including location) persist on save.

## #24 — Drawing Tool

- **Polyline:** click successive points to place vertices; Route Details panel shows name and per-vertex WGS84/EGM96 coordinates; total length is calculated and displayed in meters and updates if vertices are edited.
- **Reverse Route:** a route ordered 1→2→3 becomes 3→2→1 after the reverse action; verify the new order is reflected in the Route Details panel.
- **Polygon:** click successive vertices and close the shape to commit an area; Area Details panel shows name, color, icon, hatch/pattern toggle, and size in m²; size updates automatically if geometry is edited.
- **Circle:** click-and-drag to define a circle; same attribute panel behavior as polygon areas.
- Save/Delete work for all three drawing types and persist across reload (once OQ-03 is implemented).

## #25 — Expander: Basic Timeline Panel

- Clicking the Expander button opens the timeline panel; clicking again (or an explicit close action) closes it.
- The opened panel shows an empty timeline/list structure — no task data, no accordion behavior yet (explicitly out of scope this week).
- Opening/closing the panel does not disrupt map state, current tool selection, or any in-progress interaction elsewhere on screen.

## #26 — Swarm Visualization

- A sample flight of ≥5 UAVs renders on the map, split across ≥2 swarm groups (per the demo-data recommendation in [`issue-mapping.md`](issue-mapping.md) §26), each group in a distinct, accessible color.
- A swarm summary appears in a screen corner showing each group's label, color, and UAV count.
- Zooming out or simulating UAV overlap triggers the density/aggregate representation ("N UAVs" label replacing individual icons).
- The camera panel is present, can be enlarged, and can be swapped with the main map (and swapped back) — or, if descoped per [`implementation-plan.md`](implementation-plan.md), a placeholder panel is present satisfying #20's literal exit criterion.
- Selecting a UAV changes the camera panel header/feed to that UAV; clearing selection falls back to UAV 01.

## Out of Scope — Do Not Test This Week

Per [`implementation-plan.md`](implementation-plan.md)'s explicit non-goals: full timeline task assignment/reordering, the Circle mission command, any WebSocket/live-telemetry behavior, 250-UAV load testing, formation commands, UAV swap, and centre-of-mass display. These belong to Weeks 2–5 and should not block Week 1 sign-off.
