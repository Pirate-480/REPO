// engine/theme.js
// Single source of truth for color literals consumed by Cesium/canvas code
// (Cesium.Color.fromCssColorString(...), CanvasRenderingContext2D.fillStyle)
// — these contexts can't resolve CSS custom properties, so every layer/
// icon-cache file used to invent its own local hex literal instead. When
// that literal happened to duplicate a real index.css token (e.g.
// GcsLayer.jsx hardcoding "#4ADE80", byte-identical to --c-success), the
// two would silently drift apart the moment either one was retuned.
// Every value below has an IDENTICAL string twin in index.css's :root
// block (cross-referenced there too) — grepping for the value finds both.
//
// Fixed semantic tokens — these do NOT vary by identity palette (see
// IDENTITY_PALETTES below). A danger-red must mean danger regardless of
// which route/handle color scheme the operator has picked.
export const THEME_COLORS = {
  danger: "#FF3B30",
  warning: "#E8A830",
  success: "#4ADE80",
  accent: "#00CCE0",
  // Target-tool identity ONLY — see index.css --c-gold. Not used for
  // selection state (see `selected` below).
  gold: "#FFD700",
  // Universal "this is selected" ring — aircraft, GCS, airport all share
  // this single value now (previously airport used a different gold).
  selected: "#ffd166",
  // FleetConflictLayer's "info" severity tier.
  info: "#54d6e8",
  airport: "#5b9bd5",
  // Transient preview/pending-commit overlays (dive trajectory, swarm-swap
  // preview) — deliberately distinct from --c-danger so a preview can't be
  // misread as an active alarm. Fully saturated on purpose (unlike the
  // identity palettes below) since a preview is closer to an alert in
  // urgency than a plain identity color.
  preview: "#ff2e88",
};

// Identity/categorical colors (9 total: 5 route phases + 4 drawing handles)
// — operator-selectable via HUD CFG's "Route/Handle Color Palette" picker
// (see SidePanel.jsx's PALETTE_OPTIONS), NOT a single fixed set like
// THEME_COLORS above. Every consumer must look these up through
// getIdentityColors(paletteId) rather than importing a static object, so
// switching palettes live (no reload) actually takes effect.
export const IDENTITY_PALETTES = {
  // Evenly spaced on the hue wheel (360/9 = 40 degrees apart) at
  // ~42-50% saturation, ~42-60% lightness — see the git history on this
  // file for the two-step derivation (first attempt kept each color's
  // pre-desaturation hue in place and just lowered saturation, which left
  // several only 2-10 degrees apart — e.g. handleZone/handleMeasure/
  // phaseTaxi all reading as "amber, amber, amber"; this version fixes
  // that by deliberately re-spacing every hue). Distinctness from
  // THEME_COLORS' danger/warning/success/accent (all 68-100% saturated)
  // comes from the saturation gap, not hue avoidance, the same reasoning
  // swarmColors.js already relies on for swarm-identity colors.
  muted: {
    phaseLanding: "hsl(15, 50%, 52%)",
    phaseTaxi: "hsl(55, 50%, 46%)",
    phaseTakeoff: "hsl(95, 42%, 42%)",
    handleZone: "hsl(135, 42%, 44%)",
    handleMeasure: "hsl(175, 42%, 44%)",
    phaseRoute: "hsl(215, 48%, 52%)",
    phaseClimb: "hsl(255, 46%, 60%)",
    handlePinpoint: "hsl(295, 46%, 58%)",
    loiterEntry: "hsl(320, 48%, 58%)",
  },
  // Default. The exact, literal pre-professionalization-pass values (not a
  // recreation/approximation) — fully saturated "candy bright" colors, for
  // operators who prefer the original look.
  classic: {
    phaseRoute: "#00c2ff",
    phaseTaxi: "#f5a623",
    phaseTakeoff: "#8bc34a",
    phaseClimb: "#b388ff",
    phaseLanding: "#ff6b4a",
    handleZone: "#ff8a00",
    handleMeasure: "#ff9d00",
    handlePinpoint: "#b56cff",
    loiterEntry: "#ff2fd6",
  },
  // A genuinely useful third option, not just decorative variety: hues
  // drawn from CVD-safe families (blue/gold/teal/purple/vermillion —
  // avoiding the red-vs-green axis that deuteranopia/protanopia both
  // confuse) plus deliberately varied lightness as a second, non-hue
  // channel, so categories stay distinguishable for colorblind operators.
  colorblindSafe: {
    phaseRoute: "hsl(210, 60%, 48%)",
    phaseTaxi: "hsl(45, 65%, 52%)",
    phaseTakeoff: "hsl(160, 50%, 40%)",
    phaseClimb: "hsl(270, 50%, 60%)",
    phaseLanding: "hsl(15, 60%, 48%)",
    handleZone: "hsl(95, 45%, 40%)",
    handleMeasure: "hsl(320, 55%, 55%)",
    handlePinpoint: "hsl(235, 50%, 62%)",
    loiterEntry: "hsl(185, 55%, 45%)",
  },
  // Same 9 hue positions as "muted" (so the RELATIVE layout/spacing an
  // operator has learned stays identical across palettes), pushed to
  // ~62-68% saturation instead of ~42-50% — bolder separation for bright-
  // daylight/glare conditions or low-vision operators who need more punch
  // than "muted" but still don't want "classic"'s fully-saturated 100%.
  highContrast: {
    phaseLanding: "hsl(15, 68%, 54%)",
    phaseTaxi: "hsl(55, 68%, 48%)",
    phaseTakeoff: "hsl(95, 62%, 44%)",
    handleZone: "hsl(135, 62%, 46%)",
    handleMeasure: "hsl(175, 62%, 46%)",
    phaseRoute: "hsl(215, 68%, 56%)",
    phaseClimb: "hsl(255, 65%, 64%)",
    handlePinpoint: "hsl(295, 65%, 62%)",
    loiterEntry: "hsl(320, 68%, 60%)",
  },
  // Same 9 hue positions again, dropped to ~26-32% lightness and ~32-38%
  // saturation — a dim, low-glare palette for night operations. NOTE this
  // is a brightness/glare reduction, not literal NVG (night-vision-goggle)
  // compatibility — true NVG-safe UIs typically abandon hue entirely and
  // go red-monochrome, which would defeat the whole point of this feature
  // (distinguishing Route/Taxi/Takeoff/Climb/Landing/handles by color).
  // This is the practical middle ground: still categorically distinct,
  // just dark enough not to wreck dark-adapted vision at night.
  nightOps: {
    phaseLanding: "hsl(15, 38%, 30%)",
    phaseTaxi: "hsl(55, 38%, 28%)",
    phaseTakeoff: "hsl(95, 32%, 26%)",
    handleZone: "hsl(135, 32%, 27%)",
    handleMeasure: "hsl(175, 32%, 27%)",
    phaseRoute: "hsl(215, 36%, 32%)",
    phaseClimb: "hsl(255, 34%, 36%)",
    handlePinpoint: "hsl(295, 34%, 35%)",
    loiterEntry: "hsl(320, 36%, 34%)",
  },
};

export function getIdentityColors(paletteId) {
  return IDENTITY_PALETTES[paletteId] || IDENTITY_PALETTES.muted;
}

// Cesium.Color.fromCssColorString already accepts hsl(...) strings in this
// codebase (see getSwarmColor() usage in AircraftLayer.jsx/
// FleetTrailLayer.jsx/MissionRouteLayer.jsx/SwarmCentroidLayer.jsx), so
// hsl() is safe to use for both THEME_COLORS and IDENTITY_PALETTES.
