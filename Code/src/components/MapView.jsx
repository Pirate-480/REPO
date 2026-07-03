import { createContext, useContext, useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";

const CesiumViewerContext = createContext(null);
export function useCesiumViewer() {
  return useContext(CesiumViewerContext);
}

// Initializes the primary 2.5D map workspace (PRD SYS-005/SYS-009, UI-001).
// Uses a flat EllipsoidTerrainProvider (no Cesium Ion account/token required)
// with a fixed -45° tilted camera and Google Satellite tiles — the same
// no-token-dependency approach validated in the maps-sim prototype audit.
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

    // OpenStreetMap tiles — unlike the unofficial Google tile endpoints, these
    // reliably send the CORS headers Cesium needs to decode tiles into WebGL
    // textures (no API key required either).
    v.imageryLayers.addImageryProvider(
      new Cesium.UrlTemplateImageryProvider({
        url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        maximumLevel: 19,
        credit: "© OpenStreetMap contributors",
      })
    );

    v.scene.screenSpaceCameraController.enableTilt = false;
    v.scene.screenSpaceCameraController.enableLook = false;
    v.scene.globe.depthTestAgainstTerrain = false;
    v.scene.skyAtmosphere.show = false;
    v.scene.skyBox.show = false;
    v.scene.sun.show = false;
    v.scene.moon.show = false;
    v.scene.fog.enabled = false;
    v.cesiumWidget.creditContainer.style.display = "none";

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
