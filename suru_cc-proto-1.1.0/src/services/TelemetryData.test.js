import { describe, it, expect } from "vitest";
import { getFormationOffsets, generateInitialAircraftData, makeAircraftName } from "./TelemetryData.js";

describe("makeAircraftName", () => {
  it("0-tabanlı index'i 1-tabanlı, 3 haneli bir isme çevirir", () => {
    expect(makeAircraftName(0)).toBe("UNIT-001");
    expect(makeAircraftName(41)).toBe("UNIT-042");
  });
});

describe("getFormationOffsets", () => {
  it("her formasyon modu için istenen sayıda ofset üretir", () => {
    for (const mode of ["ECHELON_RIGHT", "COLUMN", "V", "CRESCENT", "WALL"]) {
      expect(getFormationOffsets(7, mode)).toHaveLength(7);
    }
  });

  it("WALL (duvar) formasyonu tüm ofsetleri tek eksende (lat=0) hizalar", () => {
    const offsets = getFormationOffsets(5, "WALL");
    offsets.forEach(([lat]) => expect(lat).toBe(0));
  });

  it("COLUMN (çizgi) formasyonu yanal ofset içermez (lng=0), sadece geriye sıralanır", () => {
    const offsets = getFormationOffsets(5, "COLUMN");
    offsets.forEach(([, lng]) => expect(lng).toBe(0));
    for (let i = 1; i < offsets.length; i++) {
      expect(offsets[i][0]).toBeLessThan(offsets[i - 1][0]); // her uçak bir öncekinden daha geride
    }
  });

  it("ECHELON_RIGHT (sağ kademe) her uçağı bir öncekinden hem geride hem sağda konumlandırır", () => {
    const offsets = getFormationOffsets(5, "ECHELON_RIGHT");
    expect(offsets[0]).toEqual([0, 0]);
    for (let i = 1; i < offsets.length; i++) {
      expect(offsets[i][0]).toBeLessThan(offsets[i - 1][0]); // daha geride
      expect(offsets[i][1]).toBeGreaterThan(offsets[i - 1][1]); // daha sağda
    }
  });

  it("V formasyonunda ilk uçak (lider) ofsetsizdir ([0,0])", () => {
    const offsets = getFormationOffsets(5, "V");
    expect(offsets[0]).toEqual([0, 0]);
  });

  it("CRESCENT (turan/hilal) merkezdeki uçağı en önde tutar, kenarlara doğru simetrik bir yay çizer", () => {
    const offsets = getFormationOffsets(5, "CRESCENT");
    const [leadLat, leadLng] = offsets[2]; // merkez uçak (5 uçakta ortanca index)
    expect(leadLat).toBeCloseTo(0, 6);
    expect(leadLng).toBeCloseTo(0, 6);
    // Simetri: en dıştaki iki uçak merkeze göre ayna görüntüsü olmalı
    expect(offsets[0][0]).toBeCloseTo(offsets[4][0], 6);
    expect(offsets[0][1]).toBeCloseTo(-offsets[4][1], 6);
    // Kenarlara gidildikçe kavis geriye doğru derinleşmeli (dLat gittikçe negatif)
    expect(offsets[1][0]).toBeLessThan(offsets[2][0]);
    expect(offsets[0][0]).toBeLessThan(offsets[1][0]);
  });

  it("tanınmayan bir mod ızgara (default) davranışına düşer", () => {
    expect(getFormationOffsets(4, "BILINMEYEN")).toEqual(getFormationOffsets(4, "BASKA_BILINMEYEN"));
  });
});

describe("generateInitialAircraftData", () => {
  it("istenen sayıda benzersiz id'li uçak üretir", () => {
    const list = generateInitialAircraftData(10);
    expect(list).toHaveLength(10);
    const ids = new Set(list.map(a => a.id));
    expect(ids.size).toBe(10);
  });

  it("filoyu iki üsse (ATATÜRK/ADANA) böler", () => {
    const list = generateInitialAircraftData(10);
    const origins = new Set(list.map(a => a.origin));
    expect(origins).toEqual(new Set(["ATATÜRK", "ADANA"]));
  });

  it("her uçak beklenen şema alanlarına sahiptir", () => {
    const [ac] = generateInitialAircraftData(1);
    for (const field of ["id", "name", "origin", "currentCoords", "targetCoords", "waypoints", "speed", "battery", "trail", "currentTask"]) {
      expect(ac).toHaveProperty(field);
    }
    expect(ac.swarmId).toBeNull();
    expect(ac.moving).toBe(false);
  });
});
