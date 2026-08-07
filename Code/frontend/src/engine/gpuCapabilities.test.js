import { afterEach, describe, expect, it, vi } from "vitest";
import { detectGpuCapabilities, _resetGpuCapabilitiesCache } from "./gpuCapabilities.js";

function mockCanvas({ webgl2 = true, webgl1 = true, renderer = "ANGLE (NVIDIA, NVIDIA GeForce GT 730 Direct3D11 vs_5_0 ps_5_0)", vendor = "Google Inc. (NVIDIA)", hasDebugExtension = true } = {}) {
  const gl = {
    getExtension: vi.fn((name) => {
      if (name === "WEBGL_debug_renderer_info") {
        return hasDebugExtension ? { UNMASKED_RENDERER_WEBGL: "RENDERER", UNMASKED_VENDOR_WEBGL: "VENDOR" } : null;
      }
      if (name === "WEBGL_lose_context") return { loseContext: vi.fn() };
      return null;
    }),
    getParameter: vi.fn((token) => (token === "RENDERER" ? renderer : token === "VENDOR" ? vendor : null)),
  };
  return {
    getContext: vi.fn((type) => {
      if (type === "webgl2") return webgl2 ? gl : null;
      if (type === "webgl") return webgl1 ? gl : null;
      return null;
    }),
    gl,
  };
}

describe("detectGpuCapabilities", () => {
  afterEach(() => {
    _resetGpuCapabilitiesCache();
    vi.restoreAllMocks();
  });

  it("reports a real GPU renderer via WebGL2 when available", () => {
    const canvas = mockCanvas();
    vi.spyOn(document, "createElement").mockReturnValue(canvas);

    const result = detectGpuCapabilities();

    expect(result).toEqual({
      available: true, webglVersion: 2,
      renderer: "ANGLE (NVIDIA, NVIDIA GeForce GT 730 Direct3D11 vs_5_0 ps_5_0)",
      vendor: "Google Inc. (NVIDIA)", isSoftware: false, reason: null,
    });
  });

  it("falls back to WebGL1 when WebGL2 is unavailable", () => {
    const canvas = mockCanvas({ webgl2: false });
    vi.spyOn(document, "createElement").mockReturnValue(canvas);

    const result = detectGpuCapabilities();

    expect(result.available).toBe(true);
    expect(result.webglVersion).toBe(1);
  });

  it("flags a software renderer (SwiftShader) instead of reporting it as a real GPU", () => {
    const canvas = mockCanvas({ renderer: "Google SwiftShader" });
    vi.spyOn(document, "createElement").mockReturnValue(canvas);

    const result = detectGpuCapabilities();

    expect(result.available).toBe(true);
    expect(result.isSoftware).toBe(true);
  });

  it("flags llvmpipe and Microsoft Basic Render Driver as software too", () => {
    for (const renderer of ["llvmpipe (LLVM 15.0.0, 256 bits)", "Microsoft Basic Render Driver"]) {
      _resetGpuCapabilitiesCache();
      const canvas = mockCanvas({ renderer });
      vi.spyOn(document, "createElement").mockReturnValue(canvas);
      expect(detectGpuCapabilities().isSoftware).toBe(true);
    }
  });

  it("reports available with null renderer/vendor when the debug extension is unavailable", () => {
    const canvas = mockCanvas({ hasDebugExtension: false });
    vi.spyOn(document, "createElement").mockReturnValue(canvas);

    const result = detectGpuCapabilities();

    expect(result.available).toBe(true);
    expect(result.renderer).toBeNull();
    expect(result.vendor).toBeNull();
    expect(result.isSoftware).toBe(false);
  });

  it("reports unavailable when no WebGL context can be created at all", () => {
    const canvas = mockCanvas({ webgl2: false, webgl1: false });
    vi.spyOn(document, "createElement").mockReturnValue(canvas);

    const result = detectGpuCapabilities();

    expect(result).toEqual({ available: false, webglVersion: null, renderer: null, vendor: null, isSoftware: false, reason: "NO_WEBGL_CONTEXT" });
  });

  it("caches the result — a second call does not recreate a canvas", () => {
    const canvas = mockCanvas();
    const createElement = vi.spyOn(document, "createElement").mockReturnValue(canvas);

    detectGpuCapabilities();
    detectGpuCapabilities();

    expect(createElement).toHaveBeenCalledTimes(1);
  });
});
