import { describe, it, expect } from "vitest";
import { toBackendFormationName, FORMATION_ID_TO_BACKEND_NAME, DEFAULT_BACKEND_FORMATION } from "./backendFormationMap.js";

describe("toBackendFormationName", () => {
  it("5 bilinen formasyon id'sini backend'in beklediği adlara eşler", () => {
    expect(toBackendFormationName("ECHELON_RIGHT")).toBe("RIGHT_ECHELON");
    expect(toBackendFormationName("COLUMN")).toBe("LINE");
    expect(toBackendFormationName("V")).toBe("V");
    expect(toBackendFormationName("CRESCENT")).toBe("TURAN");
    expect(toBackendFormationName("WALL")).toBe("WALL");
  });

  it("\"NONE\" (ızgara/formasyonsuz) için varsayılana düşer", () => {
    expect(toBackendFormationName("NONE")).toBe(DEFAULT_BACKEND_FORMATION);
  });

  it("tanınmayan/eksik bir mod için de varsayılana düşer", () => {
    expect(toBackendFormationName("BILINMEYEN")).toBe(DEFAULT_BACKEND_FORMATION);
    expect(toBackendFormationName(undefined)).toBe(DEFAULT_BACKEND_FORMATION);
  });

  it("eşleme tablosu tam olarak 5 girdi içerir (backend'in FORMATIONS sözlüğüyle 1:1)", () => {
    expect(Object.keys(FORMATION_ID_TO_BACKEND_NAME)).toHaveLength(5);
  });
});
