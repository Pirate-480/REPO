import * as Cesium from "cesium";
import { MAP_STYLES } from "../config/mapStyles.js";
import { DEFAULT_MAP_STYLE } from "../config/mapStyle.config.js";

// Bounds how many times applyMapStyle can chase a `fallback` chain before
// giving up — a misconfigured registry (e.g. two styles each pointing at
// the other as fallback) must not be able to recurse forever.
const MAX_FALLBACK_HOPS = 3;

function buildProvider(layerConfig) {
  // Plain-string credits render as escaped text; `creditHtml` opts into
  // Cesium's raw-HTML credit mode for providers that require linked/logo
  // attribution.
  const credit = layerConfig.creditHtml
    ? new Cesium.Credit(layerConfig.creditHtml, true)
    : layerConfig.credit;

  const provider = new Cesium.UrlTemplateImageryProvider({
    url: layerConfig.url,
    subdomains: layerConfig.subdomains,
    credit,
    maximumLevel: layerConfig.maximumLevel,
    minimumLevel: layerConfig.minimumLevel,
  });

  // Genuine subscription to Cesium's real per-tile error mechanism — this
  // is a diagnostic only. It logs individual tile-load failures (e.g. a
  // transient CDN error) for developers; it deliberately does NOT trigger
  // an automatic style-level fallback mid-session, since a handful of
  // dropped tiles on a flaky connection is not the same failure mode as
  // the style being unavailable, and auto-swapping the whole basemap out
  // from under the operator on a partial network blip would be worse than
  // just letting Cesium retry/leave that tile blank. Full style fallback
  // only happens at applyMapStyle() call time, below, for construction
  // failures.
  provider.errorEvent.addEventListener((error) => {
    console.error(`[applyMapStyle] Tile load error for "${layerConfig.url}":`, error?.message ?? error);
  });

  return provider;
}

/**
 * Applies a map style to an already-created Cesium viewer, touching ONLY
 * the imagery layers. Camera position/zoom/pitch/bearing, the terrain
 * provider, every entity (UAVs, targets, routes, areas, measurements),
 * selection state, active tool state, and every panel are all untouched —
 * Cesium's imagery-layer collection is a subsystem independent of all of
 * those, so a style swap implemented this narrowly cannot reach them.
 *
 * Safe by construction, not just by convention: every provider for the new
 * style is built FIRST; only once every one of them constructs without
 * throwing does this function touch the live viewer at all. A failed style
 * therefore never blanks the map — the previous imagery stays exactly as it
 * was until a valid replacement is ready.
 */
export function applyMapStyle(viewer, styleId, hopsRemaining = MAX_FALLBACK_HOPS) {
  const style = MAP_STYLES[styleId];

  if (!style) {
    console.error(`[applyMapStyle] Unknown map style "${styleId}".`);
    return fallBack(viewer, styleId, hopsRemaining);
  }

  // A style that declares `requiresEnvKey` (e.g. GSAT_HIRES/MapTiler) is
  // checked BEFORE ever constructing a provider — sending the request
  // keyless would just fail with a 401 per tile instead of falling back
  // cleanly, and would do so silently since per-tile errors are diagnostic-
  // only (see buildProvider's errorEvent comment below).
  if (style.requiresEnvKey && !import.meta.env[style.requiresEnvKey]) {
    console.error(
      `[applyMapStyle] Style "${styleId}" requires ${style.requiresEnvKey} to be set (see Code/.env.example) — falling back.`
    );
    return fallBack(viewer, styleId, hopsRemaining, style.fallback);
  }

  let newProviders;
  try {
    newProviders = style.layers.map(buildProvider);
  } catch (err) {
    console.error(`[applyMapStyle] Failed to construct imagery for style "${styleId}":`, err);
    return fallBack(viewer, styleId, hopsRemaining, style.fallback);
  }

  viewer.imageryLayers.removeAll();
  for (const provider of newProviders) {
    viewer.imageryLayers.addImageryProvider(provider);
  }
  viewer.scene.requestRender();
  return true;
}

function fallBack(viewer, failedStyleId, hopsRemaining, explicitFallback) {
  const target = explicitFallback ?? DEFAULT_MAP_STYLE;
  if (hopsRemaining <= 0 || failedStyleId === target) {
    console.error(
      `[applyMapStyle] No safe fallback available for "${failedStyleId}" — leaving current imagery in place. ` +
        "The map remains usable; only the requested style change did not apply."
    );
    return false;
  }
  console.error(`[applyMapStyle] Falling back to "${target}".`);
  return applyMapStyle(viewer, target, hopsRemaining - 1);
}
