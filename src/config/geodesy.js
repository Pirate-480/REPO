export const HEIGHT_DATUM = Object.freeze({
  WGS84_ELLIPSOID: "WGS84_ELLIPSOID",
  EGM96_MSL: "EGM96_MSL",
  EGM2008_MSL: "EGM2008_MSL",
});

export const DATUM_DISPLAY_MODE = Object.freeze({
  COMBINED: "COMBINED",
  WGS84: "WGS84",
  EGM96: "EGM96",
});

export const GEODESY_CONFIG = Object.freeze({
  horizontalDatum: "WGS84",
  cartesianFrame: "WGS84_ECEF",
  cesiumHeightDatum: HEIGHT_DATUM.WGS84_ELLIPSOID,
  operatorHeightDatum: HEIGHT_DATUM.EGM96_MSL,
  telemetryHeightDatum: HEIGHT_DATUM.EGM96_MSL,
  terrainSourceHeightDatum: HEIGHT_DATUM.EGM2008_MSL,
  geoidCoverage: Object.freeze({ south: -90, west: -180, north: 90, east: 180 }),
  initialView: Object.freeze({ latitude: 39.0, longitude: 35.0, rangeMeters: 650000 }),
  pressure: Object.freeze({
    standardHpa: 1013.25,
    defaultMode: "AUTO_QNH",
    minQnhHpa: 870,
    maxQnhHpa: 1085,
  }),
});
