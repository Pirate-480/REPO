import { createContext, useContext, useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { applyMapStyle } from "../services/applyMapStyle.js";
import { ACTIVE_MAP_STYLE } from "../config/mapStyle.config.js";

const CesiumViewerContext = createContext(null);
export function useCesiumViewer() {
  return useContext(CesiumViewerContext);
}

// Initializes the primary 2.5D map workspace (PRD SYS-005/SYS-009, UI-001).
// Uses a flat EllipsoidTerrainProvider (no Cesium Ion account/token required)
// with a fixed -45° tilted camera. Base imagery comes from the
// developer-configurable style registry (config/mapStyle.config.js /
// config/mapStyles.js) via applyMapStyle — there is no hardcoded imagery
// provider here, and no style-conditional logic lives in this component.
export default function MapView({ children }) {
  const containerRef = useRef(null);
  const [viewer, setViewer] = useState(null);

  useEffect(() => {
    if (!containerRef.current) return undefined;

    const v = new Cesium.Viewer(containerRef.current, {
      baseLayer: false,
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      fullscreenButton: false,
      geocoder: false,
      homeButton: false,
      infoBox: false,
      sceneModePicker: false,
      selectionIndicator: false,
      navigationHelpButton: false,
      navigationInstructionsInitiallyVisible: false,
    });

    applyMapStyle(v, ACTIVE_MAP_STYLE);

    v.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

    const cameraController = v.scene.screenSpaceCameraController;
    cameraController.enableRotate = false;
    cameraController.enableTranslate = false;
    cameraController.enableTilt = false;
    cameraController.enableLook = false;
    cameraController.zoomEventTypes = Cesium.CameraEventType.WHEEL;
    cameraController.inertiaSpin = 0;
    cameraController.inertiaTranslate = 0;
    cameraController.inertiaZoom = 0;
    v.scene.globe.depthTestAgainstTerrain = false;
    v.scene.skyAtmosphere.show = false;
    v.scene.skyBox.show = false;
    v.scene.sun.show = false;
    v.scene.moon.show = false;
    v.scene.fog.enabled = false;
    // Do not hide Cesium's credit container: the configured imagery
    // providers require visible attribution.

    v.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(32.87, 39.9, 45000),
      orientation: { heading: 0, pitch: Cesium.Math.toRadians(-45), roll: 0 },
    });

    // The canvas can be constructed before the flex/absolute layout above it
    // has settled, leaving the WebGL drawing buffer at 0x0 until something
    // triggers a resize. A ResizeObserver on the container keeps it correct
    // through that first layout pass and any later container resizes (e.g.
    // the map/camera panel swap).
    const resizeObserver = new ResizeObserver(() => {
      v.resize();
      v.scene.requestRender();
    });
    resizeObserver.observe(containerRef.current);
    v.resize();
    const onWindowResize = () => {
      v.resize();
      v.scene.requestRender();
    };
    window.addEventListener("resize", onWindowResize);
    if (import.meta.env.DEV) window.__viewer = v;

    setViewer(v);
    return () => {
      window.removeEventListener("resize", onWindowResize);
      resizeObserver.disconnect();
      v.destroy();
      setViewer(null);
    };
  }, []);

  return (
    <div ref={containerRef} className="map-root">
      {viewer && <CesiumViewerContext.Provider value={viewer}>{children}</CesiumViewerContext.Provider>}
    </div>
  );
}
