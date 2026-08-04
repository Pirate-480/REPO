// Guards the single-mode-replacement contract from
// docs/COLUMBUS_VIEW_2_5D_TRANSITION_PLAN.md Section 3.3: every
// application-owned Cesium.Viewer must construct with the shared Columbus
// scene/projection contract, and no source file may reintroduce a
// SCENE3D/morph/scene-picker escape hatch. A source-text check (rather than
// constructing real viewers) is deliberate here — this test exists to catch
// a future edit that adds a THIRD viewer or a stray literal
// `Cesium.SceneMode.SCENE3D`, not to re-verify Cesium's own behavior.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = resolve(__dirname, "..");

function listSourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) files.push(...listSourceFiles(full));
    else if (/\.(js|jsx)$/.test(entry) && !/\.test\.(js|jsx)$/.test(entry)) files.push(full);
  }
  return files;
}

const sourceFiles = listSourceFiles(SRC_ROOT);
const viewerConstructionSites = sourceFiles.filter(file =>
  readFileSync(file, "utf8").includes("new Cesium.Viewer("));

describe("Columbus-only scene contract", () => {
  // TODO(merge): origin/proto-1.0.0 expected TWO viewer construction sites
  // (this file plus components/MissionHistoryPanel.jsx, the replay viewer).
  // HEAD (UI/UX-timeline+sidebar, commit 5498d9db "finalize Columbus 2.5D
  // operations") deliberately removed the Mission History/Replay feature and
  // its Cesium.Viewer entirely, converging on a single application-owned
  // viewer. Updated the assertion to match the now-single-viewer reality;
  // if History/Replay is ever restored, this list needs the panel added back.
  it("has exactly the one known application-owned Viewer constructor", () => {
    const relative = viewerConstructionSites.map(file => file.slice(SRC_ROOT.length).replaceAll("\\", "/"));
    expect(relative.sort()).toEqual([
      "/hooks/useCesiumViewer.js",
    ]);
  });

  it("constructs both viewers with the shared Columbus scene/projection helpers", () => {
    for (const file of viewerConstructionSites) {
      const content = readFileSync(file, "utf8");
      expect(content, `${file} must import COLUMBUS_SCENE_MODE`).toMatch(/COLUMBUS_SCENE_MODE/);
      expect(content, `${file} must import columbusMapProjection`).toMatch(/columbusMapProjection/);
      expect(content, `${file} must pass sceneMode: COLUMBUS_SCENE_MODE to the constructor`).toMatch(/sceneMode:\s*COLUMBUS_SCENE_MODE/);
      expect(content, `${file} must pass mapProjection: columbusMapProjection() to the constructor`).toMatch(/mapProjection:\s*columbusMapProjection\(\)/);
      // scene3DOnly:true disables Columbus View entirely (Cesium docs) — must
      // never appear on either constructor.
      expect(content, `${file} must not set scene3DOnly`).not.toMatch(/scene3DOnly/);
    }
  });

  it("has no scene-mode escape hatch anywhere in application source", () => {
    for (const file of sourceFiles) {
      const content = readFileSync(file, "utf8");
      expect(content, `${file} must not reference SceneMode.SCENE3D`).not.toMatch(/SceneMode\.SCENE3D/);
      expect(content, `${file} must not call morphTo3D`).not.toMatch(/morphTo3D/);
      expect(content, `${file} must not call morphTo2D`).not.toMatch(/morphTo2D/);
    }
  });
});
