import { describe, it, expect } from "vitest";
import { computeDivePoint, DIVE_ANGLE_DEG, MIN_SPEED_KMH } from "./divePrediction.js";

function ac(overrides) {
  return { currentCoords: [40, 29], altitude: 1000, speed: 200, heading: 0, ...overrides };
}

describe("computeDivePoint", () => {
  it("kuzeye (heading=0) giden bir uçak için nokta tam kuzeyde olmalı (dLng≈0, dLat>0)", () => {
    const res = computeDivePoint(ac({ heading: 0 }));
    expect(res).not.toBeNull();
    const [lat, lng] = res.point;
    expect(lat).toBeGreaterThan(40);
    expect(lng).toBeCloseTo(29, 6);
  });

  it("doğuya (heading=90) giden bir uçak için nokta tam doğuda olmalı (dLat≈0, dLng>0)", () => {
    const res = computeDivePoint(ac({ heading: 90 }));
    const [lat, lng] = res.point;
    expect(lat).toBeCloseTo(40, 6);
    expect(lng).toBeGreaterThan(29);
  });

  it("yatay mesafe = irtifa / tan(25°) formülüyle eşleşmeli", () => {
    const res = computeDivePoint(ac({ altitude: 1000 }));
    const expected = (1000 * 0.3048) / Math.tan((DIVE_ANGLE_DEG * Math.PI) / 180);
    expect(res.horizontalDistanceM).toBeCloseTo(expected, 3);
  });

  it("eğik (slant) mesafe yatay mesafeden büyük olmalı (hipotenüs)", () => {
    const res = computeDivePoint(ac());
    expect(res.slantDistanceM).toBeGreaterThan(res.horizontalDistanceM);
  });

  it("ETA = eğik mesafe / hız(m/s) olmalı", () => {
    const res = computeDivePoint(ac({ altitude: 1000, speed: 360 })); // 360 km/h = 100 m/s
    expect(res.etaSeconds).toBeCloseTo(res.slantDistanceM / 100, 3);
  });

  it("daha yüksek irtifa daha uzun yatay mesafe ve ETA üretmeli", () => {
    const low = computeDivePoint(ac({ altitude: 500 }));
    const high = computeDivePoint(ac({ altitude: 5000 }));
    expect(high.horizontalDistanceM).toBeGreaterThan(low.horizontalDistanceM);
    expect(high.etaSeconds).toBeGreaterThan(low.etaSeconds);
  });

  it("irtifa <= 0 ise null döner (zaten yerde)", () => {
    expect(computeDivePoint(ac({ altitude: 0 }))).toBeNull();
    expect(computeDivePoint(ac({ altitude: -10 }))).toBeNull();
  });

  it("hız eşiğin altındaysa null döner", () => {
    expect(computeDivePoint(ac({ speed: MIN_SPEED_KMH - 1 }))).toBeNull();
  });

  it("eksik/geçersiz veri (currentCoords yok, NaN alan) için null döner", () => {
    expect(computeDivePoint({ altitude: 1000, speed: 200, heading: 0 })).toBeNull();
    expect(computeDivePoint(ac({ altitude: NaN }))).toBeNull();
    expect(computeDivePoint(ac({ heading: undefined }))).toBeNull();
    expect(computeDivePoint(null)).toBeNull();
  });

  it("özel dalış açısı parametresi kullanılabilir — daha dik açı daha kısa yatay mesafe verir", () => {
    const shallow = computeDivePoint(ac(), 10);
    const steep = computeDivePoint(ac(), 60);
    expect(steep.horizontalDistanceM).toBeLessThan(shallow.horizontalDistanceM);
  });
});
