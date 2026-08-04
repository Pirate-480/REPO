export function changedAuthorityDomains(previousState, nextState) {
  if (!previousState) return new Set(["fleet", "drawings"]);
  const changed = new Set();
  if (previousState.fleet !== nextState.fleet) changed.add("fleet");
  if (previousState.drawings !== nextState.drawings) changed.add("drawings");
  return changed;
}
