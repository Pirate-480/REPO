const EARTH_RADIUS_METERS = 6_371_008.8;

export const ROUTE_DEVIATION_LEVEL = Object.freeze({
  UNAVAILABLE: "UNAVAILABLE",
  NORMAL: "NORMAL",
  WARNING: "WARNING",
  CRITICAL: "CRITICAL",
});

function radians(value) {
  return value * Math.PI / 180;
}

function normalizeLongitudeDelta(deltaDegrees) {
  return ((deltaDegrees + 540) % 360) - 180;
}

function validCoordinate(value) {
  return Array.isArray(value)
    && Number.isFinite(Number(value[0]))
    && Number.isFinite(Number(value[1]));
}

function localPoint(coordinate, origin) {
  const latitude = radians(Number(coordinate[0]));
  const longitudeDelta = radians(normalizeLongitudeDelta(Number(coordinate[1]) - Number(origin[1])));
  const originLatitude = radians(Number(origin[0]));
  return {
    x: EARTH_RADIUS_METERS * longitudeDelta * Math.cos((latitude + originLatitude) / 2),
    y: EARTH_RADIUS_METERS * (latitude - originLatitude),
  };
}

function distanceMeters(a, b) {
  const point = localPoint(b, a);
  return Math.hypot(point.x, point.y);
}

function projectToSegment(position, start, end) {
  const p = localPoint(position, position);
  const a = localPoint(start, position);
  const b = localPoint(end, position);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared <= 1e-6) {
    return { t: 0, distanceMeters: Math.hypot(a.x, a.y), segmentLengthMeters: 0 };
  }
  const t = Math.max(0, Math.min(1, (-(a.x * dx + a.y * dy)) / lengthSquared));
  const x = a.x + t * dx;
  const y = a.y + t * dy;
  return {
    t,
    distanceMeters: Math.hypot(x - p.x, y - p.y),
    segmentLengthMeters: Math.sqrt(lengthSquared),
  };
}

function deviationLevel(distance, thresholds, previousLevel) {
  if (!Number.isFinite(distance)) return ROUTE_DEVIATION_LEVEL.UNAVAILABLE;
  if (distance >= thresholds.criticalMeters) return ROUTE_DEVIATION_LEVEL.CRITICAL;
  if (distance >= thresholds.warningMeters) return ROUTE_DEVIATION_LEVEL.WARNING;
  if (previousLevel !== ROUTE_DEVIATION_LEVEL.NORMAL
      && previousLevel !== ROUTE_DEVIATION_LEVEL.UNAVAILABLE
      && distance > thresholds.recoveryMeters) {
    return ROUTE_DEVIATION_LEVEL.WARNING;
  }
  return ROUTE_DEVIATION_LEVEL.NORMAL;
}

function cumulativeRouteDistances(waypoints) {
  const cumulative = [0];
  for (let index = 1; index < waypoints.length; index += 1) {
    cumulative[index] = cumulative[index - 1] + distanceMeters(waypoints[index - 1], waypoints[index]);
  }
  return cumulative;
}

/**
 * Project reported telemetry onto the active route without changing the aircraft position.
 * Only the active segment and its immediate neighbours are considered so ordinary turns do
 * not become false deviations and per-update cost remains constant for long routes.
 */
export function calculateRouteAdherence({
  position,
  waypoints,
  currentSequence = 0,
  previousLevel = ROUTE_DEVIATION_LEVEL.UNAVAILABLE,
  warningMeters = 100,
  criticalMeters = 250,
  recoveryMeters = 70,
  acceptanceRadiusMeters = 35,
  autopilotCrossTrackErrorMeters = null,
} = {}) {
  if (!validCoordinate(position) || !Array.isArray(waypoints) || waypoints.length === 0) {
    return {
      level: ROUTE_DEVIATION_LEVEL.UNAVAILABLE,
      source: "LOCAL_ROUTE_PROJECTION",
      reason: "POSITION_OR_ROUTE_UNAVAILABLE",
    };
  }

  const validWaypoints = waypoints.filter(validCoordinate);
  if (validWaypoints.length !== waypoints.length || validWaypoints.length === 0) {
    return {
      level: ROUTE_DEVIATION_LEVEL.UNAVAILABLE,
      source: "LOCAL_ROUTE_PROJECTION",
      reason: "INVALID_ROUTE_GEOMETRY",
    };
  }

  const sequence = Math.max(0, Math.min(validWaypoints.length - 1, Number(currentSequence) || 0));
  const thresholds = {
    warningMeters: Math.max(1, Number(warningMeters) || 100),
    criticalMeters: Math.max(Number(warningMeters) || 100, Number(criticalMeters) || 250),
    recoveryMeters: Math.max(0, Number(recoveryMeters) || 0),
  };
  const cumulative = cumulativeRouteDistances(validWaypoints);
  const totalDistanceMeters = cumulative.at(-1) ?? 0;

  if (validWaypoints.length === 1) {
    const distance = distanceMeters(position, validWaypoints[0]);
    return {
      level: deviationLevel(Math.max(0, distance - acceptanceRadiusMeters), thresholds, previousLevel),
      source: "LOCAL_ROUTE_PROJECTION",
      activeSegmentIndex: null,
      crossTrackErrorMeters: distance,
      alongTrackMeters: 0,
      progress: distance <= acceptanceRadiusMeters ? 1 : 0,
      totalDistanceMeters,
      autopilotCrossTrackErrorMeters: Number.isFinite(Number(autopilotCrossTrackErrorMeters))
        ? Number(autopilotCrossTrackErrorMeters)
        : null,
    };
  }

  const preferredSegment = Math.max(0, Math.min(validWaypoints.length - 2, sequence - 1));
  const candidateIndices = new Set([
    Math.max(0, preferredSegment - 1),
    preferredSegment,
    Math.min(validWaypoints.length - 2, preferredSegment + 1),
  ]);
  let nearest = null;
  for (const segmentIndex of candidateIndices) {
    const projection = projectToSegment(
      position,
      validWaypoints[segmentIndex],
      validWaypoints[segmentIndex + 1],
    );
    if (!nearest || projection.distanceMeters < nearest.distanceMeters) {
      nearest = { ...projection, segmentIndex };
    }
  }

  const waypointDistance = distanceMeters(position, validWaypoints[sequence]);
  const turnAdjustedDistance = waypointDistance <= acceptanceRadiusMeters
    ? 0
    : nearest.distanceMeters;
  const alongTrackMeters = cumulative[nearest.segmentIndex] + nearest.t * nearest.segmentLengthMeters;
  const progress = totalDistanceMeters > 0
    ? Math.max(0, Math.min(1, alongTrackMeters / totalDistanceMeters))
    : 0;

  return {
    level: deviationLevel(turnAdjustedDistance, thresholds, previousLevel),
    source: "LOCAL_ROUTE_PROJECTION",
    activeSegmentIndex: nearest.segmentIndex,
    currentSequence: sequence,
    crossTrackErrorMeters: nearest.distanceMeters,
    alongTrackMeters,
    progress,
    totalDistanceMeters,
    waypointDistanceMeters: waypointDistance,
    acceptanceRadiusMeters,
    autopilotCrossTrackErrorMeters: Number.isFinite(Number(autopilotCrossTrackErrorMeters))
      ? Number(autopilotCrossTrackErrorMeters)
      : null,
  };
}
