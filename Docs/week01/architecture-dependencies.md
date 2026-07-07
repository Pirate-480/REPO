# Architecture Dependencies — Week 1

Issue #26 (Swarm Visualization) names a blocking dependency: **"Architecture Infrastructure — Four Layers."** This document maps that to the PRD's actual architecture section (§11.1) and clarifies what's genuinely required in Week 1 versus deferred.

## The Four Layers (PRD §11.1)

| Layer | Technology | Responsibility | Needed in Week 1? |
|---|---|---|---|
| 1. Foundation (UI) | React + Vite + CesiumJS | SPA shell; 2.5D/3D map rendering; GPU-assisted entity rendering | **Yes — required now.** This is the literal blocker for #26 and the root dependency for #20 as a whole. |
| 2. Communication | WebSocket + array-serialized protocol | Telemetry ingestion from simulator, command transmission | **No.** The simulator integration is a Week 3 deliverable (PRD §13, item 3.1–3.2). Week 1's "5-UAV swarm" is static/mock data — there is no live telemetry source yet. |
| 3. State Management | React-external store (`window.uavStore` / `useRef`) keyed by UAV ID | Holds high-frequency telemetry outside React's render cycle | **Not strictly required.** PRD risk mitigation R-02 mandates this pattern only "from Week 3." |
| 4. Rendering | Direct CesiumJS entity updates (`entity.position.setValue()`) at 30 Hz + throttled 5 Hz panel refresh | Decouples map rendering from React re-renders | **Not strictly required** at Week 1 — there's no 30 Hz data stream yet for 5 static UAVs. |

## What This Means for Week 1

- **Must build now:** the Layer 1 scaffold — a working React + Vite + CesiumJS project that renders the 2.5D map and can place/update UAV entities from static data.
- **Recommendation, not a requirement:** even though Layers 3–4 aren't mandated until Week 3, consider shaping the Week 1 mock-data rendering path through a store-like abstraction (e.g., a single object keyed by UAV ID that the map layer reads from) rather than plain component state or props-drilling. This costs little extra now and avoids a rendering-architecture rewrite when Week 3 swaps in live WebSocket data. This is a suggestion for the team to weigh, not something to silently bake in as a hard requirement — flag it in planning/kickoff.
- **No issue currently owns "set up the scaffold."** It's implied by #20 being the umbrella issue, but nothing itemizes "initialize React+Vite+CesiumJS project" as a task. Recommend treating it as the literal first task under #20, since #21 and #26 both depend on it existing before they can be meaningfully demoed.

## Other Week-1-Relevant Architecture Inputs

- **R-03** (PRD Risk Register): CesiumJS's bundle size could cause unacceptable initial page load time. Mitigation: Vite code-splitting and dynamic imports. The PRD explicitly targets **Week 1** for validating this — it should be checked once the scaffold is in place, not left for later.
- **OQ-09** (Open Question): browser/OS version targets are unconfirmed (Chromium assumed). Needed to decide what to test against and whether any CesiumJS/WebGL compatibility shims are required. Targeted for Week 1 resolution.
- **OQ-06** (Open Question): maximum number of simultaneous swarms the system needs to support — needed to size the color palette (see R-04 in [`risk-and-performance-plan.md`](risk-and-performance-plan.md)). Targeted for Week 1 resolution.
- **OQ-03** (Open Question): persistence mechanism for saved planning objects (routes, targets, markers, areas) — localStorage, IndexedDB, or a server-side REST API. This isn't a rendering-architecture concern, but it blocks the "save" acceptance criteria in #23 and #24, and the PRD targets it for resolution by **end of Week 1**. Recommend deciding this early (day 1–2), since it affects how the Target and Draw tools' Save actions are wired.

## Dependency Chain Summary

```
Scaffold (React+Vite+CesiumJS, part of #20)
   │
   ├─→ #26 Swarm Visualization (needs the render loop to place UAV entities)
   │        │
   │        └─→ #21 Select Tool (needs UAV entities to exist before select/circle-select/direct-to-location can be demoed)
   │
   ├─→ #22 Ruler Tool         (independent — needs only the base map)
   ├─→ #23 Target Tool        (independent — needs only the base map; blocked on OQ-03 for save)
   ├─→ #24 Drawing Tool       (independent — needs only the base map; blocked on OQ-03 for save)
   └─→ #25 Expander scaffold  (independent — no dependencies)
```

See [`implementation-plan.md`](implementation-plan.md) for how this translates into build order given the compressed Week 1 timeline.
