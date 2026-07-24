// Groups a flat aircraft list by swarmId for every timeline surface.
export const UNASSIGNED_GROUP_ID = "UNASSIGNED";

export function buildAircraftGroups(aircraft) {
  const groupsById = new Map();
  for (const member of aircraft) {
    const groupId = member.swarmId == null ? UNASSIGNED_GROUP_ID : String(member.swarmId);
    if (!groupsById.has(groupId)) {
      groupsById.set(groupId, {
        id: groupId,
        swarmId: member.swarmId ?? null,
        label: member.swarmId == null ? "UNASSIGNED" : `SWARM-${member.swarmId}`,
        members: [],
      });
    }
    groupsById.get(groupId).members.push(member);
  }
  return [...groupsById.values()].sort((left, right) => {
    if (left.id === UNASSIGNED_GROUP_ID) return 1;
    if (right.id === UNASSIGNED_GROUP_ID) return -1;
    return Number(left.id) - Number(right.id);
  });
}
