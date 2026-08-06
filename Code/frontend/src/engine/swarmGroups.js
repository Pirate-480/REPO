export function buildSwarmGroups(aircraft, selectedIds, swarmNames = {}, { includeAllUnassigned = false } = {}) {
  const membersBySwarm = new Map();
  const unassigned = [];

  aircraft.forEach(unit => {
    if (unit.swarmId == null) {
      if (includeAllUnassigned || selectedIds.has(unit.id)) unassigned.push(unit);
      return;
    }
    if (!membersBySwarm.has(unit.swarmId)) membersBySwarm.set(unit.swarmId, []);
    membersBySwarm.get(unit.swarmId).push(unit);
  });

  const groups = [...membersBySwarm.entries()]
    .sort(([leftId], [rightId]) => leftId - rightId)
    .map(([swarmId, members]) => ({
      id: `swarm-${swarmId}`,
      swarmId,
      label: swarmNames[swarmId] || `SWARM-${swarmId}`,
      members,
    }));

  if (unassigned.length > 0) {
    groups.push({ id: "unassigned", swarmId: null, label: "UNASSIGNED", members: unassigned });
  }
  return groups;
}

export function summarizeSwarm(members) {
  const divisor = Math.max(1, members.length);
  return {
    moving: members.filter(unit => unit.moving).length,
    alerts: members.filter(unit => unit.geofenceAlert || unit.collisionAlert).length,
    averageBattery: Math.round(members.reduce((sum, unit) => sum + unit.battery, 0) / divisor),
    averageSignal: Math.round(members.reduce((sum, unit) => sum + unit.signalStrength, 0) / divisor),
  };
}
