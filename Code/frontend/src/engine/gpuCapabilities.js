// engine/gpuCapabilities.js
// Detects whether the browser is actually rendering on real GPU hardware
// (WebGL2 preferred, WebGL1 as a fallback) versus a software rasterizer
// (SwiftShader/llvmpipe/"Microsoft Basic Render Driver" — Chrome's own
// fallback when no usable GPU driver is available) — the closest this app
// can get to "use the GPU when possible, fall back to CPU-only otherwise"
// for a WebGL-based map: Cesium's rendering path is ALWAYS on the GPU when
// one is available (there is no separate "CPU rendering mode" to opt into),
// so the actionable half of that goal is knowing WHICH path is actually
// active and warning the operator when it's degraded to software rendering
// — which reads as generic map slowness with no obvious cause otherwise.
//
// Uses its own throwaway canvas/context rather than reaching into Cesium's
// private Context internals (an undocumented field that could rename across
// Cesium versions) — a browser uses one consistent WebGL backend for all
// contexts barring an explicit per-context override, so this reports the
// same GPU Cesium's own canvas ends up on.

const SOFTWARE_RENDERER_PATTERNS = [
  /swiftshader/i,
  /llvmpipe/i,
  /software/i,
  /microsoft basic render/i,
  /apple software renderer/i,
];

function isSoftwareRenderer(renderer) {
  if (!renderer) return false;
  return SOFTWARE_RENDERER_PATTERNS.some(pattern => pattern.test(renderer));
}

// Cached after the first call — the answer can't change within a single
// page session (the GPU/driver a browser tab is bound to is fixed at
// context creation), and creating a throwaway canvas+context isn't free.
let cached = null;

export function detectGpuCapabilities() {
  if (cached) return cached;
  if (typeof document === "undefined") {
    cached = { available: false, webglVersion: null, renderer: null, vendor: null, isSoftware: false, reason: "NO_DOCUMENT" };
    return cached;
  }

  const canvas = document.createElement("canvas");
  let gl = canvas.getContext("webgl2");
  let webglVersion = 2;
  if (!gl) {
    gl = canvas.getContext("webgl");
    webglVersion = 1;
  }
  if (!gl) {
    cached = { available: false, webglVersion: null, renderer: null, vendor: null, isSoftware: false, reason: "NO_WEBGL_CONTEXT" };
    return cached;
  }

  // UNMASKED_RENDERER/VENDOR require this extension — without it (some
  // privacy-hardened browser configs disable it) the generic RENDERER/
  // VENDOR strings just say "WebGL"/the browser engine, not the real GPU;
  // still report `available: true` (WebGL itself works) with renderer/vendor
  // left null rather than a misleading generic string.
  const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : null;
  const vendor = debugInfo ? gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) : null;

  const loseContext = gl.getExtension("WEBGL_lose_context");
  if (loseContext) loseContext.loseContext();

  cached = {
    available: true,
    webglVersion,
    renderer: renderer || null,
    vendor: vendor || null,
    isSoftware: isSoftwareRenderer(renderer),
    reason: null,
  };
  return cached;
}

// Test-only: clears the cache so a test can simulate a fresh page session
// against a different mocked canvas/context.
export function _resetGpuCapabilitiesCache() {
  cached = null;
}
