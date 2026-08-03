const MAX_SAMPLES = 600;

function summarize(samples) {
  if (!samples.length) return { samples: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
  const total = samples.reduce((sum, value) => sum + value, 0);
  return {
    samples: samples.length,
    avg: Number((total / samples.length).toFixed(2)),
    p50: Number(percentile(0.5).toFixed(2)),
    p95: Number(percentile(0.95).toFixed(2)),
    p99: Number(percentile(0.99).toFixed(2)),
    max: Number(sorted.at(-1).toFixed(2)),
  };
}

function addSample(samples, value) {
  if (!Number.isFinite(value) || value < 0) return;
  samples.push(value);
  if (samples.length > MAX_SAMPLES) samples.shift();
}

export function createRuntimePerformanceMonitor() {
  const reactCommitMs = [];
  const cesiumFrameMs = [];
  let lastCesiumFrameAt = null;
  let reactCommitCount = 0;
  let resourceSnapshot = null;

  return {
    recordReactCommit(actualDuration) {
      reactCommitCount += 1;
      addSample(reactCommitMs, actualDuration);
    },
    recordCesiumFrame(now) {
      if (lastCesiumFrameAt !== null) addSample(cesiumFrameMs, now - lastCesiumFrameAt);
      lastCesiumFrameAt = now;
    },
    recordResources(resources) {
      resourceSnapshot = { capturedAt: new Date().toISOString(), ...resources };
    },
    reset() {
      reactCommitMs.length = 0;
      cesiumFrameMs.length = 0;
      lastCesiumFrameAt = null;
      reactCommitCount = 0;
      resourceSnapshot = null;
    },
    snapshot() {
      const frames = summarize(cesiumFrameMs);
      const avgFrameMs = frames.avg;
      return {
        capturedAt: new Date().toISOString(),
        react: { commits: reactCommitCount, commitMs: summarize(reactCommitMs) },
        cesium: {
          frameMs: frames,
          estimatedFps: avgFrameMs ? Number((1000 / avgFrameMs).toFixed(1)) : null,
          framesOver16_7ms: cesiumFrameMs.filter(value => value > 16.7).length,
          framesOver33_3ms: cesiumFrameMs.filter(value => value > 33.3).length,
        },
      };
    },
  };
}

export const runtimePerformanceMonitor = createRuntimePerformanceMonitor();

if (typeof window !== "undefined") {
  window.__gcsPerformance = Object.freeze({
    snapshot: () => runtimePerformanceMonitor.snapshot(),
    reset: () => runtimePerformanceMonitor.reset(),
  });
}