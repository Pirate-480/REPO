function distanceMeters(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  const lat1 = a[0] * Math.PI / 180;
  const lat2 = b[0] * Math.PI / 180;
  const dLat = lat2 - lat1;
  const dLon = (b[1] - a[1]) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6_371_008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/** Build display summaries from acknowledged operational mission records. */
export function summarizeMissions(missions = [], aircraftList = []) {
  const aircraftById = new Map(aircraftList.map(aircraft => [aircraft.id, aircraft]));
  return missions.map(mission => {
    const aircraftIds = Array.isArray(mission.aircraftIds) ? mission.aircraftIds : [];
    const members = aircraftIds.map(id => aircraftById.get(id)).filter(Boolean);
    const explicitProgress = Number(mission.progress);
    let progress = Number.isFinite(explicitProgress) ? explicitProgress : 0;

    if (!Number.isFinite(explicitProgress) && Array.isArray(mission.target) && members.length > 0) {
      const initialDistances = mission.initialDistances ?? mission.initialDist;
      const fractions = members.map(member => {
        const initial = initialDistances instanceof Map
          ? Number(initialDistances.get(member.id))
          : Number(initialDistances?.[member.id]);
        const current = distanceMeters(member.currentCoords, mission.target);
        if (!Number.isFinite(initial) || initial <= 0 || !Number.isFinite(current)) return null;
        return Math.max(0, Math.min(1, 1 - current / initial));
      }).filter(Number.isFinite);
      if (fractions.length > 0) {
        progress = fractions.reduce((sum, value) => sum + value, 0) / fractions.length;
      }
    }

    return {
      id: mission.id,
      target: mission.target ?? null,
      aircraftIds,
      aircraftCount: aircraftIds.length,
      progress: Math.max(0, Math.min(1, progress)),
      etaSeconds: Number.isFinite(mission.etaSeconds) ? mission.etaSeconds : null,
      status: mission.status ?? "UNKNOWN",
      commandStatus: mission.commandStatus ?? null,
      // Real backend command history (state.py#record_command) for the
      // Timeline swim-lane view — must be passed through explicitly, this
      // function rebuilds a NEW object rather than spreading the source.
      commands: mission.commands ?? [],
    };
  });
}
