# Phase 1 UI/UX Professionalization Audit Report

**Target Scope:** Phase 1 — Surface & UX Polish (7 Key Pillars)  
**Reference Document:** [UI_UX_PROFESSIONALIZATION_ASSESSMENT.md](file:///c:/Users/PC_9667/Desktop/suru_cc/docs/UI_UX_PROFESSIONALIZATION_ASSESSMENT.md)  
**Audit Objective:** Evaluate the current frontend codebase (`Code/frontend/src`) against the 7 Phase 1 requirements, identifying existing code fragments, architectural gaps, ungoverned styles, and concrete implementation fixes.

---

## 1. Executive Summary & Audit Matrix

The frontend codebase (~70 components) possesses strong foundational architectural elements (e.g., stroke-based icon system, centralized theme token definitions in `index.css`, robust confirmation dialogs for specific high-risk operations like DIVE and SWAP). However, the system currently exhibits **significant visual and operational anti-patterns** that undermine its professional operational look and feel:

1. **Ungoverned color usage** across map-drawn layers and side panels.
2. **Missing primary flight instrumentation (PFD)** for focused aircraft.
3. **Unsurfaced backend legality constraints** (`flight_state.py` 409 rejections collapsed to silent/transient toasts).
4. **Lack of a centralized persistent audit log**.
5. **Reliance on transient toasts** rather than an ICAO-tier annunciator alert bar.
6. **High-contrast, saturated basemaps** that obscure tactical overlays.
7. **Inconsistent coordinate formatting, time labeling, and unit display**.

### Phase 1 Audit Summary Matrix

| Pillar | Status | Core File References | Key Finding & Gap |
|---|---|---|---|
| **1. Instrumentation** | ❌ Missing | [UnitDetailsPanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/UnitDetailsPanel.jsx#L84-L146), [CameraFeed.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/CameraFeed.jsx#L288-L327) | Telemetry rendered as plain text cards. No PFD attitude indicator (pitch ladder, roll arc, airspeed tape, altitude tape). |
| **2. Color/Typography Discipline** | ⚠️ Partial / Fragmented | [routeDrawStyle.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/engine/routeDrawStyle.js#L1-L25), [MissionHistoryPanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/MissionHistoryPanel.jsx#L11-L15), [AircraftLayer.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/AircraftLayer.jsx#L83), [index.css](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/index.css#L33-L47) | 17+ ungoverned hardcoded hex literals in JS layers & CSS. Saturated 75% HSL rainbows in history. Proportional fonts mixed into numerical data. |
| **3. Checklist-Gated Actions** | ⚠️ Partial | [flight_state.py](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/backend/kinematik/flight_state.py#L69-L84), [TakeoffBehaviorModal.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/TakeoffBehaviorModal.jsx#L1-L50), [ClimbAltitudeModal.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/ClimbAltitudeModal.jsx#L1-L50) | Backend `flight_state.py` gates commands with HTTP 409 responses, but frontend lacks pre-flight checklist verification and collapses 409 responses to generic toasts. |
| **4. Audit Trail View** | ⚠️ Fragmented | [GcsDetailsPanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/GcsDetailsPanel.jsx#L200-L280), [BlackboxReport.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/BlackboxReport.jsx#L1-L60) | Activity logging is isolated to local panel components. No persistent top-level Audit Trail component tracking operator, target, command, timestamp, and status with CSV/JSON export. |
| **5. Alarm Severity Hierarchy** | ❌ Missing | [useNotice.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/hooks/useNotice.js#L1-L20), [SidePanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/SidePanel.jsx#L100-L150) | Alerts rely on transient toasts (`noticeTimeoutMs`). Lacks dedicated always-visible ICAO annunciator strip (Warning / Caution / Advisory tiers). |
| **6. Tactical Basemap Style** | ⚠️ Configurable | [cesiumProviders.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/engine/cesiumProviders.js#L35-L45), [useCesiumViewer.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/hooks/useCesiumViewer.js#L1-L50) | Defaults to bright photographic satellite tiles (Esri World Imagery) without tactical desaturation / low-contrast filtering for vector readability. |
| **7. Units & Format Discipline** | ⚠️ Inconsistent | [units.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/engine/units.js#L1-L11), [PointCoordinateList.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/PointCoordinateList.jsx#L1-L50), [CameraFeed.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/CameraFeed.jsx#L313-L315) | Mixed coordinate precision (4 to 6 decimal places), missing explicit UTC/Zulu (`Z`) tags on clocks, and speed unit mismatches (km/h vs m/s vs knots). |

---

## 2. Detailed Deep-Dive by Phase 1 Pillar

### Pillar 1: Primary Flight Display (PFD) & Telemetry Instrumentation

- **Current Implementation:**
  - [UnitDetailsPanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/UnitDetailsPanel.jsx#L84-L146) renders telemetry as standard HTML numeric rows (`ALT`, `SPD`, `LAT/LON`).
  - [CameraFeed.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/CameraFeed.jsx#L288-L327) provides a reticle graphic (`HudOverlay`), but it is an aesthetic camera overlay rather than an active PFD instrument.
- **Identified Deficiencies:**
  - Completely lacks an artificial horizon instrument (pitch ladder, roll angle sky pointer, bank indicator).
  - Lacks vertical tape scales for airspeed and altitude.
  - Lacks dynamic heading tape ticker.
- **Optimization Strategy:**
  - Implement a lightweight, SVG/Canvas-based `PFDWidget.jsx` integrated directly into [UnitDetailsPanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/UnitDetailsPanel.jsx) when a single aircraft is focused.
  - Features required:
    - Horizon pitch ladder (-30° to +30° pitch lines).
    - Roll arc (-60° to +60° bank angle with sky pointer).
    - Vertical airspeed ladder tape (left side) and altitude ladder tape (right side).
    - Compass heading ticker (top or bottom).

---

### Pillar 2: Color Governance & Monospace Typography Discipline

- **Current Implementation:**
  - Token definitions exist in [index.css](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/index.css#L4-L50) (`--c-bg`, `--c-panel`, `--c-accent`, `--c-danger`, `--c-warning`, `--c-success`, `--font-mono`).
- **Identified Deficiencies & Hardcoded Literals:**
  1. [routeDrawStyle.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/engine/routeDrawStyle.js#L1-L25): `COMMAND_TYPE_STYLE` maps flight routes to saturated hex colors (`#00E5FF`, `#FFD600`, `#00E676`, `#D500F9`, `#FF3D00`) bypassing theme tokens.
  2. [SidePanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/SidePanel.jsx#L1188-L1204): Hardcodes duplicate hex literals for route swatches.
  3. [MissionHistoryPanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/MissionHistoryPanel.jsx#L11-L15): Uses `Cesium.Color.fromHsl(hash % 360 / 360, 0.75, 0.56, 1)` resulting in high-saturation (75%) rainbow tracks.
  4. [AircraftLayer.jsx:83](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/AircraftLayer.jsx#L83) vs [iconCache.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/engine/iconCache.js#L17): Selection gold mismatch (`#ffd700` vs `#ffd166`).
  5. [DrawingEditHandlesLayer.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/DrawingEditHandlesLayer.jsx#L12-L19): Vertex handles hardcode `#00c2ff`, `#ff8a00`, `#ff9d00`, `#b56cff`.
  6. [ZoneDetailsPanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/ZoneDetailsPanel.jsx#L237-L240): Native `<input type="color">` swatch allows arbitrary RGB fills on restricted/hazard zones.
  7. [AirspaceLayer.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/AirspaceLayer.jsx#L18-L23): Custom un-tokenized palette (`#ff453a`, `#ff9f0a`, `#64d2ff`).
  8. **Typography**: Numerical data readouts in panels and coordinate lists frequently use standard proportional UI font (`--font-ui`) instead of `--font-mono`.
- **Optimization Strategy:**
  - Consolidate all map/drawing styles into desaturated HSL theme variables (35-40% saturation max).
  - Replace all native color pickers with governed preset swatches tied to operational semantics (e.g., NFZ = `--c-danger`, Hazard = `--c-warning`, Advisory = `--c-accent`).
  - Enforce `font-family: var(--font-mono)` on all numeric readouts, coordinates, and telemetry fields via utility CSS classes (`.font-mono-data`).

---

### Pillar 3: Checklist-Gated Actions & Pre-Flight Legality Gate

- **Current Implementation:**
  - Backend [flight_state.py](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/backend/kinematik/flight_state.py#L69-L84) defines legal state transitions (`GROUNDED` ➔ `TAXIING` ➔ `TAXIED` ➔ `TAKING_OFF` ➔ `AIRBORNE`).
  - Backend enforces strict rules (e.g., `TAKEOFF` command rejected if aircraft is not in `TAXIED` state; `FOLLOW_ROUTE` rejected if `GROUNDED`).
  - Some frontend modals ([ImmediateDiveConfirmModal.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/ImmediateDiveConfirmModal.jsx), [SwarmSwapModal.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/SwarmSwapModal.jsx)) feature confirmation checkboxes.
- **Identified Deficiencies:**
  - Modals like [TakeoffBehaviorModal.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/TakeoffBehaviorModal.jsx), [ClimbAltitudeModal.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/ClimbAltitudeModal.jsx), [LandingBehaviorModal.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/LandingBehaviorModal.jsx), and [JoinSwarmModal.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/JoinSwarmModal.jsx) execute on a single click without displaying a pre-flight checklist.
  - When the backend returns an HTTP 409 (`IllegalFlightStateTransition`), the frontend collapses the structured payload (`message`, `aircraft_id`, `command_type`, `current_state`) to a simple toast string.
- **Optimization Strategy:**
  - Add a **Pre-Flight / Transition Checklist Component** inside command modals:
    - Display current flight state (e.g., `GROUNDED`).
    - Explicitly check prerequisites (e.g., `[✓] Taxi Route Completed`, `[✓] Altitude Verified`, `[✓] Geofence Clear`).
  - Enhance HTTP 409 error handling to pop up a structured **Command Rejection Modal** showing current state vs required state.

---

### Pillar 4: Persistent Audit Trail View

- **Current Implementation:**
  - [GcsDetailsPanel.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/GcsDetailsPanel.jsx#L200-L280) contains a local activity log table for GCS operations.
  - [BlackboxReport.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/BlackboxReport.jsx) provides flight data recording export for historical telemetry sessions.
- **Identified Deficiencies:**
  - No global, top-level, persistent Audit Trail view in the main navigation or sidebar.
  - Command dispatches (Takeoff, Climb, Route, Land, Swarm Swap, Dive) are not logged into a unified, exportable audit trail with metadata (Timestamp, Operator, Target Unit, Command Type, Parameters, Execution Status, Latency).
- **Optimization Strategy:**
  - Create a top-level `AuditTrailPanel.jsx` accessible from the shell toolbar/sidebar.
  - Maintain a centralized audit event log in the operational state store (`operationalState.js`).
  - Add search, severity filtering, aircraft filtering, and one-click **Export to CSV / JSON** buttons.

---

### Pillar 5: Annunciator & Alarm Severity Hierarchy

- **Current Implementation:**
  - System messages use [useNotice.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/hooks/useNotice.js#L1-L20) for floating toast notifications.
- **Identified Deficiencies:**
  - Toasts auto-dismiss via timer (`noticeTimeoutMs`), causing operators to miss critical alarms.
  - No dedicated, permanent alert strip adhering to ICAO/aviation standards:
    - **WARNING (Red)**: Imminent collision, geofence breach, lost link, critical battery (< 15%).
    - **CAUTION (Amber)**: Low battery (< 25%), signal degraded, cross-track drift.
    - **ADVISORY (Cyan/Blue)**: Mode change, mission stage complete, waypoint reached.
- **Optimization Strategy:**
  - Create `AnnunciatorStrip.jsx` pinned to the top header or map overlay.
  - Active Warnings remain latched until explicitly acknowledged by the operator (`[ACKNOWLEDGE]` button).
  - Includes expandable drawer for reviewing historical alerts.

---

### Pillar 6: Muted Tactical Basemap Style

- **Current Implementation:**
  - [cesiumProviders.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/engine/cesiumProviders.js#L35-L45) configures Esri World Imagery (bright satellite raster imagery) and local XYZ tiles.
- **Identified Deficiencies:**
  - Saturation and brightness of imagery are unadjusted by default, resulting in high-contrast terrain photos that visual clutter lines, icons, and zones.
- **Optimization Strategy:**
  - Apply tactical color processing shaders/properties to `Cesium.ImageryLayer` in [useCesiumViewer.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/hooks/useCesiumViewer.js):
    - `saturation`: reduced to `0.2 - 0.3` (muted desaturated look).
    - `brightness`: set to `0.65 - 0.75`.
    - `contrast`: set to `1.15`.
  - Provide a toggle in Map Controls for "Tactical Dark" vs "High Contrast" vs "Raw Imagery".

---

### Pillar 7: Standardized Units, Coordinate Formatting & Zulu Time

- **Current Implementation:**
  - [units.js](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/engine/units.js) contains basic feet/meter conversions.
  - [PointCoordinateList.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/PointCoordinateList.jsx) displays 6 decimal place coordinates with MSL/WGS84 height.
  - [CameraFeed.jsx](file:///c:/Users/PC_9667/Desktop/suru_cc/Code/frontend/src/components/CameraFeed.jsx#L313-L315) formats local time strings.
- **Identified Deficiencies:**
  - Clocks in HUD and telemetry panels output local device time without explicit `UTC` or `Z` (Zulu) designation.
  - Latitude/Longitude formatting varies across components (4 decimals in camera feed, 6 in point list, raw floating point in logs).
  - Altitude and speed unit labels are inconsistent (FT vs M, KM/H vs M/S vs KTS).
- **Optimization Strategy:**
  - Implement a centralized formatting utility `formatters.js`:
    - `formatZuluTime(date)`: Outputs `HH:MM:SS Z` or ISO 8601 UTC.
    - `formatCoordinates(lat, lon, mode)`: Standardized 6-decimal Decimal Degrees (`39.920770° N, 32.854110° E`) or MGRS format.
    - `formatAltitude(meters, datum)`: Formats altitude with explicit datum badge (`1,200 ft MSL` or `365 m AGL`).
    - `formatSpeed(ms, unit)`: Formats speed with explicit unit (`45 kts` / `83 km/h`).

---

## 3. Recommended Implementation Sequencing

To resolve these system issues systematically without breaking existing physics or backend integrations, the following execution order is recommended:

```mermaid
graph TD
    A["Pass 1: Color Governance & Typography"] --> B["Pass 2: PFD Widget & Telemetry Instrumentation"]
    B --> C["Pass 3: Annunciator Strip & Alarm Severity Hierarchy"]
    C --> D["Pass 4: Pre-Flight Checklist & 409 Legality Gate UI"]
    D --> E["Pass 5: Persistent Audit Trail View"]
    E --> F["Pass 6: Tactical Basemap Filtering & Format Standardization"]
```

1. **Pass 1: Color Governance & Typography (Highest Visual Impact)**
   - Replace ungoverned hex literals in `routeDrawStyle.js`, `AircraftLayer.jsx`, `DrawingEditHandlesLayer.jsx`, and `AirspaceLayer.jsx` with desaturated CSS tokens.
   - Enforce monospace typography on all numerical telemetry fields.
2. **Pass 2: Primary Flight Display (PFD) Component**
   - Create `PFDWidget.jsx` and embed it in `UnitDetailsPanel.jsx` for selected unit telemetry focus.
3. **Pass 3: ICAO Annunciator Strip**
   - Implement `AnnunciatorStrip.jsx` for Warning/Caution/Advisory alerts with manual acknowledgment.
4. **Pass 4: Pre-Flight Checklist & 409 Response Handler**
   - Integrate prerequisite checklists into command modals and display structured dialogs for 409 responses.
5. **Pass 5: Top-Level Audit Trail**
   - Implement `AuditTrailPanel.jsx` with persistent command logging and CSV/JSON export.
6. **Pass 6: Tactical Basemap & Formatter Standardization**
   - Enable imagery desaturation/brightness tuning in `useCesiumViewer.js` and enforce `formatZuluTime` / `formatCoordinates` across all panels.
