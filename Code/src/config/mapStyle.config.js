// THE single place to change which 2.5D map style is active. No UI reads or
// writes this — it's a developer-level config, per Week 1 scope (see
// Docs/week01 map-style documentation for the full style descriptions, how
// to add a new one, and known limitations).
//
// To switch styles: change ACTIVE_MAP_STYLE to one of "GSAT" | "GHYB" |
// "DARK" | "TOPO" (see config/mapStyles.js for the full registry) and
// restart the dev server.
import { MAP_STYLE_ID } from "./mapStyles.js";

export const ACTIVE_MAP_STYLE = MAP_STYLE_ID.GSAT;

// Used by services/applyMapStyle.js whenever ACTIVE_MAP_STYLE (or a style's
// own configured `fallback`) turns out to be invalid or fails to load.
export const DEFAULT_MAP_STYLE = MAP_STYLE_ID.GSAT;
