import { describe, it, expect } from "vitest";
import { computeSwarmCentroid } from "./swarmMath.js";

describe("computeSwarmCentroid", () => {
  it("eşleşen üye yoksa null döner", () => {
    const list = [{ id: 1, swarmId: 2, currentCoords: [40, 29] }];
    expect(computeSwarmCentroid(list, 5)).toBeNull();
  });

  it("boş liste için null döner", () => {
    expect(computeSwarmCentroid([], 1)).toBeNull();
  });

  it("tek üye için üyenin kendi konumunu döner", () => {
    const list = [{ id: 1, swarmId: 3, currentCoords: [41, 28] }];
    expect(computeSwarmCentroid(list, 3)).toEqual([41, 28]);
  });

  it("birden çok üye için doğru aritmetik ortalamayı döner", () => {
    const list = [
      { id: 1, swarmId: 1, currentCoords: [40, 28] },
      { id: 2, swarmId: 1, currentCoords: [42, 30] },
      { id: 3, swarmId: 2, currentCoords: [0, 0] }, // farklı sürü — dahil edilmemeli
    ];
    expect(computeSwarmCentroid(list, 1)).toEqual([41, 29]);
  });

  it("swarmId=null (nötr) uçaklar birbirleriyle grup oluşturmaz — null aranınca yine null döner", () => {
    const list = [{ id: 1, swarmId: null, currentCoords: [40, 28] }];
    expect(computeSwarmCentroid(list, null)).toBeNull();
  });

  it("currentCoords eksik bir üyeyi hesaba katmaz", () => {
    const list = [
      { id: 1, swarmId: 1, currentCoords: [40, 28] },
      { id: 2, swarmId: 1, currentCoords: undefined },
    ];
    expect(computeSwarmCentroid(list, 1)).toEqual([40, 28]);
  });
});
