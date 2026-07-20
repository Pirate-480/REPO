import { describe, it, expect } from "vitest";
import { formatDistanceMeters, formatAreaM2 } from "./formatters.js";

describe("formatDistanceMeters", () => {
  it("1000m altını metre olarak biçimlendirir", () => {
    expect(formatDistanceMeters(500)).toBe("500 m");
  });

  it("1000m ve üstünü km olarak biçimlendirir", () => {
    expect(formatDistanceMeters(1500)).toBe("1.50 km");
  });

  it("tam sınırda (1000m) km birimini kullanır", () => {
    expect(formatDistanceMeters(1000)).toBe("1.00 km");
  });
});

describe("formatAreaM2", () => {
  it("1e6 altını m² olarak biçimlendirir", () => {
    expect(formatAreaM2(500000)).toBe("500000 m²");
  });

  it("1e6 ve üstünü km² olarak biçimlendirir", () => {
    expect(formatAreaM2(2.5e6)).toBe("2.50 km²");
  });
});
