import { describe, it, expect } from "vitest";
import { geoDist, calcBearing, inGeofence, randomWind, calcNextPosition, detectCollisions } from "./RouteOptimizer.js";
import { GEOFENCE_BOUNDS, GEOFENCE_BOUNDS_ADANA } from "./TelemetryData.js";

describe("geoDist", () => {
  it("aynı nokta için 0 döner", () => {
    expect(geoDist([1, 1], [1, 1])).toBe(0);
  });

  it("Öklid mesafesini doğru hesaplar", () => {
    expect(geoDist([0, 0], [3, 4])).toBe(5);
  });
});

describe("calcBearing", () => {
  it("kuzeye doğru bearing ~0 döner", () => {
    expect(calcBearing([0, 0], [1, 0])).toBeCloseTo(0, 1);
  });

  it("doğuya doğru bearing ~90 döner", () => {
    expect(calcBearing([0, 0], [0, 1])).toBeCloseTo(90, 1);
  });
});

describe("inGeofence", () => {
  it("İSTANBUL kutusunun içindeki koordinat için true döner", () => {
    const center = [(GEOFENCE_BOUNDS.north + GEOFENCE_BOUNDS.south) / 2, (GEOFENCE_BOUNDS.east + GEOFENCE_BOUNDS.west) / 2];
    expect(inGeofence(center, "ATATÜRK")) .toBe(true);
  });

  it("İSTANBUL kutusunun dışındaki koordinat için false döner", () => {
    expect(inGeofence([0, 0], "ATATÜRK")).toBe(false);
  });

  it("ADANA kökeni kendi kutusuna göre değerlendirilir", () => {
    const center = [(GEOFENCE_BOUNDS_ADANA.north + GEOFENCE_BOUNDS_ADANA.south) / 2, (GEOFENCE_BOUNDS_ADANA.east + GEOFENCE_BOUNDS_ADANA.west) / 2];
    expect(inGeofence(center, "ADANA")).toBe(true);
    expect(inGeofence(center, "ATATÜRK")).toBe(false); // ADANA merkezi İstanbul kutusunun çok dışında
  });

  it("bilinmeyen origin için varsayılan (ATATÜRK) kutusuna düşer", () => {
    const center = [(GEOFENCE_BOUNDS.north + GEOFENCE_BOUNDS.south) / 2, (GEOFENCE_BOUNDS.east + GEOFENCE_BOUNDS.west) / 2];
    expect(inGeofence(center, "BILINMEYEN")).toBe(true);
  });
});

describe("randomWind", () => {
  it("5-50 aralığında bir hız ve geçerli bir yön döner", () => {
    const w = randomWind();
    expect(w.speed).toBeGreaterThanOrEqual(5);
    expect(w.speed).toBeLessThanOrEqual(50);
    expect(["K", "KD", "D", "GD", "G", "GB", "B", "KB"]).toContain(w.dir);
  });
});

describe("calcNextPosition", () => {
  it("eşik altı mesafede arrived=true döner ve konum değişmez", () => {
    const result = calcNextPosition([40, 29], [40, 29], 0.001, 10);
    expect(result.arrived).toBe(true);
    expect(result.coords).toEqual([40, 29]);
  });

  it("uzak bir hedefe doğru bir adım atar (arrived=false)", () => {
    const result = calcNextPosition([40, 29], [41, 30], 0.01, 0);
    expect(result.arrived).toBe(false);
    expect(result.coords[0]).toBeGreaterThan(40);
    expect(result.coords[1]).toBeGreaterThan(29);
    expect(result.heading).toBeGreaterThanOrEqual(0);
  });

  it("rüzgar gürültüsü sıfırken adım tam hedef yönünü izler", () => {
    const moveSpeed = 0.01;
    const result = calcNextPosition([0, 0], [0, 1], moveSpeed, 0);
    expect(result.coords[0]).toBeCloseTo(0, 10); // enlem değişmemeli (tam doğuya gidiyor)
    expect(result.coords[1]).toBeCloseTo(moveSpeed, 5);
  });
});

describe("detectCollisions", () => {
  it("eşik altındaki bir çifti bulur (spatialGrid'e delege eder)", () => {
    const list = [
      { id: 1, currentCoords: [0, 0] },
      { id: 2, currentCoords: [0.0001, 0] },
    ];
    expect(detectCollisions(list, 0.001)).toEqual([[1, 2]]);
  });
});
