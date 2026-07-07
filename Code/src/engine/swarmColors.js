// Deliberate, perceptually-distinct, colorblind-safe palette (Okabe-Ito derived
// + extensions) — PRD R-04 requires a minimum of 8-10 distinct accessible
// colors defined up front, not a hash-generated palette (the gap identified
// in the maps-sim prototype audit).
const SWARM_PALETTE = [
  "#00C2FF", // cyan
  "#FF9F1C", // amber
  "#7FE07F", // green
  "#FF6B6B", // red-coral
  "#C77DFF", // violet
  "#FFD60A", // yellow
  "#4CC9F0", // sky blue
  "#F72585", // magenta
  "#90E0EF", // pale cyan
  "#B5E48C", // pale green
];

const assigned = new Map();
let nextIndex = 0;

// Deterministic per-swarmId assignment, in palette order (not hash-based),
// so the first N swarms always get the most distinguishable colors.
export function getSwarmColor(swarmId) {
  if (!assigned.has(swarmId)) {
    assigned.set(swarmId, SWARM_PALETTE[nextIndex % SWARM_PALETTE.length]);
    nextIndex += 1;
  }
  return assigned.get(swarmId);
}

export function resetSwarmColors() {
  assigned.clear();
  nextIndex = 0;
}

export const MAX_DISTINCT_SWARM_COLORS = SWARM_PALETTE.length;

export const SELECTED_COLOR = "#FFFFFF";
export const PRIORITY_COLORS = {
  LOW: "#7FA8C9",
  IMPORTANT: "#F5A623",
  CRITICAL: "#FF3B30",
};
