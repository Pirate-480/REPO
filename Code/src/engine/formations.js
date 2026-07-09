// Formation-command model (PRD Issue #28). Pure data + math, no React/Cesium
// dependency — mirrors engine/geometry.js and engine/swarmColors.js in kind.
//
// A formation is defined purely as an along/across-track offset (meters,
// relative to the leader's current heading) per follower rank. The leader
// itself is never offset — it keeps flying its own existing path unchanged,
// and every follower is eased toward "leader position + rotated offset"
// each simulation tick (see stepFleet in mockTelemetry.js). This composes
// cleanly with the existing fixed-orbit motion model: the leader still
// orbits exactly as before, so a formation never freezes or teleports.
import { FORMATION_TYPE } from "./constants.js";
import { destinationPoint } from "./geometry.js";

export const FORMATION_SPACING_M = 40;

export const FORMATION_LIST = [
  { id: FORMATION_TYPE.LINE, label: "Line" },
  { id: FORMATION_TYPE.COLUMN, label: "Column" },
  { id: FORMATION_TYPE.WEDGE, label: "Wedge" },
  { id: FORMATION_TYPE.ECHELON_LEFT, label: "Echelon Left" },
  { id: FORMATION_TYPE.ECHELON_RIGHT, label: "Echelon Right" },
];

// rank is 1-based among followers (the leader is excluded and never ranked).
// Returns { alongM, acrossM }: alongM > 0 is behind the leader's heading,
// acrossM > 0 is to the right of the leader's heading.
export function formationOffset(type, rank) {
  const side = rank % 2 === 1 ? -1 : 1; // odd ranks left, even ranks right
  const step = Math.ceil(rank / 2);
  switch (type) {
    case FORMATION_TYPE.LINE:
      return { alongM: 0, acrossM: side * step * FORMATION_SPACING_M };
    case FORMATION_TYPE.COLUMN:
      return { alongM: rank * FORMATION_SPACING_M, acrossM: 0 };
    case FORMATION_TYPE.WEDGE:
      return { alongM: step * FORMATION_SPACING_M, acrossM: side * step * FORMATION_SPACING_M };
    case FORMATION_TYPE.ECHELON_LEFT:
      return { alongM: rank * FORMATION_SPACING_M, acrossM: -rank * FORMATION_SPACING_M };
    case FORMATION_TYPE.ECHELON_RIGHT:
      return { alongM: rank * FORMATION_SPACING_M, acrossM: rank * FORMATION_SPACING_M };
    default:
      return { alongM: 0, acrossM: 0 };
  }
}

// Converts a leader-relative along/across offset into an absolute [lat,lng],
// using the leader's current heading to orient the offset.
export function computeFormationTargetPosition(leader, alongM, acrossM) {
  let point = [leader.lat, leader.lon];
  if (alongM !== 0) point = destinationPoint(point, (leader.heading + 180) % 360, alongM);
  if (acrossM !== 0) point = destinationPoint(point, (leader.heading + 90) % 360, acrossM);
  return point;
}

// Deterministic leader rule: keep the current leader if it's still a member
// of the swarm; otherwise pick the first member by ascending stable id. Never
// by render order or randomly, so the same swarm membership always yields
// the same leader.
export function resolveLeader(members, previousLeaderId) {
  if (previousLeaderId && members.some((m) => m.id === previousLeaderId)) return previousLeaderId;
  const sorted = [...members].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted[0]?.id ?? null;
}

// Determines whether the current UAV selection is eligible for a formation
// command: it must resolve to exactly one swarm, with at least two members.
export function resolveEligibleSwarm(selectedIds, fleet) {
  if (!selectedIds || selectedIds.size === 0) {
    return { eligible: false, reason: "Select at least two UAVs from one swarm first.", swarmId: null, members: [] };
  }
  const fleetById = new Map(fleet.map((ac) => [ac.id, ac]));
  const swarmIds = new Set();
  const members = [];
  for (const id of selectedIds) {
    const ac = fleetById.get(id);
    if (!ac) continue;
    swarmIds.add(ac.swarmId);
    members.push(ac);
  }
  if (members.length === 0) {
    return { eligible: false, reason: "Selected UAVs no longer exist.", swarmId: null, members: [] };
  }
  if (swarmIds.size > 1) {
    return { eligible: false, reason: "Selection spans multiple swarms — formation commands require a single swarm.", swarmId: null, members };
  }
  if (members.length < 2) {
    return { eligible: false, reason: "Formation commands require at least two UAVs.", swarmId: [...swarmIds][0], members };
  }
  return { eligible: true, reason: null, swarmId: [...swarmIds][0], members };
}
