import { describe, expect, it } from "vitest";
import {
  get100kSquareId, latitudeBandLetter, latLngToMgrs, latLngToUtm, utmToLatLng, utmZoneNumber,
} from "./mgrs.js";

// Reference values verified directly against proj4js/mgrs (MIT), the
// widely-used reference implementation — see engine/mgrs.js's header comment.
describe("latLngToMgrs", () => {
  it("matches the reference implementation across zones/hemispheres/precisions", () => {
    expect(latLngToMgrs(48.24949, 16.41450, 10000)).toBe("33UXP04");
    expect(latLngToMgrs(83.62778, -32.66433, 100)).toBe("25XEN041865");
    expect(latLngToMgrs(36.2361322, -115.0820944, 1)).toBe("11SPA7234911844");
    expect(latLngToMgrs(0, 0, 1)).toBe("31NAA6602100000");
    expect(latLngToMgrs(0.00001, 0, 1)).toBe("31NAA6602100001");
    expect(latLngToMgrs(36.2361322, -115.0820944, 100000)).toBe("11SPA");
    expect(latLngToMgrs(8.587478059960034, 18.729117730990232, 100000)).toBe("34PBQ");
  });

  it("returns null outside UTM/MGRS's -80..84 latitude coverage", () => {
    expect(latLngToMgrs(85, 0, 1)).toBeNull();
    expect(latLngToMgrs(-81, 0, 1)).toBeNull();
  });
});

describe("utmZoneNumber / latitudeBandLetter", () => {
  it("derives the standard 6-degree zone from longitude", () => {
    expect(utmZoneNumber(0)).toBe(31);
    expect(utmZoneNumber(-180)).toBe(1);
    expect(utmZoneNumber(179.9999)).toBe(60);
  });

  it("derives the MGRS latitude band, with X widened to 72..84", () => {
    expect(latitudeBandLetter(0)).toBe("N");
    expect(latitudeBandLetter(-80)).toBe("C");
    expect(latitudeBandLetter(72)).toBe("X");
    expect(latitudeBandLetter(83.9)).toBe("X");
    expect(latitudeBandLetter(85)).toBeNull();
    expect(latitudeBandLetter(-81)).toBeNull();
  });
});

describe("latLngToUtm / utmToLatLng round-trip", () => {
  it("recovers the original coordinate within centimeter tolerance", () => {
    const cases = [
      [36.2361322, -115.0820944],
      [48.24949, 16.41450],
      [0.00001, 0],
      [-33.8688, 151.2093], // Sydney — southern hemisphere
    ];
    for (const [lat, lng] of cases) {
      const utm = latLngToUtm(lat, lng);
      const back = utmToLatLng(utm.zoneNumber, utm.zoneLetter, utm.easting, utm.northing);
      expect(back.lat).toBeCloseTo(lat, 6);
      expect(back.lon).toBeCloseTo(lng, 6);
    }
  });
});

describe("get100kSquareId", () => {
  it("agrees with the zone/easting/northing baked into the verified MGRS strings above", () => {
    // 11SPA7234911844 -> zone 11, square "PA"
    const utm = latLngToUtm(36.2361322, -115.0820944);
    expect(get100kSquareId(utm.easting, utm.northing, utm.zoneNumber)).toBe("PA");
  });
});
