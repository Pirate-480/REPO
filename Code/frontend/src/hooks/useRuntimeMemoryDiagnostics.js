import { useEffect } from "react";
import { getImageryPrewarmStats } from "../engine/imageryPrefetch.js";
import { runtimePerformanceMonitor } from "../services/runtimePerformance.js";

export function useRuntimeMemoryDiagnostics(viewer, engine) {
  useEffect(() => {
    const sample = () => {
      const aircraft = engine.acRef.current ?? [];
      const trailPoints = aircraft.reduce((sum, ac) => sum + (ac?.trail?.length ?? 0), 0);
      const blackbox = engine.blackboxRef?.current;
      runtimePerformanceMonitor.recordResources({
        browserHeap: performance.memory ? { usedBytes: performance.memory.usedJSHeapSize, totalBytes: performance.memory.totalJSHeapSize, limitBytes: performance.memory.jsHeapSizeLimit } : null,
        cesium: viewer ? { entities: viewer.entities.values.length, primitives: viewer.scene.primitives.length, imageryLayers: viewer.imageryLayers.length, globeTileCacheEntries: viewer.scene.globe.tileCacheSize } : null,
        telemetry: { aircraft: aircraft.length, trailPoints, trailBytesEstimate: trailPoints * 128, blackboxRecords: blackbox?.records?.length ?? 0, blackboxAlerts: blackbox?.alerts?.length ?? 0, blackboxBytesEstimate: (blackbox?.records?.length ?? 0) * 160 + (blackbox?.alerts?.length ?? 0) * 240 },
        imageryPrewarm: getImageryPrewarmStats(),
      });
    };
    sample(); const timer = window.setInterval(sample, 1000);
    return () => window.clearInterval(timer);
  }, [viewer, engine]);
}