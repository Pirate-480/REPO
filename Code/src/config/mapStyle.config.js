// THE single place to change which 2.5D map style is active. No UI reads or
// writes this — it's a developer-level config, per Week 1 scope (see
// Docs/week01 map-style documentation for the full style descriptions, how
// to add a new one, and known limitations).
//
// To switch styles: change ACTIVE_MAP_STYLE to one of "GSAT" | "GHYB" |
// "DARK" | "TOPO" | "GSAT_HIRES" | "GSAT_GOOGLE" (see config/mapStyles.js
// for the full registry) and restart the dev server. GSAT_HIRES also
// requires VITE_MAPTILER_KEY in .env.
import { MAP_STYLE_ID } from "./mapStyles.js";

// GSAT_GOOGLE is an explicit, disclosed exception to "documented providers
// only" — see mapStyles.js's registry entry and
// Docs/week01/incident-map-resolution.md for the full decision writeup.
// Chosen as ACTIVE (sharpest available imagery) by explicit developer
// decision, NOT because it is the safest choice — DEFAULT_MAP_STYLE below
// stays on the reliable, ToS-clean EOX style specifically so a Google
// outage/block falls back to something that isn't itself at risk.
export const ACTIVE_MAP_STYLE = MAP_STYLE_ID.GSAT_GOOGLE;

// Used by services/applyMapStyle.js whenever ACTIVE_MAP_STYLE (or a style's
// own configured `fallback`) turns out to be invalid or fails to load.
export const DEFAULT_MAP_STYLE = MAP_STYLE_ID.GSAT;
