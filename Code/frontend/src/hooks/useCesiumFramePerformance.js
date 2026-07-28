import { useEffect } from "react";
import { runtimePerformanceMonitor } from "../services/runtimePerformance.js";

// Cesium's postRender event measures actual scene-frame cadence. It does not
// force renders or read pixels, so recording stays outside the render hot path.
export function useCesiumFramePerformance(viewer) {
  useEffect(() => {
    if (!viewer) return undefined;
    const onPostRender = () => runtimePerformanceMonitor.recordCesiumFrame(performance.now());
    viewer.scene.postRender.addEventListener(onPostRender);
    return () => viewer.scene.postRender.removeEventListener(onPostRender);
  }, [viewer]);
}