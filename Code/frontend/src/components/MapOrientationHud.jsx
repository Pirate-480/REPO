// components/MapOrientationHud.jsx
// Always-on-screen compass + zoom-level readout, anchored top-left (the one
// screen corner nothing else claims — top-right is Swarm Summary, bottom-
// right is the camera PIP, both bars are full-width; see index.css). Pure
// screen-space chrome, not a Cesium entity: driven by scene.postRender at a
// throttled cadence (INTERACTION_CONFIG.mapOrientationHudThrottleMs, same
// idea as the cursor-readout throttle in hooks/useMapInteractions.js) rather
// than every frame — neither a compass dial nor an integer zoom level needs
// 60fps updates to read as live.
//
// On heading: this app's camera is permanently north-up. Rotate/tilt/look
// are disabled in the screen-space controller (hooks/useCesiumViewer.js) and
// nothing here ever sets a non-zero heading — engine/cesiumCamera.js's own
// tiltAnchoredAtCenter explicitly preserves whatever heading already exists
// rather than changing it. The dial below still reads camera.heading for
// real and rotates correctly if it were ever non-zero; under today's
// interaction rules that rotation simply never fires, and "N" stays pinned
// under the fixed top pointer — which is itself the correct way to show
// "the map is currently north-up," not a placeholder for a missing feature.
import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { zoomLevelForBounds, zoomLevelScaleLabel, rectangleToDegrees } from "../engine/imageryPrefetch.js";
import { safeViewerCleanup } from "../engine/cesiumInteraction.js";
import { MAP_CONFIG, INTERACTION_CONFIG } from "../config/index.js";

export default function MapOrientationHud({ viewer }) {
  const dialRef = useRef(null);
  const zoomValueRef = useRef(null);
  const zoomLabelRef = useRef(null);

  useEffect(() => {
    if (!viewer) return;
    let lastUpdateAt = 0;
    const update = () => {
      const now = performance.now();
      if (now - lastUpdateAt < INTERACTION_CONFIG.mapOrientationHudThrottleMs) return;
      lastUpdateAt = now;

      // Compass dial rotates opposite the camera's heading so the "N" label
      // always sits at the screen angle true north is actually at — e.g. a
      // camera heading of 90° (looking east) puts north a quarter-turn
      // counter-clockwise from the fixed top pointer, not still under it.
      const headingDeg = Cesium.Math.toDegrees(viewer.camera.heading);
      if (dialRef.current) dialRef.current.style.transform = `rotate(${-headingDeg}deg)`;

      // computeViewRectangle can throw (not just return undefined) on a
      // transient camera/globe state — e.g. a frame or two right after the
      // viewer mounts, before the camera has settled onto the ellipsoid —
      // and this runs on every postRender frame from mount onward, so it
      // WILL eventually land on one of those frames. Letting that escape
      // took the entire map tree down with it (caught by the app's
      // ErrorBoundary, which unmounts everything) the first time this ran.
      let rectangle;
      try {
        rectangle = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
      } catch {
        rectangle = undefined;
      }
      const canvasWidth = viewer.scene.canvas?.clientWidth || MAP_CONFIG.cameraWidthFallbackPx;
      const canvasHeight = viewer.scene.canvas?.clientHeight || 0;
      const level = rectangle
        ? zoomLevelForBounds(rectangleToDegrees(rectangle), canvasWidth, 0, 20, canvasHeight)
        : 0;
      if (zoomValueRef.current) zoomValueRef.current.textContent = String(level);
      if (zoomLabelRef.current) zoomLabelRef.current.textContent = zoomLevelScaleLabel(level);
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    return () => safeViewerCleanup(viewer, () => viewer.scene.postRender.removeEventListener(update));
  }, [viewer]);

  if (!viewer) return null;

  return (
    <div className="map-orientation-hud">
      <div className="map-orientation-hud__compass" title="Map orientation (north-up)">
        <div className="map-orientation-hud__compass-pointer"/>
        <div className="map-orientation-hud__compass-dial" ref={dialRef}>
          <span className="map-orientation-hud__compass-label map-orientation-hud__compass-label--n">N</span>
          <span className="map-orientation-hud__compass-label map-orientation-hud__compass-label--e">E</span>
          <span className="map-orientation-hud__compass-label map-orientation-hud__compass-label--s">S</span>
          <span className="map-orientation-hud__compass-label map-orientation-hud__compass-label--w">W</span>
        </div>
        <div className="map-orientation-hud__compass-center"/>
      </div>
      <div className="map-orientation-hud__zoom" title="Approximate zoom level">
        <span className="map-orientation-hud__zoom-value" ref={zoomValueRef}>0</span>
        <span className="map-orientation-hud__zoom-label" ref={zoomLabelRef}>Continent</span>
      </div>
    </div>
  );
}
