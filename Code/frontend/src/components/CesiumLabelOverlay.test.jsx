import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const { worldToWindowCoordinates } = vi.hoisted(() => ({ worldToWindowCoordinates: vi.fn() }));
vi.mock("cesium", () => ({
  SceneTransforms: { worldToWindowCoordinates: (...args) => worldToWindowCoordinates(...args) },
}));
vi.mock("../engine/cesiumInteraction.js", () => ({
  latLngToCartesian: (anchor) => anchor,
  groundRenderHeightMeters: () => 0,
  safeViewerCleanup: (viewer, fn) => fn(),
}));

import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

afterEach(cleanup);

function makeViewer() {
  let postRenderCallback = null;
  return {
    scene: {
      postRender: {
        addEventListener: (fn) => { postRenderCallback = fn; },
        removeEventListener: () => {},
      },
    },
    triggerPostRender: () => postRenderCallback?.(),
  };
}

describe("CesiumLabelOverlay collision declutter", () => {
  it("shows both labels when their projected positions are far apart", () => {
    worldToWindowCoordinates.mockImplementation((scene, pos) => ({ x: pos[1], y: pos[0] }));
    const viewer = makeViewer();
    const items = [
      { id: "a", anchor: [0, 0], label: "GCS: ALPHA", className: "cesium-target-label" },
      { id: "b", anchor: [500, 500], label: "GCS: BRAVO", className: "cesium-target-label" },
    ];
    const { container } = render(<CesiumLabelOverlay viewer={viewer} items={items}/>);
    viewer.triggerPostRender();

    const els = container.querySelectorAll(".cesium-label");
    expect(els[0].style.display).toBe("block");
    expect(els[1].style.display).toBe("block");
  });

  it("hides the later label when its estimated box overlaps an earlier one", () => {
    worldToWindowCoordinates.mockImplementation((scene, pos) => ({ x: pos[1], y: pos[0] }));
    const viewer = makeViewer();
    const items = [
      { id: "a", anchor: [100, 100], label: "GCS: ALPHA", className: "cesium-target-label" },
      { id: "b", anchor: [101, 101], label: "GCS: BRAVO", className: "cesium-target-label" }, // 1px away — must collide
    ];
    const { container } = render(<CesiumLabelOverlay viewer={viewer} items={items}/>);
    viewer.triggerPostRender();

    const els = container.querySelectorAll(".cesium-label");
    expect(els[0].style.display).toBe("block");
    expect(els[1].style.display).toBe("none");
  });

  it("keeps a label hidden by off-screen projection separate from a decluttered hide (still no crash/false-positive collision)", () => {
    worldToWindowCoordinates.mockImplementation((scene, pos) => (pos[0] === 999 ? undefined : { x: pos[1], y: pos[0] }));
    const viewer = makeViewer();
    const items = [
      { id: "a", anchor: [999, 0], label: "OFFSCREEN", className: "cesium-target-label" },
      { id: "b", anchor: [200, 200], label: "GCS: BRAVO", className: "cesium-target-label" },
    ];
    const { container } = render(<CesiumLabelOverlay viewer={viewer} items={items}/>);
    viewer.triggerPostRender();

    const els = container.querySelectorAll(".cesium-label");
    expect(els[0].style.display).toBe("none"); // off-screen, not a collision
    expect(els[1].style.display).toBe("block"); // unaffected
  });

  it("re-shows a previously decluttered label once positions spread apart again", () => {
    worldToWindowCoordinates.mockImplementation((scene, pos) => ({ x: pos[1], y: pos[0] }));
    const viewer = makeViewer();
    const items = [
      { id: "a", anchor: [100, 100], label: "GCS: ALPHA", className: "cesium-target-label" },
      { id: "b", anchor: [101, 101], label: "GCS: BRAVO", className: "cesium-target-label" },
    ];
    const { container, rerender } = render(<CesiumLabelOverlay viewer={viewer} items={items}/>);
    viewer.triggerPostRender();
    let els = container.querySelectorAll(".cesium-label");
    expect(els[1].style.display).toBe("none");

    // Camera zoomed in — same items, but now project far apart.
    worldToWindowCoordinates.mockImplementation((scene, pos) => ({ x: pos[1] * 50, y: pos[0] * 50 }));
    rerender(<CesiumLabelOverlay viewer={viewer} items={items}/>);
    viewer.triggerPostRender();
    els = container.querySelectorAll(".cesium-label");
    expect(els[1].style.display).toBe("block");
  });
});
