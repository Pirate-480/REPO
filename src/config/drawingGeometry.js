export const DRAWING_GEOMETRY_MODE = Object.freeze({
  TERRAIN: "terrain",
  LEGACY: "legacy",
});

const DRAWING_GEOMETRY_MODES = new Set(Object.values(DRAWING_GEOMETRY_MODE));

export function normalizeDrawingGeometryMode(value) {
  return DRAWING_GEOMETRY_MODES.has(value) ? value : DRAWING_GEOMETRY_MODE.TERRAIN;
}
