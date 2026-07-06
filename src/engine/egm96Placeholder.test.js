import { describe, it, expect } from "vitest";
import { approxEgm96OffsetMeters, orthometricAltitudeM } from "./egm96Placeholder.js";

describe("approxEgm96OffsetMeters", () => {
  it("referans enlemde (38°) -34m döner", () => {
    expect(approxEgm96OffsetMeters(38)).toBeCloseTo(-34, 5);
  });

  it("enlem arttıkça ofset doğrusal olarak artar", () => {
    expect(approxEgm96OffsetMeters(40)).toBeCloseTo(-34 + 2 * 0.15, 5);
  });
});

describe("orthometricAltitudeM", () => {
  it("elipsoidal irtifaya ofseti ekler", () => {
    const lat = 40;
    expect(orthometricAltitudeM(100, lat)).toBeCloseTo(100 + approxEgm96OffsetMeters(lat), 5);
  });
});
