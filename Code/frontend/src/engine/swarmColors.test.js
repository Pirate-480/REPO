import { describe, it, expect } from "vitest";
import { getSwarmColor, _debugCacheSize } from "./swarmColors.js";

describe("getSwarmColor", () => {
  it("swarmId=null/undefined için sabit nötr renk döner", () => {
    expect(getSwarmColor(null)).toBe(getSwarmColor(undefined));
    expect(getSwarmColor(null)).toMatch(/^#/);
  });

  it("aynı swarmId için her zaman aynı rengi döner (deterministik + cache)", () => {
    const a = getSwarmColor(101);
    const b = getSwarmColor(101);
    expect(a).toBe(b);
  });

  it("farklı swarmId'ler için (genellikle) farklı renk döner", () => {
    expect(getSwarmColor(201)).not.toBe(getSwarmColor(202));
  });

  it("hsl(...) formatında bir renk string'i döner", () => {
    expect(getSwarmColor(301)).toMatch(/^hsl\(\d+(\.\d+)?, 38%, 50%\)$/);
  });

  // Regresyon: MissionRouteLayer.jsx canlı bir senkronize oturumda
  // swarmId olarak GERÇEK bir mission STRING id'si geçirir (bkz.
  // MapWindow.jsx#projectSynchronizedMissionRoutes — "swarmId: mission.id",
  // sayısal bir sürü kavramı olmadığı için) — `swarmId * GOLDEN_ANGLE` bir
  // string'de NaN'a düşüp gecersiz "hsl(NaN, ...)" uretiyordu,
  // Cesium.Color.fromCssColorString bunu SESSIZCE undefined'a cozuyordu,
  // asil hata ise HER caller'in kendi ".withAlpha(...)" cagrisinda
  // (undefined uzerinde) patlıyordu — canli bir operasyonel oturumda gercek
  // aktif mission'lar oldugunda dogrulandi.
  it("bir string swarmId (gercek mission id) icin gecerli bir hsl(...) rengi doner, NaN degil", () => {
    const color = getSwarmColor("a1b2c3d4");
    expect(color).toMatch(/^hsl\(\d+(\.\d+)?, 38%, 50%\)$/);
    expect(color).not.toContain("NaN");
  });

  it("farkli string swarmId'ler icin (genellikle) farkli renk doner", () => {
    expect(getSwarmColor("mission-aaa")).not.toBe(getSwarmColor("mission-bbb"));
  });

  it("cache MAX_CACHE_SIZE'ı aşınca en eski girişleri FIFO ile atar (sınırsız büyüme yok)", () => {
    // Bu modülde MAX_CACHE_SIZE=500 — 600 benzersiz swarmId eklendikten sonra
    // cache boyutu 500'ü ASLA aşmamalı (önceki testlerden kalan birkaç girişle
    // birlikte bile).
    for (let i = 1; i <= 600; i++) getSwarmColor(200000 + i);
    expect(_debugCacheSize()).toBeLessThanOrEqual(500);
  });
});
