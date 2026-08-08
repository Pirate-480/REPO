import { haversineMeters } from "./geometry.js";
import {
  drawingIsFillableBoundary,
  drawingPointInPolygon,
  drawingSegmentIntersectsPolygon,
} from "./drawingGeometry.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";
import { normalizeFleetSafetyRules, strictestDistance } from "../config/fleetSafety.js";

export const FLEET_CONFLICT_SEVERITY = Object.freeze({
  INFO: "info",
  WARNING: "warning",
  CRITICAL: "critical",
});

const SEVERITY_RANK = Object.freeze({ info: 1, warning: 2, critical: 3 });

function finitePosition(position) {
  return Array.isArray(position)
    && position.length === 2
    && Number.isFinite(position[0])
    && Number.isFinite(position[1]);
}

function polygonIntersectsPolygon(a, b, geometryMode, enforceBoundaryRules) {
  if (!drawingIsFillableBoundary(a, geometryMode, enforceBoundaryRules) ||
      !drawingIsFillableBoundary(b, geometryMode, enforceBoundaryRules)) return false;
  if (a.some(point => drawingPointInPolygon(point, b, geometryMode, enforceBoundaryRules)) ||
      b.some(point => drawingPointInPolygon(point, a, geometryMode, enforceBoundaryRules))) return true;
  for (let index = 0; index < a.length; index += 1) {
    if (drawingSegmentIntersectsPolygon(a[index], a[(index + 1) % a.length], b, geometryMode, enforceBoundaryRules)) return true;
  }
  return false;
}

function localPoint([lat, lng], originLat, originLng) {
  const metersPerDegree = 111_319.49079327357;
  return [
    (lng - originLng) * metersPerDegree * Math.cos(originLat * Math.PI / 180),
    (lat - originLat) * metersPerDegree,
  ];
}

function pointToSegmentMeters(point, start, end) {
  const originLat = point[0];
  const originLng = point[1];
  const p = [0, 0];
  const a = localPoint(start, originLat, originLng);
  const b = localPoint(end, originLat, originLng);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const denominator = dx * dx + dy * dy;
  const t = denominator === 0
    ? 0
    : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / denominator));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function distanceToBoundaryMeters(point, polygon) {
  let closest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < polygon.length; index += 1) {
    closest = Math.min(closest, pointToSegmentMeters(point, polygon[index], polygon[(index + 1) % polygon.length]));
  }
  return closest;
}

function polygonDistanceMeters(first, second, geometryMode, enforceBoundaryRules) {
  if (polygonIntersectsPolygon(first, second, geometryMode, enforceBoundaryRules)) return 0;
  let closest = Number.POSITIVE_INFINITY;
  for (const point of first) closest = Math.min(closest, distanceToBoundaryMeters(point, second));
  for (const point of second) closest = Math.min(closest, distanceToBoundaryMeters(point, first));
  return closest;
}

function aircraftConfiguredPosition(aircraft, configuredById) {
  const configured = configuredById.get(aircraft.fleetEntityId)
    ?? configuredById.get(typeof aircraft.id === "string" ? aircraft.id : null);
  const planned = configured?.properties?.startPosition;
  if (finitePosition(planned)) return planned;
  return finitePosition(configured?.position) ? configured.position : null;
}

function worstSeverity(conflicts) {
  let severity = null;
  for (const conflict of conflicts) {
    if (!severity || SEVERITY_RANK[conflict.severity] > SEVERITY_RANK[severity]) severity = conflict.severity;
  }
  return severity;
}

const METERS_PER_DEGREE = 111_320;

// Same uniform-grid technique as engine/spatialGrid.js's aircraft-collision
// detection — was an O(k^2) all-pairs haversine scan per staging zone, which
// is exactly the case this product's own name implies is the NORMAL load
// (many aircraft assigned to one zone in a tight swarm formation), not an
// edge case. Unlike spatialGrid.js, the required separation isn't one fixed
// global threshold here — it's the strictest of a global rule, a per-zone
// override, and TWO independent per-aircraft overrides — so the grid's cell
// size is sized to the LARGEST separation any pair in this zone could
// possibly require, computed up front. That keeps the same "any pair within
// threshold lands in the same or an adjacent cell" guarantee the geographic
// grid relies on, rather than assuming one constant applies to every pair.
function pairwiseSeparationConflicts(positioned, rules, zone, addConflict) {
  if (positioned.length < 2) return;
  const maxRequired = positioned.reduce((max, placement) => Math.max(max, strictestDistance(
    rules.minAircraftSeparationMeters,
    zone.properties?.minAircraftSeparationMeters,
    placement.member.minSeparationMeters,
  )), 0);
  if (maxRequired <= 0) return;

  const cellDeg = maxRequired / METERS_PER_DEGREE;
  const cellOf = ([lat, lng]) => [
    Math.floor(lat / cellDeg),
    Math.floor((lng * Math.cos(lat * Math.PI / 180)) / cellDeg),
  ];
  const grid = new Map();
  positioned.forEach((placement, index) => {
    const [cx, cy] = cellOf(placement.position);
    const key = `${cx},${cy}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(index);
  });

  const seenPairs = new Set();
  positioned.forEach((a, aIndex) => {
    const [cx, cy] = cellOf(a.position);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = grid.get(`${cx + dx},${cy + dy}`);
        if (!bucket) continue;
        for (const bIndex of bucket) {
          if (bIndex <= aIndex) continue; // each pair checked once, from the lower index
          const pairKey = `${aIndex}-${bIndex}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);

          const b = positioned[bIndex];
          const required = strictestDistance(
            rules.minAircraftSeparationMeters,
            zone.properties?.minAircraftSeparationMeters,
            a.member.minSeparationMeters,
            b.member.minSeparationMeters,
          );
          const actual = haversineMeters(a.position, b.position);
          if (required > 0 && actual + 0.05 < required) {
            addConflict("AIRCRAFT_SEPARATION", "critical", `${a.member.name} and ${b.member.name} are ${actual.toFixed(1)} m apart; ${required.toFixed(1)} m is required.`, [a.member.fleetEntityId ?? a.member.id, b.member.fleetEntityId ?? b.member.id, zone.id], { actualMeters: actual, requiredMeters: required, coordinates: a.position });
          }
        }
      }
    }
  });
}

export function validateFleetConfiguration({
  fleetEntities = [], aircraft = [], zones = [], safetyRules = {},
  geometryMode, enforceBoundaryRules,
} = {}) {
  const rules = normalizeFleetSafetyRules(safetyRules);
  const conflicts = [];
  const bySubjectId = new Map();
  const aircraftEntities = fleetEntities.filter(entity => entity.type === "aircraft");
  const swarmEntities = fleetEntities.filter(entity => entity.type === "swarm");
  const gcsEntities = fleetEntities.filter(entity => entity.type === "gcs");
  const configuredById = new Map(aircraftEntities.map(entity => [entity.id, entity]));
  const swarmByNumericId = new Map(swarmEntities.map(entity => [Number(String(entity.id).split("-").at(-1)), entity]));
  const gcsById = new Map(gcsEntities.map(entity => [entity.id, entity]));
  const startZones = zones.filter(zone => zoneKindOf(zone) === ZONE_KIND.GROUND_START);
  const restrictedZones = zones.filter(zone => zoneKindOf(zone) !== ZONE_KIND.GROUND_START);
  const startZoneById = new Map(startZones.map(zone => [zone.id, zone]));
  const swarmForMember = member => swarmByNumericId.get(Number(member.swarmId));
  const effectiveStartZoneId = member => member.assignedStartZoneId
    ?? swarmForMember(member)?.properties?.assignedStartZoneId
    ?? null;
  const effectiveGcsId = member => member.assignedGcsId
    ?? swarmForMember(member)?.properties?.assignedGcsId
    ?? null;

  const addConflict = (rule, severity, message, subjectIds, detail = {}) => {
    const ids = [...new Set((subjectIds ?? []).filter(id => id != null))];
    const conflict = {
      id: `${rule}:${ids.map(String).sort().join(":")}`,
      rule,
      severity,
      message,
      subjectIds: ids,
      ...detail,
    };
    if (conflicts.some(existing => existing.id === conflict.id)) return;
    conflicts.push(conflict);
    for (const id of ids) {
      const list = bySubjectId.get(id) ?? [];
      list.push(conflict);
      bySubjectId.set(id, list);
    }
  };

  const systemIds = new Map();
  for (const entity of aircraftEntities) {
    // Must check for null/undefined BEFORE the Number() coercion below —
    // Number(null) is 0, and 0 is a valid Number.isInteger() result, so an
    // aircraft with no systemId assigned yet (common in bulk-imported/newly
    // configured fleets — see engine/aircraftImport.js, which allows it)
    // was being treated as if it had a real, conflicting id of 0. Every
    // aircraft without one collided with every other one on that same
    // phantom "0", producing a DUPLICATE_SYSTEM_ID conflict for each pair —
    // confirmed with a 500-aircraft import where none had a systemId yet.
    const rawSystemId = entity.properties?.systemId;
    if (rawSystemId == null) continue;
    const systemId = Number(rawSystemId);
    if (!Number.isInteger(systemId)) continue;
    const previous = systemIds.get(systemId);
    if (previous) {
      addConflict(
        "DUPLICATE_SYSTEM_ID",
        FLEET_CONFLICT_SEVERITY.CRITICAL,
        `MAVLink system id ${systemId} is assigned to more than one aircraft.`,
        [previous.id, entity.id],
      );
    } else {
      systemIds.set(systemId, entity);
    }
  }

  for (const member of aircraft) {
    const subjectId = member.fleetEntityId ?? member.id;
    const assignedGcsId = effectiveGcsId(member);
    const assignedStartZoneId = effectiveStartZoneId(member);
    if (assignedGcsId && !gcsById.has(assignedGcsId)) {
      addConflict("MISSING_GCS", "critical", `${member.name} references a deleted GCS.`, [subjectId, assignedGcsId]);
    }
    if (assignedStartZoneId && !startZoneById.has(assignedStartZoneId)) {
      addConflict("MISSING_START_ZONE", "critical", `${member.name} references a deleted Staging Zone.`, [subjectId, assignedStartZoneId]);
    }
    if (member.swarmId != null && !swarmByNumericId.has(Number(member.swarmId))) {
      addConflict("MISSING_SWARM", "critical", `${member.name} references a deleted swarm.`, [subjectId]);
    }

    // Gated on !member.moving — this whole block validates the OPERATOR'S
    // PRE-FLIGHT PLAN (does this aircraft's configured ground position
    // actually sit inside the staging zone it's assigned to), not a live
    // in-flight concern. assignedStartZoneId is never cleared when an
    // aircraft actually departs (Taxi/Takeoff) — it's a standing "this is
    // where it stages" assignment, not a one-time flag — so without this
    // gate, EVERY aircraft that ever left its staging zone kept re-failing
    // "no planned ground position" / "outside start zone" for as long as it
    // stayed assigned, i.e. forever, showing a stale conflict label right
    // next to an aircraft that had already flown away (reported as "an
    // unexpected label appears near them" after departure). Once an
    // aircraft is actually moving, whether its STATIC configured position
    // was ever inside the zone is moot.
    const zone = member.moving ? null : startZoneById.get(assignedStartZoneId);
    if (zone) {
      const position = aircraftConfiguredPosition(member, configuredById);
      if (!position) {
        addConflict("PLACEMENT_UNVERIFIED", "warning", `${member.name} has no planned ground position in ${zone.properties?.name || zone.id}.`, [subjectId, zone.id]);
      } else if (!drawingPointInPolygon(position, zone.coordinates, geometryMode, enforceBoundaryRules)) {
        addConflict("OUTSIDE_START_ZONE", "critical", `${member.name} is positioned outside ${zone.properties?.name || zone.id}.`, [subjectId, zone.id], { coordinates: position });
      } else {
        const margin = strictestDistance(
          rules.boundarySafetyMarginMeters,
          zone.properties?.boundarySafetyMarginMeters,
          member.boundarySafetyMarginMeters,
        );
        const actual = distanceToBoundaryMeters(position, zone.coordinates);
        if (margin > 0 && actual < margin) {
          addConflict("BOUNDARY_MARGIN", "warning", `${member.name} is ${actual.toFixed(1)} m from the start-zone boundary; ${margin.toFixed(1)} m is required.`, [subjectId, zone.id], { actualMeters: actual, requiredMeters: margin, coordinates: position });
        }
      }
    }

    const gcs = gcsById.get(assignedGcsId);
    const position = aircraftConfiguredPosition(member, configuredById);
    if (gcs && finitePosition(gcs.position) && position) {
      const configuredRange = Number(gcs.properties?.commRangeMeters ?? gcs.properties?.coverageRadiusMeters);
      if (Number.isFinite(configuredRange) && configuredRange > 0) {
        const actual = haversineMeters(gcs.position, position);
        if (actual > configuredRange) {
          addConflict("GCS_RANGE", "critical", `${member.name} is outside ${gcs.properties?.callsign || gcs.properties?.name || gcs.id}'s configured range.`, [subjectId, gcs.id], { actualMeters: actual, requiredMeters: configuredRange, coordinates: position });
        }
      } else {
        addConflict("GCS_RANGE_UNVERIFIED", "warning", `${gcs.properties?.callsign || gcs.properties?.name || gcs.id} has no communication range configured.`, [subjectId, gcs.id]);
      }
    }
  }

  for (const zone of startZones) {
    if (!drawingIsFillableBoundary(zone.coordinates, geometryMode, enforceBoundaryRules)) {
      addConflict("INVALID_START_ZONE", "critical", `${zone.properties?.name || zone.id} has invalid or non-enclosing geometry.`, [zone.id]);
      continue;
    }
    const assigned = aircraft.filter(member => effectiveStartZoneId(member) === zone.id);
    // Number(null) === 0 — a zone/swarm with NO capacity configured (stored
    // as null, meaning "unlimited") would otherwise silently become "limit
    // of zero" and flag every non-empty zone/swarm as over capacity. Reading
    // the raw property (never coerced) keeps null/undefined excluded by
    // Number.isFinite, exactly as "unconfigured = no limit" intends.
    const capacity = zone.properties?.maxAircraftCapacity;
    if (Number.isFinite(capacity) && capacity >= 0 && assigned.length > capacity) {
      addConflict("ZONE_CAPACITY", "critical", `${zone.properties?.name || zone.id} capacity is ${capacity}, but ${assigned.length} aircraft are assigned.`, [zone.id, ...assigned.map(member => member.fleetEntityId ?? member.id)], { actualCount: assigned.length, allowedCount: capacity });
    }
    const assignedSwarms = swarmEntities.filter(swarm => swarm.properties?.assignedStartZoneId === zone.id);
    const swarmCapacity = zone.properties?.maxSwarmCapacity;
    if (Number.isFinite(swarmCapacity) && swarmCapacity >= 0 && assignedSwarms.length > swarmCapacity) {
      addConflict("ZONE_SWARM_CAPACITY", "critical", `${zone.properties?.name || zone.id} swarm capacity is ${swarmCapacity}, but ${assignedSwarms.length} swarms are assigned.`, [zone.id, ...assignedSwarms.map(swarm => swarm.id)], { actualCount: assignedSwarms.length, allowedCount: swarmCapacity });
    }

    const positioned = assigned
      .map(member => ({ member, position: aircraftConfiguredPosition(member, configuredById) }))
      .filter(placement => placement.position);
    pairwiseSeparationConflicts(positioned, rules, zone, addConflict);
  }

  for (let first = 0; first < startZones.length; first += 1) {
    for (let second = first + 1; second < startZones.length; second += 1) {
      const firstZone = startZones[first];
      const secondZone = startZones[second];
      const actual = polygonDistanceMeters(firstZone.coordinates, secondZone.coordinates, geometryMode, enforceBoundaryRules);
      const required = strictestDistance(
        rules.minStartZoneSeparationMeters,
        firstZone.properties?.minZoneSeparationMeters,
        secondZone.properties?.minZoneSeparationMeters,
      );
      if (actual === 0) {
        addConflict("START_ZONE_OVERLAP", "critical", `${firstZone.properties?.name || firstZone.id} overlaps ${secondZone.properties?.name || secondZone.id}.`, [firstZone.id, secondZone.id], { actualMeters: 0, requiredMeters: required });
      } else if (actual < required) {
        addConflict("START_ZONE_SEPARATION", "critical", `${firstZone.properties?.name || firstZone.id} is ${actual.toFixed(1)} m from ${secondZone.properties?.name || secondZone.id}; ${required.toFixed(1)} m is required.`, [firstZone.id, secondZone.id], { actualMeters: actual, requiredMeters: required });
      }
    }
    for (const restricted of restrictedZones) {
      if (!drawingIsFillableBoundary(restricted.coordinates, geometryMode, enforceBoundaryRules)) continue;
      const actual = polygonDistanceMeters(startZones[first].coordinates, restricted.coordinates, geometryMode, enforceBoundaryRules);
      const required = strictestDistance(
        rules.minRestrictedZoneClearanceMeters,
        startZones[first].properties?.restrictedZoneClearanceMeters,
      );
      if (actual === 0) {
        addConflict("START_ZONE_RESTRICTED", "critical", `${startZones[first].properties?.name || startZones[first].id} intersects ${restricted.properties?.name || restricted.id}.`, [startZones[first].id, restricted.id], { actualMeters: 0, requiredMeters: required });
      } else if (actual < required) {
        addConflict("START_ZONE_RESTRICTED_CLEARANCE", "critical", `${startZones[first].properties?.name || startZones[first].id} is ${actual.toFixed(1)} m from ${restricted.properties?.name || restricted.id}; ${required.toFixed(1)} m is required.`, [startZones[first].id, restricted.id], { actualMeters: actual, requiredMeters: required });
      }
    }
  }

  for (let first = 0; first < gcsEntities.length; first += 1) {
    for (let second = first + 1; second < gcsEntities.length; second += 1) {
      const a = gcsEntities[first];
      const b = gcsEntities[second];
      if (!finitePosition(a.position) || !finitePosition(b.position)) continue;
      const required = strictestDistance(
        rules.minGcsSeparationMeters,
        a.properties?.minGcsSeparationMeters,
        b.properties?.minGcsSeparationMeters,
      );
      const actual = haversineMeters(a.position, b.position);
      if (actual < required) {
        addConflict("GCS_SEPARATION", "critical", `${a.properties?.callsign || a.properties?.name || a.id} and ${b.properties?.callsign || b.properties?.name || b.id} are ${actual.toFixed(1)} m apart; ${required.toFixed(1)} m is required.`, [a.id, b.id], { actualMeters: actual, requiredMeters: required, coordinates: a.position });
      }
    }
  }

  if (rules.requireVerifiedTerrain) {
    for (const zone of startZones) {
      if (["UNVERIFIED", "UNAVAILABLE", "ERROR"].includes(zone.properties?.terrainStatus)) {
        addConflict("TERRAIN_UNVERIFIED", "warning", `${zone.properties?.name || zone.id} has no verified terrain elevation data.`, [zone.id]);
      }
    }
  }

  if (rules.requireFullGcsCoverage) {
    for (const zone of startZones) {
      const assignedGcsIds = new Set([
        ...aircraft.filter(member => effectiveStartZoneId(member) === zone.id).map(effectiveGcsId),
        ...swarmEntities.filter(swarm => swarm.properties?.assignedStartZoneId === zone.id).map(swarm => swarm.properties?.assignedGcsId),
      ].filter(Boolean));
      for (const gcsId of assignedGcsIds) {
        const gcs = gcsById.get(gcsId);
        const range = Number(gcs?.properties?.commRangeMeters ?? gcs?.properties?.coverageRadiusMeters);
        if (!gcs || !finitePosition(gcs.position) || !Number.isFinite(range) || range <= 0) continue;
        const farthest = Math.max(...zone.coordinates.map(point => haversineMeters(gcs.position, point)));
        if (farthest > range) {
          addConflict("GCS_ZONE_COVERAGE", "critical", `${gcs.properties?.callsign || gcs.properties?.name || gcs.id} does not cover the full boundary of ${zone.properties?.name || zone.id}.`, [gcs.id, zone.id], { actualMeters: farthest, requiredMeters: range, coordinates: gcs.position });
        }
      }
    }
  }

  for (const swarm of swarmEntities) {
    const numericId = Number(String(swarm.id).split("-").at(-1));
    const members = aircraft.filter(member => Number(member.swarmId) === numericId);
    const leaderId = swarm.properties?.leaderId;
    const backupLeaderId = swarm.properties?.backupLeaderId;
    if (swarm.properties?.assignedGcsId && !gcsById.has(swarm.properties.assignedGcsId)) {
      addConflict("SWARM_MISSING_GCS", "critical", `${swarm.properties?.name || swarm.id} references a deleted GCS.`, [swarm.id, swarm.properties.assignedGcsId]);
    }
    if (swarm.properties?.assignedStartZoneId && !startZoneById.has(swarm.properties.assignedStartZoneId)) {
      addConflict("SWARM_MISSING_START_ZONE", "critical", `${swarm.properties?.name || swarm.id} references a deleted Staging Zone.`, [swarm.id, swarm.properties.assignedStartZoneId]);
    }
    for (const member of members) {
      if (swarm.properties?.assignedStartZoneId && member.assignedStartZoneId
          && member.assignedStartZoneId !== swarm.properties.assignedStartZoneId) {
        addConflict("SWARM_START_ZONE_MISMATCH", "critical", `${member.name} is assigned to a different start zone than ${swarm.properties?.name || swarm.id}.`, [swarm.id, member.fleetEntityId ?? member.id, member.assignedStartZoneId, swarm.properties.assignedStartZoneId]);
      }
      if (swarm.properties?.assignedGcsId && member.assignedGcsId
          && member.assignedGcsId !== swarm.properties.assignedGcsId) {
        addConflict("SWARM_GCS_MISMATCH", "warning", `${member.name} is assigned to a different GCS than ${swarm.properties?.name || swarm.id}.`, [swarm.id, member.fleetEntityId ?? member.id, member.assignedGcsId, swarm.properties.assignedGcsId]);
      }
    }
    if (members.length > 0 && leaderId == null) {
      addConflict("SWARM_LEADER_MISSING", "warning", `${swarm.properties?.name || swarm.id} has no leader assigned.`, [swarm.id]);
    }
    if (leaderId != null && !members.some(member => member.id === leaderId)) {
      addConflict("SWARM_LEADER_INVALID", "critical", `${swarm.properties?.name || swarm.id}'s leader is not a current member.`, [swarm.id, leaderId]);
    }
    if (backupLeaderId != null && !members.some(member => member.id === backupLeaderId)) {
      addConflict("SWARM_BACKUP_INVALID", "critical", `${swarm.properties?.name || swarm.id}'s backup leader is not a current member.`, [swarm.id, backupLeaderId]);
    }
    // Number(null) === 0 — see the identical zone-capacity comment above.
    // A swarm with no configured maxSwarmSize (null = "Unlimited" in
    // SwarmDetailsPanel's own save logic) must never be treated as limit=0.
    const maximum = swarm.properties?.maxSwarmSize;
    if (Number.isFinite(maximum) && maximum >= 0 && members.length > maximum) {
      addConflict("SWARM_CAPACITY", "critical", `${swarm.properties?.name || swarm.id} has ${members.length} members; its limit is ${maximum}.`, [swarm.id, ...members.map(member => member.fleetEntityId ?? member.id)]);
    }
  }

  const severityBySubjectId = {};
  const conflictsBySubjectId = {};
  for (const [id, list] of bySubjectId) {
    conflictsBySubjectId[id] = list;
    severityBySubjectId[id] = worstSeverity(list);
  }

  return {
    conflicts,
    conflictsBySubjectId,
    severityBySubjectId,
    counts: {
      critical: conflicts.filter(conflict => conflict.severity === "critical").length,
      warning: conflicts.filter(conflict => conflict.severity === "warning").length,
      info: conflicts.filter(conflict => conflict.severity === "info").length,
    },
  };
}
