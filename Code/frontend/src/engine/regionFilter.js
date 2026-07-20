// engine/regionFilter.js
// Combines preset region bounding boxes (config/regionBounds.js) with
// operator-drawn custom areas into a single "is this rectangle allowed to
// fetch real data" check, shared by both the airport filter
// (engine/airportData.js) and the terrain/imagery provider filter
// (engine/regionFilteredProviders.js).
//
// Custom areas deliberately reuse the EXISTING zone-drawing tool
// (drawingStore zones, referenced here by id) rather than a new drawing
// mode built just for this feature — the operator draws a normal zone,
// then flags it as a region-filter area from its details popup. This is a
// bounding-box-level check even for a drawn polygon (the zone's own min/max
// extent, not exact polygon clipping) — consistent with the rest of this
// filter's precision (it decides what to FETCH, not a legal boundary), and
// avoids a second, more expensive geometry path just for this.
import { regionById, rectanglesIntersect } from "../config/regionBounds.js";

export function isRegionFilterEnabled(filterConfig) {
  return Boolean(filterConfig?.enabled);
}

export function polygonBounds(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length === 0) return null;
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const point of coordinates) {
    const lat = Number(point?.[0]);
    const lng = Number(point?.[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lng);
    east = Math.max(east, lng);
  }
  if (!Number.isFinite(west) || !Number.isFinite(south)) return null;
  return { west, south, east, north };
}

// True if `rectangle` ({west,south,east,north}) is allowed to fetch real
// data under the given filter config.
//
// Disabled filter => everything allowed (opt-in feature, no behavior change
// until the operator turns it on). Enabled filter with nothing selected =>
// nothing allowed — a deliberate hard-filter default ("no fetching of data
// unless configured and filtered"), not a silent fallback to "allow all".
export function rectangleAllowedByFilter(rectangle, filterConfig, { customAreasById } = {}) {
  if (!isRegionFilterEnabled(filterConfig)) return true;

  for (const id of filterConfig.presetIds ?? []) {
    const region = regionById(id);
    if (region && rectanglesIntersect(rectangle, region.bounds)) return true;
  }

  if (customAreasById) {
    for (const areaId of filterConfig.customAreaIds ?? []) {
      const area = customAreasById.get(areaId);
      const bounds = area && polygonBounds(area.coordinates);
      if (bounds && rectanglesIntersect(rectangle, bounds)) return true;
    }
  }

  return false;
}

export function pointAllowedByFilter([lat, lng], filterConfig, options) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return rectangleAllowedByFilter({ west: lng, south: lat, east: lng, north: lat }, filterConfig, options);
}
