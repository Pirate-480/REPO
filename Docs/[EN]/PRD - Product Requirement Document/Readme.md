# PROJECT-UAV
## Product Requirements Document (PRD) — v1.0
### Swarm Operations Command and Control Interface

---

| Field | Value |
|---|---|
| Document Type | Product Requirements Document (PRD) |
| Version | 1.0 |
| Status | Draft for Review |
| Source Documents | Project-UAV_Expanded_Requirements_EN (v1.0); Project-UAV_Original_Notes_Edited_EN |
| Delivery Target | 6 weeks from project start — Final: 07–08 August |
| Language | English |

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Product Vision and Strategic Goals](#2-product-vision-and-strategic-goals)
3. [Success Metrics and Acceptance Criteria](#3-success-metrics-and-acceptance-criteria)
4. [Scope Definition](#4-scope-definition)
5. [Glossary](#5-glossary)
6. [Stakeholders and User Personas](#6-stakeholders-and-user-personas)
7. [User Stories](#7-user-stories)
8. [System-Level Requirements](#8-system-level-requirements)
9. [Functional Requirements](#9-functional-requirements)
10. [Non-Functional Requirements](#10-non-functional-requirements)
11. [Architecture and Technical Design](#11-architecture-and-technical-design)
12. [Data Models and Integration Contracts](#12-data-models-and-integration-contracts)
13. [Six-Week Delivery Plan](#13-six-week-delivery-plan)
14. [Testing and Acceptance Approach](#14-testing-and-acceptance-approach)
15. [Risk Register](#15-risk-register)
16. [Open Questions and Dependencies](#16-open-questions-and-dependencies)
17. [Deliverables Checklist](#17-deliverables-checklist)
18. [Approvals](#18-approvals)

---

## 1. Executive Summary

Project-UAV is a web-based Command and Control (C2) interface engineered for planning, commanding, monitoring, and executing UAV swarm operations in real time. It consolidates UAV positions, live telemetry streams, operational drawings, mission tasks, and a chronological execution timeline into a single 2.5D map-centric workspace accessible through a modern web browser — with no client-side installation required.

The interface connects to an external simulation engine via a high-frequency WebSocket channel at approximately 30 Hz. It must sustain full operational usability while displaying live data from at least 250 UAVs simultaneously across multiple independent swarms, without degrading map interaction, command issuance, or visual clarity for the operator.

The core interaction paradigm is **map-first**: operators plan routes, define targets, issue commands, and monitor mission progress directly on the map using a purpose-built toolbar. Swarm grouping, UAV selection, formation commands, inter-swarm maneuvers, and timeline-based task scheduling are all reachable without leaving the primary workspace.

The system is built on **React + Vite + CesiumJS**. High-frequency telemetry is stored outside React's rendering cycle, and UAV position updates are applied directly to CesiumJS entities to maintain smooth 30 Hz map rendering without unnecessary component re-renders. The project is delivered over six weeks, with a demonstrable build at the end of each week.

---

## 2. Product Vision and Strategic Goals

### 2.1 Vision Statement

To give UAV swarm operators a single, operationally clear, browser-accessible interface that eliminates context-switching, minimises command latency, and keeps the operator in full control of complex multi-swarm missions from pre-mission planning through real-time execution.

### 2.2 Primary Goals

| ID | Goal | Rationale |
|---|---|---|
| G-01 | Unified Operational Picture | All mission data on a single 2.5D workspace — operators never switch screens to understand mission state. |
| G-02 | Multi-Swarm Command | Multiple swarms independently identifiable, commandable and monitorable simultaneously. |
| G-03 | High-UAV-Count Performance | System remains operationally usable at 250 active UAVs. Performance is never traded for UAV count. |
| G-04 | Rapid Mission Planning | Route, target, area and task creation achievable directly on the map within the normal operational flow. |
| G-05 | Stable Simulator Integration | WebSocket interface formally defined, low-latency, verified in a joint session by end of Week 3. |
| G-06 | Reliable Incremental Delivery | Demonstrable build with validated features produced each week. No major integration risk deferred to the final week. |

### 2.3 Design Principles

> **Principles:** These six govern how requirements are resolved when they conflict.

1. **Map primacy** — The map is the workspace. Tools and overlays serve map operations. The map must always be partially visible.
2. **Decision speed over data density** — Information at first glance must support the next decision. Decorative elements are detrimental.
3. **No accidental large-scale commands** — Context, target entity and intended effect must be visible before any consequential action is confirmed.
4. **Tool-contextual, globally consistent interactions** — Right-click always cancels safely and returns to Select, at any depth.
5. **Separated rendering and data cycles** — Position rendering (30 Hz, direct Cesium) is decoupled from panel text refresh (5 Hz, throttled React).
6. **Recoverable by default** — The operator must always be able to cancel, close, or return to a safe state without destructive consequences.

---

## 3. Success Metrics and Acceptance Criteria

### 3.1 Performance Benchmarks

| Metric | Target | Measurement |
|---|---|---|
| Max simultaneous UAVs | ≥ 250 | 250-UAV load test |
| Telemetry ingestion rate | ≈ 30 Hz per UAV | WebSocket message frequency |
| UAV position update method | Direct Cesium entity (no React re-render) | React DevTools profiling |
| Panel text refresh cadence | ≈ 5 Hz (every 200 ms) | setInterval measurement |
| Map interaction latency under load | No perceptible lag at 250 UAVs | Manual test during load scenario |
| Command visibility latency | < 500 ms from issuance | Timed manual test |
| Right-click cancel response | < 100 ms, all tool states | Cross-tool manual test |
| WebSocket disconnect detection | ≤ 2 seconds after drop | Forced network disconnect test |

### 3.2 Functional Acceptance Criteria

| ID | Criterion | Test |
|---|---|---|
| AC-01 | Main screen accessible in browser without client-side installation. | Open URL; confirm no install prompt. |
| AC-02 | At least two swarms simultaneously visible, distinguishable and independently commandable. | Two-swarm operational scenario. |
| AC-03 | 250 UAVs display live position and telemetry without visible performance degradation. | 250-UAV load test. |
| AC-04 | All five map tools (Select, Ruler, Target, Draw, Expander) function per requirements. | Tool-by-tool functional review. |
| AC-05 | Routes, targets, markers and areas saved and correctly reloaded with all attributes intact. | Save/load round-trip test. |
| AC-06 | All ten mission command types assignable and visible in the timeline. | End-to-end mission scenario. |
| AC-07 | Simulator telemetry received and commands transmitted with correct formatting. | Integration test with simulation owner. |
| AC-08 | Right-click cancels active tool and returns to Select at every depth for all five tools. | Right-click cancellation matrix test. |
| AC-09 | Immediate Dive triggers correct pop-up and trajectory visualisation on the map. | Dive command test scenario. |
| AC-10 | UAV swap executes with colour confirmation and confirmation dialog. | Swap workflow test. |
| AC-11 | WebSocket disconnect surfaced ≤ 2 seconds; reconnection resumes telemetry automatically. | Network disconnect/reconnect simulation. |
| AC-12 | Bulk mission cancellation completes without UI freeze or data corruption. | Bulk cancel resilience test at 250 UAVs. |

---

## 4. Scope Definition

### 4.1 In Scope

- Web-based browser UI: the full primary operations screen and all tools, panels and overlays
- 2.5D map workspace powered by CesiumJS — UAV entity rendering, route/target/area overlays, dive trajectory
- All five toolbar tools: **Select, Ruler, Target, Draw, Expander / Timeline**
- Swarm creation, grouping, colour assignment, formation commands, centre-of-mass display, inter-swarm UAV swap
- UAV selection (map, list, swarm panel), summary panel, real-time telemetry display, all command flows
- All ten mission command types: Taxi, Takeoff, Climb, Follow Route, Join Swarm, Leave Swarm, Go to Point, Go to Target, Immediate Dive, Return to Runway
- Timeline view: task assignment, drag-and-drop ordering, command history, accordion by swarm
- Camera panel: display area, enlargement, and map-camera swap capability
- Dive trajectory visualisation: post-command trajectory and optional real-time preview
- WebSocket simulator integration: telemetry ingestion, external state management, command output
- Save and reload of all planning objects: routes, targets, markers and areas
- Performance validation at 250 UAVs and multiple swarms including bulk mission cancellation
- Integration contract definition and sign-off with the simulation engine owner

### 4.2 Out of Scope

- Simulation engine internals, physics models and flight dynamics
- User authentication, authorisation, role-based access control and session tokens
- Persistent server-side data storage, database schema design and backend API development
- Multi-user simultaneous session management across clients
- Mobile or tablet-specific responsive layouts
- Offline or disconnected operation modes
- Localisation, internationalisation and multi-language support
- Automated CI/CD pipeline configuration and deployment infrastructure
- Accessibility compliance to WCAG 2.1 or equivalent standard
- Replay or recording of past mission sessions
- Reporting, data export or mission debrief features

---

## 5. Glossary

| Term | Definition |
|---|---|
| **UAV** | Unmanned Aerial Vehicle. The primary air-vehicle entity managed in the interface. Referenced as "HA" in original source notes. |
| **Swarm** | A managed group of multiple UAVs sharing a common command context, formation or mission. Each swarm has a unique identifier, label and colour. |
| **Target** | An operational map point assigned a priority level (Low, Important, Critical). Definable via the Target tool and commandable to UAVs. |
| **Marker** | A saved reference point selectable from a dropdown in the UAV summary panel to display distance. |
| **Route** | A polyline-based mission path of named vertices, commandable to a UAV or swarm. |
| **Area** | An operational region defined as a polygon or circle on the map. |
| **Timeline** | The chronological mission schedule showing planned and historical tasks. Opened by the Expander tool. |
| **Formation** | A geometric arrangement pattern for UAVs within a swarm, commandable via the swarm formation UI. |
| **DTED** | Digital Terrain Elevation Data — altitude data shown at the cursor position when available. |
| **WGS84** | World Geodetic System 1984. Standard horizontal coordinate reference for all lat/lon values. |
| **EGM96** | Earth Gravitational Model 1996. Vertical datum for altitude references alongside WGS84. |
| **Immediate Dive** | High-priority command directing a UAV to dive immediately. Triggers a confirmation pop-up and trajectory visualisation. |
| **Centre of Mass** | Calculated geometric centre of a swarm's UAV positions — displayed as a cohesion indicator on the map. |
| **Clustering** | At distant zoom levels, overlapping UAV markers merge into a single icon showing the UAV count. |
| **Tail Number** | Unique UAV identifier displayed as "UAV 01", "UAV 02", etc. |
| **Planned Track** | Anticipated path rendered on the map after a route or navigation command is issued. |
| **uavStore** | React-external telemetry store (plain JS object or single `useRef`), keyed by UAV ID. |
| **Throttle** | Mechanism limiting how frequently a function is called — used for 5 Hz panel text refresh. |

---

## 6. Stakeholders and User Personas

### 6.1 Stakeholder Map

| Role | Interest and Influence | Primary Interface Areas |
|---|---|---|
| Mission Commander | Top-level situational awareness; authorises high-level decisions. | Overview map, swarm summary panels, confirmation dialogs. |
| UAV Operator / Controller | Commands individual UAVs or specific swarms through all mission phases. | UAV summary panel, mission commands, map gestures. |
| Mission Planner | Defines routes, targets, areas and the task schedule. | Draw, Target, Ruler tools; Timeline. |
| Simulation Engine Owner | Provides telemetry stream; receives and executes UI commands. | Integration partner; defines the WebSocket protocol contract. |
| Development Team | Builds, tests and maintains the interface against this PRD. | Entire document. |
| Project Reviewer / Approver | Validates completion at each weekly demonstration and final delivery. | Sections 3.2, 13, 14, 17. |

### 6.2 Persona: Mission Commander

**Role:** Oversees the entire operational picture across all active swarms. Makes high-level decisions and authorises consequential commands.

**Key needs:**
- Persistent colour-coded swarm summary visible at all times — no click required
- Centre-of-mass indicator per swarm showing formation cohesion on the map
- Mandatory confirmation dialogs naming the recipient for Dive, Swap and Bulk Cancel
- Camera feeds accessible without leaving the map context

### 6.3 Persona: UAV Operator

**Role:** Manages one or two specific swarms or individual UAVs through all mission phases.

**Key needs:**
- Click-to-command workflow: select UAV on map → issue command → see confirmation
- Telemetry panel (speed, altitude, fuel) visible without leaving the map
- Planned track and dive trajectory visible on the map after each relevant command
- Right-click always cancels and returns to Select — instant recovery from any wrong activation

### 6.4 Persona: Mission Planner

**Role:** Defines the operational plan — routes, targets, areas, task schedules.

**Key needs:**
- Draw, Target and Ruler tools that feel natural on the map without extra navigation
- All planning objects editable inline without delete-and-redraw
- Save/reload for all objects so planning work persists between sessions
- Timeline drag-and-drop task reordering with conflict detection

---

## 7. User Stories

> **Priority:** 🔴 `[M]` Must Have &nbsp; 🟡 `[S]` Should Have &nbsp; 🟢 `[C]` Could Have

### 7.1 Mission Commander Stories

| ID | Story | Priority |
|---|---|---|
| US-CMD-01 | As a Commander, I want all swarms shown as colour-coded groups on the map so I can identify positions without reading labels. | 🔴 [M] |
| US-CMD-02 | As a Commander, I want a persistent swarm summary showing label, UAV count and status so I can assess health at a glance. | 🔴 [M] |
| US-CMD-03 | As a Commander, I want each swarm's centre of mass on the map so I can assess cohesion without individual UAV positions. | 🔴 [M] |
| US-CMD-04 | As a Commander, I want both UAVs highlighted in distinct colours before an inter-swarm swap executes so I prevent accidental reassignments. | 🔴 [M] |
| US-CMD-05 | As a Commander, I want camera feeds on the same screen as the map so I maintain full situational awareness. | 🟡 [S] |
| US-CMD-06 | As a Commander, I want a pop-up naming the recipient when a dive command is issued so I can verify the correct entity received it. | 🔴 [M] |

### 7.2 UAV Operator Stories

| ID | Story | Priority |
|---|---|---|
| US-OPR-01 | As an Operator, I want to click a UAV on the map and see speed, altitude, fuel, position and warnings in a summary panel immediately. | 🔴 [M] |
| US-OPR-02 | As an Operator, I want to middle-click a map location while a UAV is selected to direct that UAV there without opening a form. | 🔴 [M] |
| US-OPR-03 | As an Operator, I want middle-double-click to open a context menu (Go to Point, Define Target, Define Marker, Cancel). | 🔴 [M] |
| US-OPR-04 | As an Operator, I want to select multiple UAVs by holding left and dragging a circular region to apply group commands. | 🔴 [M] |
| US-OPR-05 | As an Operator, I want right-click to always cancel my current tool and return to Select for instant recovery. | 🔴 [M] |
| US-OPR-06 | As an Operator, I want to centre the map on my selected UAV with a single click so I do not lose track of it. | 🔴 [M] |
| US-OPR-07 | As an Operator, I want the dive trajectory rendered on the map after issuing a dive command so I can verify the projected endpoint. | 🔴 [M] |
| US-OPR-08 | As an Operator, I want telemetry values to update ≈ 5 times per second so text is readable rather than flickering. | 🔴 [M] |

### 7.3 Mission Planner Stories

| ID | Story | Priority |
|---|---|---|
| US-PLN-01 | As a Planner, I want to draw polyline routes, name them, view total length and save them for mission assignment. | 🔴 [M] |
| US-PLN-02 | As a Planner, I want to reverse a route with a single action so I can reuse it for a return leg without redrawing. | 🔴 [M] |
| US-PLN-03 | As a Planner, I want to define named targets with three visually distinct priority levels (Low, Important, Critical). | 🔴 [M] |
| US-PLN-04 | As a Planner, I want to draw polygon and circular areas, see their size in m², and edit attributes without redrawing. | 🔴 [M] |
| US-PLN-05 | As a Planner, I want to measure distances in metres and areas in m² using the Ruler tool. | 🔴 [M] |
| US-PLN-06 | As a Planner, I want to save all planning objects and reload them later so work persists between sessions. | 🔴 [M] |
| US-PLN-07 | As a Planner, I want to drag tasks on the timeline to reorder them without deleting and recreating. | 🔴 [M] |
| US-PLN-08 | As a Planner, I want to add new tasks by right-clicking in the timeline, in context, without navigating elsewhere. | 🔴 [M] |

---

## 8. System-Level Requirements

> **Priority:** 🔴 `[M]` Must Have &nbsp; 🟡 `[S]` Should Have &nbsp; 🟢 `[C]` Could Have

| ID | Requirement | Priority | Verification |
|---|---|---|---|
| SYS-001 | The system shall be entirely web-based. The primary operations screen shall be accessible via a modern web browser without any client-side installation. | 🔴 [M] | Open URL; confirm no install prompt. |
| SYS-002 | The system shall support simultaneous operation of multiple swarms. Every swarm shall have a unique label, distinct colour and persistent summary view. | 🔴 [M] | Two-swarm operational scenario. |
| SYS-003 | The system shall display live position and telemetry for at least 250 UAVs simultaneously without degradation of map interaction, command issuance or telemetry readability. | 🔴 [M] | 250-UAV load test. |
| SYS-004 | Planning objects — routes, targets, markers and areas — shall be persistently saveable and reloadable in a subsequent session. | 🔴 [M] | Save-and-reload round-trip test. |
| SYS-005 | The map workspace shall render as a 2.5D view supporting altitude representation, dive trajectory display and terrain elevation context. | 🔴 [M] | 2.5D map visual review and trajectory test. |
| SYS-006 | At any point during any tool interaction, the user shall be able to right-click to cancel and safely return to the Select tool without leaving the map workspace. | 🔴 [M] | Right-click cancel test across all tool states. |
| SYS-007 | The system shall communicate with the external simulator via WebSocket. Telemetry ingestion and command transmission shall be formally defined in a documented integration contract. | 🔴 [M] | Integration test with simulation owner. |
| SYS-008 | WebSocket connection loss shall be surfaced to the user as visible status information within 2 seconds. The UI shall not silently fail on a dropped connection. | 🔴 [M] | Forced network disconnect simulation test. |
| SYS-009 | The system shall be implemented as a Single-Page Application (SPA) using React + Vite with CesiumJS as the map rendering engine. | 🔴 [M] | Architecture review and successful browser build. |

---

## 9. Functional Requirements

> **Priority:** 🔴 `[M]` Must Have &nbsp; 🟡 `[S]` Should Have &nbsp; 🟢 `[C]` Could Have

---

### 9.1 Core System and Layout

| ID | Requirement | Priority |
|---|---|---|
| UI-001 | The main screen shall present the 2.5D CesiumJS map as the dominant workspace, occupying the majority of screen area at all times. | 🔴 [M] |
| UI-002 | Map tools shall be in a collapsible side panel or compact toolbar, allowing map workspace expansion when collapsed. | 🔴 [M] |
| UI-003 | A swarm summary area shall be persistently visible showing each swarm's label, assigned colour, UAV count and high-level status indicator. | 🔴 [M] |
| UI-004 | The pointer's current latitude, longitude and DTED elevation shall be displayed in the lower-right corner in a legible, compact format. | 🔴 [M] |
| UI-005 | At distant zoom levels, UAV markers that would overlap shall be automatically clustered into a single icon displaying the UAV count. | 🔴 [M] |
| UI-006 | The interface shall include a camera panel area for displaying UAV camera feeds. | 🟡 [S] |
| UI-007 | The user shall be able to enlarge the camera panel and swap it with the main map, and reverse the swap. | 🟡 [S] |
| UI-008 | Active tool indicator, selected UAV identity and WebSocket connection status shall be visible at all times without panel interaction. | 🔴 [M] |
| UI-009 | Detail panels shall open without fully obscuring the map. A minimum of 40% of map area shall remain visible while any panel is open. | 🟡 [S] |

---

### 9.2 Mouse Interaction Model

| Mouse Action | Behaviour | Applies When |
|---|---|---|
| Left click | Standard selection; UAV/object selection; vertex placement for the active drawing tool. | All tools |
| Right click | Cancels the active tool; cancels any in-progress point sequence; reverts to Select. | All tools, all states |
| Middle click | Directs the currently selected UAV toward the clicked target, marker or route point. | Select tool, UAV selected |
| Middle double-click | Opens a positional context menu: Go to Point, Define Target, Define Marker, Define Area, Cancel. | Select tool |
| Middle-button drag | Pans the map in any direction. Never captured by tool logic. | All tools |
| Mouse wheel | Zooms the map in or out around the pointer position. | All tools |

| ID | Requirement | Priority |
|---|---|---|
| INT-001 | All mouse interaction behaviours defined above shall be implemented consistently across all tool modes. | 🔴 [M] |
| INT-002 | Right-click shall always cancel the active tool and return to Select, regardless of the current interaction sequence depth. | 🔴 [M] |
| INT-003 | Middle-button drag shall always pan the map and shall never be intercepted by tool selection or drawing logic. | 🔴 [M] |
| INT-004 | Middle-click shall only direct a UAV when a UAV is explicitly selected. No command shall be issuable with an empty selection context. | 🔴 [M] |
| INT-005 | The active tool state shall always be visually indicated — highlighted button, cursor shape change, or on-map label. | 🔴 [M] |
| INT-006 | In-progress drawing interactions shall be rendered as a live preview on the map as the user moves the mouse. | 🔴 [M] |
| INT-007 | After a right-click cancellation, any in-progress drawing vertices shall be discarded with no partial objects left on the map. | 🔴 [M] |

---

### 9.3 Select Tool

| ID | Requirement | Priority |
|---|---|---|
| SEL-001 | Left-clicking a UAV, target, route, area or other map object shall select it and open its relevant detail context or summary panel. | 🔴 [M] |
| SEL-002 | A selected UAV shall be visually emphasised on the map (distinct colour, outline or icon change) regardless of selection source. | 🔴 [M] |
| SEL-003 | The user shall hold the left button and drag to define a circular region, selecting all UAVs within — similar to desktop file selection. | 🔴 [M] |
| SEL-004 | Multiple selected UAVs shall share a distinct "selected" visual treatment that clearly distinguishes them from unselected UAVs. | 🔴 [M] |
| SEL-005 | After a circular drag selection, the user shall be able to direct the group to a map location via the appropriate command flow. | 🔴 [M] |
| SEL-006 | Middle-button drag shall pan the map while Select is active and shall not interfere with circular drag selection. | 🔴 [M] |
| SEL-007 | Selecting a UAV belonging to a swarm shall simultaneously highlight that UAV in the swarm panel. | 🔴 [M] |

---

### 9.4 Ruler Tool

| ID | Requirement | Priority |
|---|---|---|
| RUL-001 | The Ruler tool shall support three measurement modes: linear (m), circular area (m²) and polygon area (m²). | 🔴 [M] |
| RUL-002 | Linear measurements shall be displayed in metres (m). | 🔴 [M] |
| RUL-003 | Circular and polygon area measurements shall be displayed in square metres (m²). | 🔴 [M] |
| RUL-004 | Measurement results shall be displayed as a readable label on the map, not obscuring nearby operational objects. | 🔴 [M] |
| RUL-005 | Right-clicking an existing ruler measurement on the map shall open a context menu with at minimum a Delete action. | 🔴 [M] |
| RUL-006 | Measurement labels shall update in real time as the user moves the mouse during vertex placement. | 🟡 [S] |
| RUL-007 | Multiple ruler measurements shall be simultaneously storable within a session (non-persistent; cleared on session end). | 🟡 [S] |

---

### 9.5 Target Tool

**Priority Level Visual Reference:**

| Priority Level | Intent | Suggested Visual Treatment |
|---|---|---|
| Low | Informational or lower-priority target. | Neutral colour (grey/blue); standard icon weight. |
| Important | Target relevant to the active operational plan. | Elevated colour (yellow/amber); medium icon prominence. |
| Critical | High-priority target requiring immediate attention. | High-contrast colour (red); largest or most emphatic icon. |

| ID | Requirement | Priority |
|---|---|---|
| TGT-001 | When the Target tool is active, left-clicking a map location shall open the Target Details panel for that location. | 🔴 [M] |
| TGT-002 | Targets shall support three priority levels — Low, Important and Critical — each with a visually distinct representation. | 🔴 [M] |
| TGT-003 | The Target Details panel shall include: target name, display colour, location (lat/lon/alt in WGS84/EGM96) and priority level. | 🔴 [M] |
| TGT-004 | The Target Details panel shall include Save and Delete actions. | 🔴 [M] |
| TGT-005 | A saved target shall be persistently visible on the map until explicitly deleted. | 🔴 [M] |
| TGT-006 | Right-clicking an existing target on the map shall open the Target Details panel enabling editing. | 🔴 [M] |
| TGT-007 | The target's map location shall be editable through the details panel after initial creation. | 🔴 [M] |
| TGT-008 | Defined targets shall be commandable to UAVs via the "Go to Target" mission command. | 🔴 [M] |

---

### 9.6 Draw Tool — Routes, Areas and Drawings

#### 9.6.1 Polyline — Route Drawing

| ID | Requirement | Priority |
|---|---|---|
| DRW-001 | The user shall draw a polyline route by clicking successive map locations. Each click places a vertex. | 🔴 [M] |
| DRW-002 | The Route Details panel shall display the route name and coordinates (lat/lon/alt in WGS84/EGM96) of every vertex. | 🔴 [M] |
| DRW-003 | The user shall edit the route name and each vertex's coordinates directly in the panel, without redrawing. | 🔴 [M] |
| DRW-004 | The route shall be reversible with a single "Reverse Route" action. A 1→2→3 route becomes commandable as 3→2→1. | 🔴 [M] |
| DRW-005 | The Route Details panel shall display the total route length in metres, calculated across all vertices. | 🔴 [M] |
| DRW-006 | The Route Details panel shall include Save and Delete actions. | 🔴 [M] |
| DRW-007 | Saved routes shall be commandable to individual UAVs or swarms as a "Follow Route" mission command. | 🔴 [M] |
| DRW-008 | When Follow Route is issued, the planned track shall appear on the map immediately and persist while the command is active. | 🔴 [M] |

#### 9.6.2 Polygon and Circle — Area Drawing

| ID | Requirement | Priority |
|---|---|---|
| DRW-009 | The user shall draw a polygon area by clicking successive vertices and closing the shape to commit the area. | 🔴 [M] |
| DRW-010 | The Area Details panel shall display: area name, display colour, icon, hatched-display toggle, and area in m². | 🔴 [M] |
| DRW-011 | All values in the Area Details panel shall be editable without requiring the area to be deleted and redrawn. | 🔴 [M] |
| DRW-012 | Area size (m²) shall be automatically recalculated whenever the polygon geometry changes. | 🔴 [M] |
| DRW-013 | Areas shall be saveable and reloadable across sessions with all geometric and visual attributes intact. | 🔴 [M] |
| DRW-014 | The user shall draw a circle by clicking a centre point and dragging to define the radius. | 🔴 [M] |
| DRW-015 | Circular drawings shall support the same name, colour, icon and display attributes as polygon areas. | 🔴 [M] |
| DRW-016 | A "Circle" command shall be issuable to a UAV referencing a specific drawn circle definition. | 🔴 [M] |
| DRW-017 | Colour, size and position of any drawing object shall be adjustable through the details panel without redrawing. | 🔴 [M] |

---

### 9.7 Expander / Timeline Tool

| ID | Requirement | Priority |
|---|---|---|
| TML-001 | Activating the Expander tool shall open the timeline view. It shall be dismissible without losing operational context. | 🔴 [M] |
| TML-002 | The timeline shall display the planned task schedule for the selected swarm or individual UAV. | 🔴 [M] |
| TML-003 | Swarm rows in the timeline shall expand accordion-style to reveal individual UAV sub-rows by tail number. | 🔴 [M] |
| TML-004 | Historical commands shall be visually distinguished from planned tasks immediately and legibly. | 🔴 [M] |
| TML-005 | The user shall add tasks by right-clicking in the timeline area or via an explicit "Add Task" action. | 🔴 [M] |
| TML-006 | Tasks shall be reorderable by drag and drop on the timeline. | 🔴 [M] |
| TML-007 | The system shall warn the user if a drag-and-drop reorder would conflict with a task currently executing or already applied. | 🟡 [S] |
| TML-008 | The currently viewed entity context shall be clearly indicated in the timeline header at all times. | 🔴 [M] |
| TML-009 | The timeline view shall not prevent map reference; the map shall remain partially visible while the timeline is open. | 🟡 [S] |

---

### 9.8 Swarm Management

| ID | Requirement | Priority |
|---|---|---|
| SWM-001 | UAVs shall be groupable into named, colour-coded swarms. The initial build shall include a sample five-UAV swarm flight. | 🔴 [M] |
| SWM-002 | Each swarm shall have a unique label, distinct display colour, and a summary showing swarm name, UAV count and general status. | 🔴 [M] |
| SWM-003 | Formation options shall be available for the selected swarm. The user shall select a type and issue the command to that swarm. | 🔴 [M] |
| SWM-004 | When a UAV belonging to a swarm is selected on the map, it shall be simultaneously highlighted in the swarm panel. | 🔴 [M] |
| SWM-005 | UAV swap between swarms: (a) dropdown selection; (b) both highlighted in distinct colours; (c) confirmation dialog; (d) execute on confirm. | 🔴 [M] |
| SWM-006 | The centre of mass of each swarm shall be displayed on the map as a distinct indicator. | 🔴 [M] |
| SWM-007 | A single "Centre UAV" action shall reposition the map view to centre on the currently selected UAV. | 🔴 [M] |
| SWM-008 | Commands issued to a swarm shall apply to all UAVs in it. The affected swarm shall be identified in all resulting notifications. | 🔴 [M] |
| SWM-009 | Multiple swarms shall be simultaneously visible and unambiguously distinguishable on the map, panel and timeline. | 🔴 [M] |

---

### 9.9 UAV Management and Summary Panel

| ID | Information Group | Fields | Priority |
|---|---|---|---|
| UAV-001 | Panel opening | A UAV summary panel shall open whenever a UAV is selected from the map, swarm panel or list view. | 🔴 [M] |
| UAV-002 | Consistency | The same panel layout and data model shall be used regardless of selection source. | 🔴 [M] |
| UAV-003a | Identity | Tail number (e.g. UAV 01), attached swarm name. | 🔴 [M] |
| UAV-003b | Live telemetry | Speed, altitude, current position (lat/lon), heading and other essential flight data. | 🔴 [M] |
| UAV-003c | Fuel and range | Current fuel quantity and estimated range at current fuel/speed state. | 🔴 [M] |
| UAV-003d | Mission status | If a target is commanded — distance and ETA; distance to the takeoff runway. | 🔴 [M] |
| UAV-003e | Reference distances | Dropdown to select any marker or target; panel displays distance to the selected reference. | 🔴 [M] |
| UAV-003f | Warnings | A concise, readable list of active alarms and fault conditions. | 🔴 [M] |
| UAV-003g | Environmental data | Wind direction in degrees and wind speed. | 🔴 [M] |
| UAV-004 | Refresh rate | Panel text values shall refresh at ≈ 5 Hz (every 200 ms), independent of the 30 Hz telemetry data rate. | 🔴 [M] |
| UAV-005 | Conciseness | Information shall be presented simply and concisely. No decorative element shall increase reading time for a critical value. | 🔴 [M] |

---

### 9.10 Mission Commands

| Command | Description |
|---|---|
| Taxi | Initiates the ground-movement / taxi workflow. |
| Takeoff | Commands the UAV to transition to the takeoff phase; creates a visible record in the timeline. |
| Climb | Transitions the UAV into the defined climb profile. |
| Follow Route | Commands the UAV to follow a selected route. The planned track renders on the map immediately. |
| Join Swarm | Adds the UAV to a specified swarm structure. |
| Leave Swarm | Removes the UAV from its current swarm context. |
| Go to Point | Navigates the UAV toward a user-specified map coordinate. |
| Go to Target | Navigates the UAV toward a pre-defined named target. |
| Immediate Dive | Issues an immediate dive. Mandatory confirmation pop-up; trajectory rendered on map. |
| Return to Runway | Initiates return to the designated takeoff or landing runway. |

| ID | Requirement | Priority |
|---|---|---|
| MSN-001 | All ten mission command types shall be implemented and assignable to individual UAVs or entire swarms. | 🔴 [M] |
| MSN-002 | Commands shall be assignable through the timeline panel, UAV summary panel, or map-based command gestures. | 🔴 [M] |
| MSN-003 | Historical commands shall be visible in the timeline and visually distinguished from planned tasks. | 🔴 [M] |
| MSN-004 | Queued command order shall be reorderable by drag and drop in the timeline. | 🔴 [M] |
| MSN-005 | The system shall warn if a drag-and-drop reorder conflicts with a task currently executing or already applied. | 🟡 [S] |
| MSN-006 | When Follow Route is issued, the planned track shall appear on the map immediately and persist while the command is active. | 🔴 [M] |
| MSN-007 | When Go to Point or Go to Target is issued, the intended destination shall be visually marked on the map. | 🔴 [M] |
| MSN-008 | A Circle command shall reference a specific drawn circle; the association shall be visually clear on map and timeline. | 🔴 [M] |
| MSN-009 | Individual and bulk mission cancellation shall be supported; the system shall remain stable during bulk cancellation of all 250 active missions. | 🔴 [M] |
| MSN-010 | Every command shall generate a record with: target ID, command type, parameters and issuance timestamp. | 🔴 [M] |

---

### 9.11 Dive Trajectory and Notifications

| ID | Requirement | Priority |
|---|---|---|
| DIVE-001 | When an Immediate Dive is issued, an informational pop-up shall appear naming the specific swarm or UAV that received the command. | 🔴 [M] |
| DIVE-002 | After a dive command, the projected trajectory shall be rendered on the map using: current speed, current altitude and the specified dive angle (default: 25°). | 🔴 [M] |
| DIVE-003 | A real-time dive trajectory preview shall be available as an optional display — updating continuously based on the selected UAV's instantaneous speed and altitude. | 🟡 [S] |
| DIVE-004 | The real-time dive trajectory preview shall be togglable (enable / disable). Default state: disabled. | 🟡 [S] |
| DIVE-005 | Dive trajectory visualisations shall be rendered in the 2.5D map plane, accounting for altitude and terrain context. | 🔴 [M] |

---

### 9.12 Telemetry Display and Live Data

| ID | Requirement | Priority |
|---|---|---|
| TEL-001 | UAV position and orientation shall be updated at ≈ 30 Hz by calling CesiumJS entity methods directly, bypassing React state entirely. | 🔴 [M] |
| TEL-002 | All incoming telemetry shall be stored in a React-external store (plain JS object or single `useRef`), keyed by UAV ID. | 🔴 [M] |
| TEL-003 | Panel text data shall be pushed to the display at ≈ 5 Hz (every 200 ms) via a `setInterval` mechanism. | 🔴 [M] |
| TEL-004 | Minimum required telemetry fields per UAV: UAV ID, Swarm ID, latitude, longitude, altitude, heading, speed. | 🔴 [M] |
| TEL-005 | Missing or malformed packets shall be logged and silently discarded — no crashes, visual corruption or incorrect commands. | 🔴 [M] |
| TEL-006 | WebSocket connection status (connected, reconnecting, disconnected) shall be indicated as a persistent status badge at all times. | 🔴 [M] |
| TEL-007 | WebSocket messages shall carry a type prefix so telemetry frames and command-response frames are unambiguously distinguishable. | 🔴 [M] |

---

### 9.13 Camera Panel

| ID | Requirement | Priority |
|---|---|---|
| CAM-001 | A camera panel area shall be allocated in the operations screen layout for displaying UAV camera feeds. | 🟡 [S] |
| CAM-002 | The camera panel shall be enlargeable without navigating away from the main operations screen. | 🟡 [S] |
| CAM-003 | The user shall be able to swap the camera panel and the main map and reverse the swap. | 🟡 [S] |
| CAM-004 | When the camera view is primary, swarm summary, tool panel and WebSocket status shall remain accessible. | 🟡 [S] |

---

### 9.14 Save, Load and Persistence

| ID | Requirement | Priority |
|---|---|---|
| SAVE-001 | Routes shall be saveable and reloadable with all vertices, names and attributes intact. | 🔴 [M] |
| SAVE-002 | Targets shall be saveable and reloadable with name, map location, colour and priority level preserved. | 🔴 [M] |
| SAVE-003 | Markers shall be saveable and reloadable with their name and map location. | 🔴 [M] |
| SAVE-004 | Areas (polygon and circle) shall be saveable and reloadable with all visual and geometric attributes intact. | 🔴 [M] |
| SAVE-005 | A save action shall provide explicit user feedback confirming success. A failed save shall display an error message. | 🔴 [M] |
| SAVE-006 | A load action shall restore the full on-map state of all saved objects, immediately visible, selectable and editable. | 🔴 [M] |
| SAVE-007 | Saved objects shall be independently deletable. Deleting one shall not affect any other saved object. | 🔴 [M] |

---

## 10. Non-Functional Requirements

### 10.1 Performance

| ID | Requirement | Target |
|---|---|---|
| PERF-001 | Smooth map interaction (pan, zoom, select, draw) with 250 simultaneously active UAVs. | < 100 ms perceived response latency |
| PERF-002 | UAV position and orientation updates applied at the full incoming telemetry rate for all 250 UAVs. | ≈ 30 Hz maintained |
| PERF-003 | Panel text refresh limited to 5 Hz to maintain readability and limit DOM update cost. | 5 Hz / every 200 ms |
| PERF-004 | UI remains fully responsive during bulk mission cancellation of all active missions across all swarms. | No visible UI freeze |
| PERF-005 | WebSocket message processing shall not block the browser's main UI thread. | < 5 ms per frame |
| PERF-006 | React component re-renders shall not be triggered by incoming telemetry data. | Zero re-renders from telemetry packets |
| PERF-007 | Initial page load time (including CesiumJS bundle) shall be acceptable on a standard development workstation. | Target: < 10 seconds |

### 10.2 Usability

| ID | Requirement |
|---|---|
| USE-001 | The active tool shall always be clearly indicated — highlighted button, cursor shape change, or on-map label. |
| USE-002 | A minimum of 40% of map area shall remain visible while any panel is open. |
| USE-003 | Immediate Dive, inter-swarm UAV swap and bulk cancel shall require explicit confirmation showing the recipient entity. |
| USE-004 | Swarm display colours shall be perceptually distinguishable from one another, from selected-state colours, from target priority colours and from alarm colours. |
| USE-005 | Switching between timeline, camera and map views shall not reset the user's operational context. |
| USE-006 | All panels, overlays and dialogs shall be dismissable using only the mouse. |
| USE-007 | Confirmation dialogs shall include the target entity's name and a clear description of the action to be taken. |

### 10.3 Reliability and Error Handling

| ID | Requirement |
|---|---|
| REL-001 | WebSocket disconnection shall be detected and the user notified within 2 seconds of the connection dropping. |
| REL-002 | Upon WebSocket reconnection, the system shall automatically resume telemetry processing without requiring a page refresh. |
| REL-003 | A failed save operation shall display a user-visible error message. The system shall never silently discard planning objects. |
| REL-004 | Malformed telemetry packets shall be logged and discarded. They shall not cause crashes, map errors or incorrect commands. |
| REL-005 | Right-click cancel shall function correctly under all conditions — WebSocket outage, partial load states, any tool error state. |
| REL-006 | No irreversible command (Dive, bulk cancel, swap) shall execute without an explicit confirmation naming the recipient entity. |

### 10.4 Maintainability

| ID | Requirement |
|---|---|
| MNT-001 | The codebase shall follow a modular, component-based structure consistent with React and Vite conventions. |
| MNT-002 | The integration contract (WebSocket message schema, field definitions, command format, response format) shall be a standalone document in the project repository. |
| MNT-003 | Each map tool's logic shall be encapsulated in a separate, independently testable module. Tool modules shall not share state except through the documented `uavStore` API. |
| MNT-004 | The telemetry store, rendering update loop and panel refresh throttle shall be clearly separated in code with inline comments explaining the performance rationale. |
| MNT-005 | The source-code delivery package shall include a README describing: dependency installation, dev server, production build and WebSocket endpoint configuration. |

---

## 11. Architecture and Technical Design

> **Note:** The architecture described here represents the proposal from the source notes. Final technology selections shall be validated by the project team.

### 11.1 Layer Architecture Overview

| Layer | Technology Stack | Responsibility |
|---|---|---|
| 1. Foundation (UI) | React + Vite + CesiumJS (WebGL) | Single-page web application; 2.5D/3D geospatial visualisation; GPU-assisted entity rendering for 250+ UAVs. |
| 2. Communication | WebSocket + array-serialised protocol | Persistent bi-directional real-time channel: telemetry from simulator to UI; commands from UI to simulator. |
| 3. State Management | React-external store (`window.uavStore` or `useRef`) | Holds high-frequency telemetry keyed by UAV ID. Prevents React from re-rendering 30 times per second. |
| 4. Rendering | Direct CesiumJS entity update + throttled panel refresh | Position updates via `entity.position.setValue()` at 30 Hz; panel text refreshed at 5 Hz via `setInterval`. |

### 11.2 Communication Layer — WebSocket Protocol

Proposed telemetry frame format *(must be confirmed with simulation owner before Week 3 ends)*:

```
[ [UAV_ID, Swarm_ID, Lat, Lon, Alt, Heading, Speed], [...], ... ]
```

Array-based serialisation is chosen over per-UAV JSON objects to reduce text-parsing overhead when transmitting state for 250 UAVs at 30 Hz.

| ID | Requirement | Priority |
|---|---|---|
| COM-001 | The integration contract shall be formally signed off before Week 3 ends. | 🔴 [M] |
| COM-002 | WebSocket messages shall carry a type prefix so telemetry and command-response frames are distinguishable. | 🔴 [M] |
| COM-003 | Target telemetry rate: 30 Hz. The system shall handle rate variation gracefully without crashing. | 🔴 [M] |
| COM-004 | Every command transmitted shall carry: target UAV/Swarm ID, command type, parameters and timestamp. | 🔴 [M] |
| COM-005 | Command-response messages from the simulator shall be reflected in the timeline and map state. | 🔴 [M] |
| COM-006 | Connection loss shall trigger a visible indicator within 2 seconds. On reconnection, telemetry shall resume automatically. | 🔴 [M] |

### 11.3 State Management Strategy

- Incoming telemetry frames shall be written to `window.uavStore` or a single React `useRef` container — **never** to `useState` or Redux.
- The store shall be keyed by UAV ID, holding the latest telemetry packet per UAV.
- When a panel component needs to display data for the selected UAV, it reads from the store via the 5 Hz throttled refresh.
- Swarm membership, route assignments and command records — which change infrequently — may use React state where appropriate.

### 11.4 Rendering Strategy

**UAV position updates (30 Hz):**
- When a telemetry packet arrives, the CesiumJS entity's position is updated directly via `entity.position.setValue()`.
- This update path bypasses React entirely, ensuring map rendering remains smooth at 250 UAVs.

**Panel text updates (5 Hz):**
- A `setInterval` running at 200 ms reads the latest telemetry from `uavStore` for the selected UAV.
- It pushes new values to summary panel components via a minimal, isolated React state update.
- Only selected-UAV panel components participate in each tick's re-render.

### 11.5 Command and Status Flow

| Step | Flow Description |
|---|---|
| 1 | Simulator sends a telemetry frame (array of UAV states) over WebSocket. |
| 2 | WebSocket handler identifies the message as telemetry and writes each UAV record to `uavStore[UAV_ID]`. |
| 3 | For each UAV record, the corresponding CesiumJS entity's position and orientation are updated directly at 30 Hz. |
| 4 | `setInterval` (5 Hz) reads `uavStore[selectedUAVId]` and updates summary panel components via a scoped React state update. |
| 5 | Operator creates a command via map gesture, timeline panel or UAV summary panel action. |
| 6 | Command is packaged with target context, command type, parameters and timestamp. |
| 7 | Command is transmitted to the simulator over WebSocket and logged to the UI-side command history. |
| 8 | Timeline reflects the new command as "planned"; transitions to "historical" upon confirmed execution. |
| 9 | If the command is Dive, a trajectory is rendered on the map and a pop-up names the recipient. |

---

## 12. Data Models and Integration Contracts

### 12.1 Telemetry Frame Schema *(Proposed — Requires Sign-off)*

| Index | Field Name | Type | Unit | Notes |
|---|---|---|---|---|
| 0 | UAV_ID | integer | — | Unique, stable UAV identifier within the session. |
| 1 | Swarm_ID | integer | — | Swarm membership. 0 or null if not in any swarm. |
| 2 | Lat | float64 | degrees | WGS84 latitude. |
| 3 | Lon | float64 | degrees | WGS84 longitude. |
| 4 | Alt | float64 | metres | EGM96 altitude above geoid. |
| 5 | Heading | float32 | degrees | True heading, 0.0–359.9°. |
| 6 | Speed | float32 | m/s | Current ground speed. |
| 7+ | Extended fields | TBD | TBD | Fuel level, wind direction, wind speed, alarm codes. Defined in integration contract. |

### 12.2 Command Message Schema *(Proposed)*

```json
{
  "type":        "command",
  "command_id":  "<uuid>",
  "issued_at":   "<ISO 8601 timestamp>",
  "target_type": "uav | swarm",
  "target_id":   <integer>,
  "command":     "<command_name>",
  "parameters":  { }
}
```

| Command Name | Required Parameters |
|---|---|
| `go_to_point` | `{ "lat": float, "lon": float, "alt": float }` |
| `go_to_target` | `{ "target_id": string }` |
| `follow_route` | `{ "route_id": string, "reversed": boolean }` |
| `circle` | `{ "circle_id": string }` |
| `immediate_dive` | `{ "angle": float }` (default: 25.0) |
| `join_swarm` | `{ "swarm_id": integer }` |
| `leave_swarm / taxi / takeoff / climb / return_to_runway` | `{}` |
| `cancel_mission` | `{ "scope": "individual | all" }` |
| `formation` | `{ "formation_type": string }` |

---

## 13. Six-Week Delivery Plan

> A demonstrable, incrementally validated build is produced at the end of each week. No major integration risk is deferred to the final week.

### Week 1 — Foundation, Core Layout and Basic Toolset
*Goal: Establish the complete operational scaffold on which all subsequent features are layered.*

| # | Deliverable | Description |
|---|---|---|
| 1.1 | Main 2.5D operations screen | Browser-accessible SPA with CesiumJS map as central workspace. |
| 1.2 | Collapsible tool panel | Sidebar containing all five tool buttons. |
| 1.3 | Select tool | Click selection; circular drag selection; selected-state highlight. |
| 1.4 | Ruler tool | Linear, circular and polygon measurement modes with m / m² display. |
| 1.5 | Target tool | Click to create; Target Details panel; priority levels; save; delete. |
| 1.6 | Draw tool | Polyline and polygon drawing; Route Details and Area Details panels. |
| 1.7 | Expander / Timeline (scaffold) | Opens timeline panel; swarm accordion; basic task row display. |
| 1.8 | Sample five-UAV swarm | Pre-configured swarm with colours, labels and summary panel. |
| 1.9 | UAV clustering | Cluster markers at distant zoom; display UAV count per cluster. |
| 1.10 | Camera panel | Panel area; enlargement; map-camera swap capability. |
| 1.11 | Right-click cancellation | Right-click correctly cancels all tool interactions and returns to Select. |
| **1.12** | **End-of-Week Demo** | **Walkthrough of all five tools and sample swarm on the main screen.** |

### Week 2 — UAV Summary, Swarm Operations and Telemetry Layer
*Goal: Complete the UAV data presentation layer and all swarm management features.*

| # | Deliverable | Description |
|---|---|---|
| 2.1 | Formation commands | Formation type selector for the selected swarm; command issuance. |
| 2.2 | Pointer coordinate display | Real-time lat/lon and DTED at cursor; lower-right corner display. |
| 2.3 | Dive trajectory preview | Real-time arc based on speed/altitude/25°; toggleable on/off. |
| 2.4 | Full UAV summary panel | All seven information groups; 5 Hz text refresh. |
| 2.5 | Selected UAV highlighting | Selected UAV highlighted in map and swarm panel. |
| 2.6 | Inter-swarm UAV swap | Dropdown selection → colour highlight → confirmation → execution. |
| 2.7 | Centre UAV action | Single-action map re-centring on selected UAV. |
| 2.8 | Centre of mass display | Swarm centre of mass rendered on map per swarm. |
| 2.9 | Middle-click / double-click | Go-to-point via middle-click; context menu via middle-double-click. |
| **2.10** | **End-of-Week Demo** | **UAV summary panel; all swarm commands; swap workflow; dive preview.** |

### Week 3 — Simulator Integration and Route / Circle Commands
*Goal: Establish the real-time data pipeline and bidirectional command channel.*

| # | Deliverable | Description |
|---|---|---|
| 3.1 | Simulator integration kick-off | Joint session with simulation owner; integration contract confirmed. |
| 3.2 | WebSocket implementation | Connection lifecycle, telemetry ingestion, command transmission, status indicator. |
| 3.3 | uavStore (external state) | Telemetry stored outside React; 30 Hz position updates to CesiumJS. |
| 3.4 | Panel refresh throttle | `setInterval` at 200 ms updating selected UAV summary panel only. |
| 3.5 | Follow Route command | Command issued; planned track rendered on map. |
| 3.6 | Circle and line drawing | Create circular/linear drawings; edit colour, size and position. |
| 3.7 | Circle command | "Circle" task commandable to a UAV referencing a drawn circle. |
| 3.8 | Timeline — full task views | Functional accordion; swarm vs. individual UAV views; task history. |
| 3.9 | Integration contract signed | Field-by-field schema confirmed with simulation owner. |
| **3.10** | **End-of-Week Demo** | **Live telemetry received; basic commands sent and confirmed by simulator.** |

### Week 4 — Full Mission Command Set and Timeline Completion
*Goal: Enable complete end-to-end mission planning and execution workflows.*

| # | Deliverable | Description |
|---|---|---|
| 4.1 | All ten mission command types | Taxi, Takeoff, Climb, Follow Route, Join Swarm, Leave Swarm, Go to Point, Go to Target, Immediate Dive, Return to Runway. |
| 4.2 | Task assignment via timeline | All mission types assignable through the timeline panel. |
| 4.3 | Drag-and-drop task reordering | Timeline drag-and-drop with conflict warning. |
| 4.4 | Command history in timeline | Historical commands displayed and visually distinguished from planned tasks. |
| 4.5 | Map destination indicators | Go to Point / Go to Target destinations marked on map. |
| 4.6 | Immediate Dive pop-up | Pop-up identifying the recipient; requires acknowledgment. |
| 4.7 | Post-command dive trajectory | Trajectory rendered on map after dive command. |
| 4.8 | Bulk and individual cancellation | Cancel at individual and all-UAV scope; system stability verified. |
| **4.9** | **End-of-Week Demo** | **End-to-end mission lifecycle; Immediate Dive scenario.** |

### Week 5 — Integration Testing, Performance Validation and Stability
*Goal: Validate the full system under realistic multi-swarm load; resolve all earlier defects.*

| # | Deliverable | Description |
|---|---|---|
| 5.1 | Multi-swarm operational scenario | Full mission from scratch with at least two swarms. |
| 5.2 | 250-UAV performance test | Load test: 30 Hz update rate, map usability, panel readability confirmed. |
| 5.3 | Bulk cancellation resilience | Cancel all active missions simultaneously; system stability confirmed. |
| 5.4 | Dive notification and trajectory | Pop-up, recipient identity and trajectory all validated under test conditions. |
| 5.5 | Save/load regression | All planning object types saved and reloaded correctly. |
| 5.6 | WebSocket disconnect/reconnect | Forced disconnect; status surfaced within 2 s; auto-resume on reconnect. |
| 5.7 | Defect resolution | All critical and high-severity defects from Weeks 1–4 resolved. |
| 5.8 | Feature regression sweep | All features re-verified after full integration scenario. |
| **5.9** | **End-of-Week Demo** | **Full integrated system candidate; acceptance testing can begin.** |

### Week 6 — Final Delivery (03 Aug – 08 Aug)
*Goal: Close the project cleanly and deliver all required artifacts.*

| # | Deliverable | Description |
|---|---|---|
| 6.1 | Final defect resolution | All remaining blocking and high-priority defects resolved. |
| 6.2 | Requirements completion review | Each requirement reviewed and completion status documented. |
| 6.3 | Source-code delivery package | Clean codebase with README, build instructions and integration contract. |
| 6.4 | Project presentation | Slide deck and live demonstration prepared and delivered. |
| **6.5** | **Final Deliverable** | **Source code + presentation + requirements sign-off.** |

---

## 14. Testing and Acceptance Approach

### 14.1 Test Strategy

| Test Type | Frequency | Responsible |
|---|---|---|
| Unit / component test | Each new feature addition | Developer |
| Weekly integration scenario | End of each week (Weeks 1–5) | Developer + weekly reviewer |
| Performance / load test | Week 5 (re-run if architecture changes) | Developer |
| Full acceptance test | Week 6 | Developer + project approver |

### 14.2 Test Areas and Acceptance Checks

| Test Area | What is Verified |
|---|---|
| Tool functional flows | Select, Ruler, Target, Draw and Expander — all tested end-to-end. |
| Mouse interaction model | Left click, right click, middle click, middle double-click, pan and zoom verified in all tool states. |
| Multi-swarm operations | Two or more swarms distinguishable simultaneously; formation, swap, centre-of-mass and selection highlighting all function correctly. |
| Telemetry and rendering | 250-UAV scenario: positions update continuously, map responsive, panel text legible at 5 Hz, no React re-renders from telemetry. |
| Command resilience | Individual and bulk task assignment, cancellation and reordering all complete correctly. |
| Dive scenario | Pop-up appears, names the correct recipient and is dismissed. Trajectory rendered using correct parameters. |
| Save and reload | All planning object types saved and reloaded with all attributes intact. |
| WebSocket reliability | Forced disconnect: UI shows status within 2 seconds. Reconnect: telemetry resumes automatically. |
| Right-click cancel matrix | Right-click tested at every interaction step for every tool — interaction cancelled, no partial objects left, Select becomes active. |

### 14.3 Defect Prioritisation

| Severity | Definition | Resolution Target |
|---|---|---|
| **Critical** | Blocks a core operational workflow; risk of incorrect command; crash or data corruption. | Resolved before the next weekly demonstration. |
| **High** | Significant functional gap; degrades operator usability; incorrect data displayed. | Resolved within the same week as discovery. |
| **Medium** | Minor behavioural mismatch; cosmetic issue affecting readability without operational risk. | Tracked; resolved before final delivery. |
| **Low** | Cosmetic or polish item; no operational impact; no functional deviation. | Best effort; documented in delivery notes if unresolved. |

---

## 15. Risk Register

| ID | Risk | Prob. | Impact | Mitigation Strategy |
|---|---|---|---|---|
| R-01 | Simulator integration contract undefined or changes after Week 3. | Med | High | Dedicate first day of Week 3 to a joint session. Sign off contract before any telemetry-dependent work continues. |
| R-02 | 250-UAV performance target not achievable due to React re-render overhead. | Med | High | Architecture mandates external telemetry store and direct CesiumJS updates from Week 3. Validate in Week 5; escalate if shortfall is detected earlier. |
| R-03 | CesiumJS bundle size causes unacceptable initial page load time. | Low | Med | Use Vite code-splitting and dynamic imports. Validate in Week 1. |
| R-04 | Six or more swarms exhaust the perceptually distinct colour palette. | Med | Med | Define a minimum of 8–10 distinct, accessible colours in Week 1. Validate in a 6-swarm scenario in Week 5. |
| R-05 | Drag-and-drop task reordering introduces subtle ordering bugs with active or historical commands. | Med | Med | Include conflict detection logic (MSN-005) in Week 4. Write targeted test cases for edge cases. |
| R-06 | Circular drag selection conflicts with middle-button pan. | Low | Med | INT-003 and SEL-006 mandate strict separation by mouse button. Code review enforces this. |
| R-07 | Six-week timeline too compressed — Week 3 integration overrun puts Week 4 command completeness at risk. | Med | High | Begin integration contract discussion in Week 2. Prioritise command protocol over display completeness if tradeoffs are needed. |
| R-08 | Extended telemetry fields (fuel, wind, alarms) not available in the simulator data stream. | Low | Med | Define all required fields in the integration contract. If unavailable, UI shall display "N/A" gracefully. |
| R-09 | WebSocket reconnection fails silently in specific network-disconnect scenarios. | Low | High | REL-001 mandates 2-second detection; REL-002 mandates auto-resume. Test with forced connection kills in Week 5. |
| R-10 | Immediate Dive accidentally issued to the wrong swarm or UAV. | Low | **Critical** | DIVE-001 mandates a mandatory pop-up naming the recipient. REL-006 requires explicit confirmation for all irreversible commands. Design review on dive UX in Week 4. |
| R-11 | Real-time dive trajectory preview introduces 30 Hz overhead degrading 250-UAV performance. | Low | Med | Preview applies only to the selected UAV. Off by default. If impact observed, throttle preview independently. |

---

## 16. Open Questions and Dependencies

| # | Question | Owner | Blocking | Resolution |
|---|---|---|---|---|
| OQ-01 | Exact field order, types, units and value ranges for the telemetry array, including extended fields? | Simulation owner | TEL-004, UAV-003b–g | End of Week 3 |
| OQ-02 | Command-response message format from the simulator: acknowledgment, execution state transitions, error codes? | Simulation owner | COM-005, MSN-010 | End of Week 3 |
| OQ-03 | Persistence mechanism for saved planning objects: browser localStorage, IndexedDB or server-side REST API? | Development team | SAVE-001–007 | End of Week 1 |
| OQ-04 | What formation types are available and what is the command parameter set for each? | Project team + Sim owner | SWM-003 | Week 2 |
| OQ-05 | Should the vertical datum be EGM96? Source notes use both "E96" and "EGM96" — reconcile before implementing coordinate handling. | Project team + Sim owner | TGT-003, DRW-002 | Week 3 |
| OQ-06 | Maximum number of swarms the system needs to support simultaneously? Needed to finalise colour palette design. | Project stakeholder | UI-002, SWM-002 | Week 1 |
| OQ-07 | Should the real-time dive trajectory preview (DIVE-003) be visible for the selected UAV only, or for all UAVs? | Project team | DIVE-003 | Week 2 |
| OQ-08 | Should "Centre UAV" animate the camera (flyTo) or perform an instant repositioning? | UX decision / project team | SWM-007 | Week 2 |
| OQ-09 | Which browser versions and operating systems are required targets? (Chromium assumed — confirm version floor.) | Project stakeholder | SYS-001 | Week 1 |
| OQ-10 | Is the WebSocket server URL hardcoded, supplied via environment variable, or entered by the user? | Development team | COM-001, SYS-007 | Week 3 |
| OQ-11 | Does the simulator require a handshake before beginning telemetry, or does it send immediately on connection? | Simulation owner | COM-001 | Week 3 |
| OQ-12 | How should the system behave when a UAV's telemetry stream is lost? (Hold last position / dim icon / remove after timeout) | Project team | TEL-005 | Week 3 |

---

## 17. Deliverables Checklist

### Core System and Map
- [ ] Main 2.5D CesiumJS map workspace is browser-accessible without installation.
- [ ] Collapsible tool panel with all five tool buttons is operational.
- [ ] Swarm summary panel with label, colour and UAV count is persistently visible.
- [ ] Pointer latitude / longitude / DTED display visible in lower-right corner.
- [ ] UAV clustering at distant zoom levels displays count and functions correctly.
- [ ] Camera panel displays feed area; enlargement and map-camera swap work.

### Map Tools
- [ ] **Select tool:** click selection; circular drag selection; selected-state highlighting on map and swarm panel.
- [ ] **Ruler tool:** linear (m), circular area (m²), polygon area (m²) modes; right-click delete.
- [ ] **Target tool:** create; three priority levels with distinct visuals; Target Details panel; save; delete; right-click edit.
- [ ] **Draw tool — Polyline:** draw; Route Details panel (name, vertices, total length); edit; reverse; save; delete.
- [ ] **Draw tool — Polygon:** draw; Area Details panel (name, colour, icon, hatch, size); edit; save; delete.
- [ ] **Draw tool — Circle:** draw; circle command issuable; save; delete.
- [ ] **Expander / Timeline:** accordion by swarm; task add; drag-and-drop reorder; history vs. planned distinction.

### Swarm and UAV Management
- [ ] Multiple swarms simultaneously visible with distinct colours and labels.
- [ ] Formation command selectable and issuable to selected swarm.
- [ ] UAV selected on map → highlighted in swarm panel (and vice versa).
- [ ] Inter-swarm UAV swap: dropdown → colour highlight → confirmation dialog → execution.
- [ ] Centre UAV action centres map on selected UAV.
- [ ] Swarm centre of mass visible on map per swarm.
- [ ] UAV summary panel displays all seven information groups with 5 Hz refresh.

### Mission Commands
- [ ] All ten mission command types implemented.
- [ ] Commands assignable via timeline and other applicable flows.
- [ ] Follow Route command renders planned track on map.
- [ ] Immediate Dive pop-up identifies recipient swarm/UAV.
- [ ] Post-dive trajectory rendered on map with correct parameters.
- [ ] Bulk and individual mission cancellation stable at 250 UAVs.

### Integration and Communication
- [ ] WebSocket connection to simulator established and stable.
- [ ] 30 Hz telemetry ingestion with direct CesiumJS entity updates (no React re-renders).
- [ ] 5 Hz panel refresh via `setInterval` for selected UAV text values.
- [ ] Integration contract document finalised and included in delivery package.
- [ ] Commands transmitted with correct target context, type and timestamp.
- [ ] WebSocket status indicator (connected / reconnecting / disconnected) visible at all times.
- [ ] Disconnect detected within 2 seconds; reconnect resumes telemetry automatically.

### Persistence
- [ ] Routes saved and reloaded with all vertices and attributes intact.
- [ ] Targets saved and reloaded with name, location, colour and priority.
- [ ] Markers saved and reloaded with name and location.
- [ ] Areas (polygon and circle) saved and reloaded with all attributes.

### Performance and Stability
- [ ] 250-UAV load test completed; map interaction usable; telemetry readable.
- [ ] Bulk mission cancellation tested; system remains stable and responsive.
- [ ] React re-render profiling confirms no re-renders triggered by incoming telemetry.

### Delivery Artifacts
- [ ] Source code package organised and complete.
- [ ] README documents installation, dev server, build and WebSocket endpoint configuration.
- [ ] Integration contract document included in delivery package.
- [ ] Project presentation prepared and delivered.
- [ ] Requirements completion review signed off by the approver.
- [ ] Final defect list documented with severity and resolution status.

---

## 18. Approvals

| Role | Name / Signature | Date |
|---|---|---|
| Prepared by | | |
| Technical Reviewed by | | |
| Approved by | | |

---

*Project-UAV PRD — Version 1.0 — End of Document*
