// engine/cesiumViewerOptions.js
// Single source of truth for the Columbus-only scene/projection contract.
// Both application-owned Cesium.Viewer instances — the operational map
// (hooks/useCesiumViewer.js) and the mission-replay map
// (components/MissionHistoryPanel.jsx) — must construct with these exact
// values so the two viewers can never silently diverge into different scene
// modes or projections. There is no other supported scene mode in this
// application; this file is the only place SceneMode.COLUMBUS_VIEW should be
// referenced for a real (non-test) Viewer construction.

import * as Cesium from "cesium";

export const COLUMBUS_SCENE_MODE = Cesium.SceneMode.COLUMBUS_VIEW;

// A fresh instance per call — Cesium.Viewer takes ownership of the
// projection object it's given, so two independently-constructed viewers
// (main + replay) must never share one.
export function columbusMapProjection() {
  return new Cesium.GeographicProjection(Cesium.Ellipsoid.WGS84);
}

// Applies the shared middle-drag Columbus translation contract to a viewer's
// screenSpaceCameraController. Native Cesium translation (not application
// rotation math) is what actually moves the camera during a middle-button
// drag in Columbus View — see hooks/usePointerActions.js, which only
// classifies the gesture (single/double-click vs. drag) on the same raw
// MIDDLE_DOWN/MOUSE_MOVE/MIDDLE_UP events and never touches camera state
// itself anymore.
export function applyColumbusTranslateController(viewer) {
  const ctrl = viewer.scene.screenSpaceCameraController;
  ctrl.enableTranslate = true;
  ctrl.translateEventTypes = [Cesium.CameraEventType.MIDDLE_DRAG];
  ctrl.inertiaTranslate = 0;
}

// Sanitized, bounded development diagnostic — actual scene mode, projection
// class, and resolved imagery/terrain provenance. Never logs credentials,
// signed URLs, or full provider/scene objects (see the transition plan's
// Phase 14 security constraint).
export function logColumbusDiagnostics(viewer, mapSource) {
  if (!import.meta.env.DEV || !viewer) return;
  // eslint-disable-next-line no-console
  console.info("[cesium/columbus]", {
    sceneMode: viewer.scene.mode === COLUMBUS_SCENE_MODE ? "COLUMBUS_VIEW" : viewer.scene.mode,
    projection: viewer.scene.mapProjection?.constructor?.name ?? null,
    imageryTier: mapSource?.imagery ?? null,
    terrainTier: mapSource?.terrain?.tier ?? null,
  });
}
