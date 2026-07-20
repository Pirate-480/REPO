const LOCAL_AIRSPACE_URL = "assets/airspace.geojson";

let cachedPromise = null;

function featurePolygons(feature) {
  const geometry = feature?.geometry;
  if (!geometry) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return [];
}

function ringBounds(ring) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const coordinate of ring) {
    const longitude = Number(coordinate?.[0]);
    const latitude = Number(coordinate?.[1]);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    west = Math.min(west, longitude);
    south = Math.min(south, latitude);
    east = Math.max(east, longitude);
    north = Math.max(north, latitude);
  }
  return Number.isFinite(west) ? { west, south, east, north } : null;
}

function normalizeFeature(feature, featureIndex) {
  const properties = feature?.properties || {};
  return featurePolygons(feature).flatMap((polygon, polygonIndex) => {
    const outerRing = polygon?.[0];
    const bounds = Array.isArray(outerRing) ? ringBounds(outerRing) : null;
    if (!bounds || outerRing.length < 4) return [];
    const baseId = String(feature.id ?? properties.id ?? featureIndex);
    return [{
      id: `${baseId}-${polygonIndex}`,
      name: properties.name || properties.designator || properties.identifier || "Airspace",
      type: String(properties.type || properties.class || properties.category || "CONTROLLED"),
      lowerLimit: properties.lowerLimit ?? properties.lower ?? properties.lower_altitude ?? null,
      upperLimit: properties.upperLimit ?? properties.upper ?? properties.upper_altitude ?? null,
      rings: polygon,
      bounds,
    }];
  });
}

export async function loadAirspaceData() {
  if (cachedPromise) return cachedPromise;
  cachedPromise = (async () => {
    const configuredUrl = import.meta.env.VITE_AIRSPACE_GEOJSON_URL;
    const url = configuredUrl || LOCAL_AIRSPACE_URL;
    const headers = {};
    if (import.meta.env.VITE_OPENAIP_API_KEY) {
      headers["x-openaip-api-key"] = import.meta.env.VITE_OPENAIP_API_KEY;
    }
    const response = await fetch(url, { headers });
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok || !contentType.includes("json")) {
      throw new Error("Real airspace GeoJSON is unavailable");
    }
    const payload = await response.json();
    const features = payload.type === "FeatureCollection" ? payload.features : payload.features || [];
    if (!Array.isArray(features)) throw new Error("Airspace source is not a GeoJSON FeatureCollection");
    return {
      source: configuredUrl ? "configured" : "local",
      airspaces: features.flatMap(normalizeFeature),
    };
  })().catch(error => {
    cachedPromise = null;
    throw error;
  });
  return cachedPromise;
}
