import { useEffect, useRef } from "react";
import * as Cesium from "cesium";

const TILT_RATE_DEG_PER_SEC = 60;
const MIN_PITCH = Cesium.Math.toRadians(-90);
const MAX_PITCH = Cesium.Math.toRadians(-5);

export function useCameraTiltControl(viewer) {
  const pressedRef = useRef({ up: false, down: false });
  const lastTimestampRef = useRef(null);

  useEffect(() => {
    if (!viewer) return;

    const handleKeyDown = (event) => {
      if (event.key === "ArrowUp") {
        event.preventDefault();
        pressedRef.current.up = true;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        pressedRef.current.down = true;
      }
    };

    const handleKeyUp = (event) => {
      if (event.key === "ArrowUp") {
        pressedRef.current.up = false;
      }
      if (event.key === "ArrowDown") {
        pressedRef.current.down = false;
      }
    };

    const handlePreRender = () => {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const previous = lastTimestampRef.current;
      lastTimestampRef.current = now;
      if (previous == null) return;

      const deltaSeconds = Math.max(0, (now - previous) / 1000);
      const direction = (pressedRef.current.up ? 1 : 0) - (pressedRef.current.down ? 1 : 0);
      if (direction === 0) return;

      const camera = viewer.camera;
      const nextPitch = Cesium.Math.clamp(
        camera.pitch + direction * Cesium.Math.toRadians(TILT_RATE_DEG_PER_SEC) * deltaSeconds,
        MIN_PITCH,
        MAX_PITCH
      );

      if (Math.abs(nextPitch - camera.pitch) < Cesium.Math.EPSILON11) return;
      camera.setView({
        destination: camera.position,
        orientation: {
          heading: camera.heading,
          pitch: nextPitch,
          roll: 0,
        },
      });
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    viewer.scene.preRender.addEventListener(handlePreRender);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      // React 19 unmount'ta ebeveynin (useCesiumViewer) destroy cleanup'ı bu
      // cleanup'tan ÖNCE koşabiliyor — destroy edilmiş viewer'da .scene getter'ı
      // "Cannot read properties of undefined (reading 'scene')" fırlatır ve
      // ErrorBoundary'nin kurtarma denemesini de zincirleme çökertirdi.
      if (viewer.isDestroyed()) return;
      viewer.scene.preRender.removeEventListener(handlePreRender);
    };
  }, [viewer]);
}
