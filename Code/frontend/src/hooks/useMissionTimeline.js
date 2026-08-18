import { useEffect, useMemo, useRef, useState } from "react";
import { loadMissionHistory, scheduleMissionHistorySave } from "../services/missionHistoryStorage.js";
import { HISTORY_CONFIG, MISSION_TIMELINE_MEMORY_LIMITS } from "../config/index.js";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

const SAMPLE_INTERVAL_MS = HISTORY_CONFIG.sampleIntervalMs;
const MAX_SNAPSHOTS_PER_MISSION = HISTORY_CONFIG.maxSnapshotsPerMission;
export const MAX_AIRCRAFT_SAMPLES_PER_RECORD = MISSION_TIMELINE_MEMORY_LIMITS.maxAircraftSamplesPerRecord;
export const MAX_TOTAL_AIRCRAFT_SAMPLES = MISSION_TIMELINE_MEMORY_LIMITS.maxTotalAircraftSamples;
export const MAX_TOTAL_RECORD_EVENTS = MISSION_TIMELINE_MEMORY_LIMITS.maxTotalRecordEvents;
const MAX_EVENTS = HISTORY_CONFIG.maxEvents;
export const MAX_IN_MEMORY_RECORDS = MISSION_TIMELINE_MEMORY_LIMITS.maxInMemoryRecords;
// MissionHistoryPanel only ever renders the newest 80 events per record
// (visibleEvents.slice(0, 80)) - unlike record.snapshots (bounded by
// trimSnapshots below), record.events had no cap and grew for the entire
// lifetime of a still-ACTIVE record, eventually large enough to blow the
// IndexedDB put()'s structured-clone limit (DataCloneError: ...out of memory).
// Scaled by aircraft count (same reasoning as snapshotLimit below) - a bulk
// dispatch to an N-aircraft swarm can burst ~4 events/aircraft (issued,
// acknowledged, up to two status flips), so a flat cap would let one or two
// bulk reroutes on a large swarm evict almost an entire mission's history.
// Event objects have no embedded arrays (unlike snapshots), so even the
// upper bound here is only a couple MB per record.
const BASE_EVENTS_PER_RECORD = HISTORY_CONFIG.baseEventsPerRecord;
const EVENTS_PER_AIRCRAFT = HISTORY_CONFIG.eventsPerAircraft;
const MAX_EVENTS_PER_RECORD = HISTORY_CONFIG.maxEventsPerRecord;
const logger = createConsoleLogger("frontend", "mission_timeline");
// record.commands (real backend command history, bkz. state.py#
// record_command) is merged in by id rather than overwritten each poll —
// telemetry-extra only ever embeds the mission's LATEST ~10 (bkz.
// routes.py#api_telemetry_extra), and if this record's underlying
// mission_id is ever reassigned (a live redirect keeping the same
// localKey/record but pointing at a brand-new SwarmEngine), overwriting
// would silently drop the previous mission_id's already-seen commands.
// Bounded like every other unbounded-risk list in this file.
const MAX_COMMANDS_PER_RECORD = HISTORY_CONFIG.maxCommandsPerRecord;

function mergeCommands(record, incoming) {
  if (!incoming?.length) return false;
  if (!record.commands) record.commands = [];
  const byId = new Map(record.commands.map(command => [command.id, command]));
  let changed = false;
  for (const command of incoming) {
    const existing = byId.get(command.id);
    if (!existing) {
      record.commands.push(command);
      byId.set(command.id, command);
      changed = true;
    } else if (existing.status !== command.status || existing.completed_at !== command.completed_at) {
      Object.assign(existing, command);
      changed = true;
    }
  }
  if (record.commands.length > MAX_COMMANDS_PER_RECORD) {
    record.commands.splice(0, record.commands.length - MAX_COMMANDS_PER_RECORD);
  }
  return changed;
}

function eventLimit(aircraftCount) {
  return Math.min(MAX_EVENTS_PER_RECORD, BASE_EVENTS_PER_RECORD + EVENTS_PER_AIRCRAFT * Math.max(1, aircraftCount));
}
// seenAlertsRef/seenOperationalEventsRef dedup keys otherwise grow for the
// entire lifetime of a session with no eviction — unlike every other cache
// in this codebase (engine/swarmColors.js, AircraftLayer.jsx's swarm-color
// cache, engine/airportData.js's tile cache all bound themselves the same
// way). A Set preserves insertion order, so the oldest key is always
// `.keys().next().value`, same eviction trick those Maps already use.
const MAX_SEEN_KEYS = HISTORY_CONFIG.maxSeenKeys;

function addBounded(set, key) {
  if (set.has(key)) return;
  if (set.size >= MAX_SEEN_KEYS) set.delete(set.keys().next().value);
  set.add(key);
}

function sampleIntervalMs(aircraftCount) {
  return SAMPLE_INTERVAL_MS * Math.max(1, Math.ceil(Math.max(1, aircraftCount) / 100));
}

function snapshotLimit(aircraftCount) {
  return Math.max(1, Math.min(
    MAX_SNAPSHOTS_PER_MISSION,
    Math.floor(MAX_AIRCRAFT_SAMPLES_PER_RECORD / Math.max(1, aircraftCount)),
  ));
}

function trimSnapshots(record, aircraftCount) {
  const limit = snapshotLimit(aircraftCount);
  if (record.snapshots.length > limit) record.snapshots.splice(0, record.snapshots.length - limit);
}

function pushRecordEvent(record, event) {
  record.events.push(event);
  const limit = eventLimit(record.aircraftIds.length);
  if (record.events.length > limit) {
    record.events.splice(0, record.events.length - limit);
  }
}

function pruneRecordMaps(records, runtimes, maximumRecords = MAX_IN_MEMORY_RECORDS) {
  const terminal = [...records.values()]
    .filter(record => !["ACTIVE", "PAUSED"].includes(record.status))
    .sort((left, right) => Number(left.startedAt) - Number(right.startedAt));
  while (records.size > maximumRecords && terminal.length > 0) {
    const removed = terminal.shift();
    records.delete(removed.key);
    runtimes.delete(removed.key);
  }
  trimAggregateArrayBudget(records, "snapshots", MAX_TOTAL_AIRCRAFT_SAMPLES, snapshot =>
    Array.isArray(snapshot.aircraft) ? snapshot.aircraft.length : 0);
  trimAggregateArrayBudget(records, "events", MAX_TOTAL_RECORD_EVENTS, () => 1);
}

function trimAggregateArrayBudget(records, field, maximum, weight) {
  let total = 0;
  for (const record of records.values()) {
    total += (record[field] ?? []).reduce((sum, entry) => sum + weight(entry), 0);
  }
  if (total <= maximum) return;
  const ordered = [...records.values()]
    .filter(record => record[field]?.length)
    .sort((left, right) => Number(left[field][0]?.timestamp ?? 0) - Number(right[field][0]?.timestamp ?? 0));
  for (const record of ordered) {
    const entries = record[field];
    while (entries.length > 1 && total > maximum) {
      const batchSize = Math.min(entries.length - 1, Math.max(1, Math.ceil((total - maximum) / Math.max(1, weight(entries[0])))));
      const removed = entries.splice(0, batchSize);
      total -= removed.reduce((sum, entry) => sum + weight(entry), 0);
    }
    if (total <= maximum) return;
  }
}

function distanceKm(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return 0;
  const lat1 = a[0] * Math.PI / 180;
  const lat2 = b[0] * Math.PI / 180;
  const dLat = lat2 - lat1;
  const dLon = (b[1] - a[1]) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function missionKey(source, missionId, sessionId) {
  return `${source}:${missionId}:${sessionId}`;
}

function optionalNumber(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function createSessionId() {
  return globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.round(globalThis.performance?.timeOrigin ?? 0).toString(36)}`;
}

function aircraftStatus(ac) {
  if (ac.geofenceAlert) return "GEOFENCE BREACH";
  if (ac.collisionAlert) return "COLLISION RISK";
  if (ac.rtb) return "RTB";
  if (ac.moving) return ac.currentTask || "EN ROUTE";
  return ac.currentTask || "IDLE";
}

function operationalEventMessage(event) {
  if (event.message) return event.message;
  const aircraft = event.aircraftId != null ? `UNIT-${event.aircraftId}` : "System";
  switch (event.type) {
    case "MISSION_UPLOAD_REQUESTED": return `${aircraft} mission upload requested`;
    case "MISSION_CURRENT_WAYPOINT_CHANGED": return `${aircraft} active waypoint changed to ${event.newValue}`;
    case "WAYPOINT_REACHED": return `${aircraft} reached waypoint ${event.waypointId ?? event.waypointSequence}`;
    case "MISSION_COMPLETED": return `${aircraft} mission completed`;
    case "COMMAND_ISSUED": return `${aircraft} command issued`;
    case "COMMAND_ACKNOWLEDGED": return `${aircraft} command acknowledged`;
    case "COMMAND_REJECTED": return `${aircraft} command rejected`;
    case "COMMAND_TIMEOUT": return `${aircraft} command timed out`;
    case "ROUTE_DEVIATION": return `${aircraft} route deviation detected`;
    case "ROUTE_RECOVERED": return `${aircraft} returned within route tolerance`;
    case "AIRCRAFT_STALE": return `${aircraft} telemetry became stale`;
    case "AIRCRAFT_RECOVERED": return `${aircraft} telemetry recovered`;
    default: return `${aircraft}: ${String(event.type || "operational event").replaceAll("_", " ").toLowerCase()}`;
  }
}

function operationalEventLevel(event) {
  if (event.level || event.severity) return event.level || event.severity;
  if (/REJECTED|TIMEOUT|FAILED|DEVIATION|STALE|REMOVED/.test(event.type || "")) return "warning";
  return "info";
}

function groupSnapshots(aircraft) {
  const groups = new Map();
  for (const member of aircraft) {
    const id = member.swarmId == null ? "UNASSIGNED" : String(member.swarmId);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(member);
  }
  return [...groups.entries()].map(([id, members]) => ({
    id,
    aircraftIds: members.map(member => member.id),
    progress: members.reduce((sum, member) => sum + member.progress, 0) / members.length,
  }));
}

export function useMissionTimeline({ aircraft = [], missions = [], alertLogRef, operationalEventsRef, source = "MAVLINK" }) {
  const recordsRef = useRef(new Map());
  const runtimeRef = useRef(new Map());
  const eventsRef = useRef([]);
  const seenAlertsRef = useRef(new Set());
  const seenOperationalEventsRef = useRef(new Set());
  const previousAircraftStateRef = useRef(new Map());
  const tripByAircraftRef = useRef(new Map());
  const tripCounterRef = useRef(0);
  const sessionIdRef = useRef(createSessionId());
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadMissionHistory().then(records => {
      if (cancelled) return;
      const recoveredAt = Date.now();
      for (const storedRecord of records) {
        if (!storedRecord?.key || recordsRef.current.has(storedRecord.key)) continue;
        const record = { ...storedRecord, snapshots: storedRecord.snapshots ?? [], events: storedRecord.events ?? [] };
        if (record.status === "ACTIVE" || record.status === "PAUSED") {
          record.status = "INTERRUPTED";
          record.completedAt = recoveredAt;
          pushRecordEvent(record, {
            type: "SESSION_INTERRUPTED",
            timestamp: recoveredAt,
            message: `${record.recordType}-${record.missionId} was interrupted by a console restart`,
          });
        }
        recordsRef.current.set(record.key, record);
      }
      pruneRecordMaps(recordsRef.current, runtimeRef.current);
      if (records.length > 0) {
        scheduleMissionHistorySave([...recordsRef.current.values()]);
        setVersion(value => value + 1);
      }
    }).catch(error => logger.warning(
      "history_restore.failed",
      "Mission history could not be restored from browser storage.",
      { error },
    ));
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const now = Date.now();
    const aircraftById = new Map(aircraft.map(member => [member.id, member]));
    const activeMissionAircraftIds = new Set(
      missions.filter(mission => mission.status === "ACTIVE").flatMap(mission => mission.aircraftIds),
    );
    const seenMissionKeys = new Set();
    let changed = false;

    const pushEvent = event => {
      eventsRef.current.push({ id: `${now}-${eventsRef.current.length}`, timestamp: now, source, ...event });
      if (eventsRef.current.length > MAX_EVENTS) eventsRef.current.splice(0, eventsRef.current.length - MAX_EVENTS);
      changed = true;
    };

    for (const mission of missions) {
      const key = missionKey(source, mission.id, sessionIdRef.current);
      seenMissionKeys.add(key);
      let record = recordsRef.current.get(key);
      let runtime = runtimeRef.current.get(key);
      const members = mission.aircraftIds.map(id => aircraftById.get(id)).filter(Boolean);

      if (!record) {
        pruneRecordMaps(
          recordsRef.current,
          runtimeRef.current,
          MAX_IN_MEMORY_RECORDS - 1,
        );
        if (recordsRef.current.size >= MAX_IN_MEMORY_RECORDS) continue;
        record = {
          key,
          recordType: "MISSION",
          missionId: mission.id,
          source,
          status: mission.status,
          target: mission.target,
          aircraftIds: [...mission.aircraftIds],
          startedAt: now,
          completedAt: mission.status === "DONE" ? now : null,
          snapshots: [],
          events: [],
          commands: [],
        };
        runtime = {
          lastSampleAt: 0,
          initialDistances: new Map(members.map(member => [member.id, distanceKm(member.currentCoords, mission.target)])),
          maxProgress: new Map(),
          previousStatus: mission.status,
          previousProgressBucket: -1,
        };
        recordsRef.current.set(key, record);
        runtimeRef.current.set(key, runtime);
        const event = { type: "MISSION_STARTED", missionKey: key, missionId: mission.id, message: `MISSION-${mission.id} started` };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
      }

      if (mergeCommands(record, mission.commands)) changed = true;
      if (record.status === "DONE" && mission.status === "DONE") continue;

      const shouldSample = now - runtime.lastSampleAt >= sampleIntervalMs(members.length)
        || (mission.status === "DONE" && record.status !== "DONE");
      if (shouldSample && members.length) {
        const memberSnapshots = members.map(member => {
          const initialDistance = runtime.initialDistances.get(member.id) ?? distanceKm(member.currentCoords, mission.target);
          const currentDistance = distanceKm(member.currentCoords, mission.target);
          const rawProgress = initialDistance > 0 ? 1 - currentDistance / initialDistance : mission.progress;
          const previousProgress = runtime.maxProgress.get(member.id) ?? 0;
          const progress = mission.status === "DONE" ? 1 : Math.max(previousProgress, Math.min(1, Math.max(0, rawProgress || 0)));
          runtime.maxProgress.set(member.id, progress);
          return {
            id: member.id,
            name: member.name,
            swarmId: member.swarmId ?? null,
            coordinates: [...member.currentCoords],
            altitudeMslFt: optionalNumber(member.altitudeMslFt ?? member.altitude),
            altitudeDatum: "EGM96_MSL",
            altitudeSource: member.telemetryProtocol || source,
            headingDeg: optionalNumber(member.heading),
            task: member.currentTask || "IDLE",
            status: aircraftStatus(member),
            progress,
          };
        });
        const snapshot = {
          timestamp: now,
          missionProgress: mission.status === "DONE" ? 1 : Number(mission.progress) || 0,
          groups: groupSnapshots(memberSnapshots),
          aircraft: memberSnapshots,
        };
        record.snapshots.push(snapshot);
        trimSnapshots(record, members.length);
        runtime.lastSampleAt = now;
        changed = true;

        const progressBucket = Math.floor(snapshot.missionProgress * 20);
        if (progressBucket > runtime.previousProgressBucket) {
          runtime.previousProgressBucket = progressBucket;
          const event = {
            type: "MISSION_PROGRESS",
            missionKey: key,
            missionId: mission.id,
            progress: snapshot.missionProgress,
            message: `MISSION-${mission.id} reached ${Math.round(snapshot.missionProgress * 100)}%`,
          };
          pushRecordEvent(record, { ...event, timestamp: now });
          pushEvent(event);
        }
      }

      if (mission.status !== record.status) {
        runtime.previousStatus = mission.status;
        record.status = mission.status;
        if (mission.status === "DONE") record.completedAt = now;
        const event = {
          type: mission.status === "DONE" ? "MISSION_COMPLETED" : "MISSION_STATUS",
          missionKey: key,
          missionId: mission.id,
          message: mission.status === "DONE" ? `MISSION-${mission.id} completed` : `MISSION-${mission.id}: ${mission.status}`,
        };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
        if (mission.status === "DONE") runtimeRef.current.delete(key);
      }
    }

    for (const record of recordsRef.current.values()) {
      if (record.recordType !== "MISSION" || record.status !== "ACTIVE") continue;
      if (record.source !== source) {
        record.status = "PAUSED";
        const event = { type: "MISSION_PAUSED", missionKey: record.key, missionId: record.missionId, message: `MISSION-${record.missionId} recording paused` };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
      } else if (!seenMissionKeys.has(record.key)) {
        record.status = "INTERRUPTED";
        record.completedAt = now;
        const event = { type: "MISSION_INTERRUPTED", missionKey: record.key, missionId: record.missionId, message: `MISSION-${record.missionId} recording interrupted` };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
        runtimeRef.current.delete(record.key);
      }
    }

    for (const member of aircraft) {
      const ownerKey = `${source}:${member.id}`;
      let key = tripByAircraftRef.current.get(ownerKey);
      let record = key ? recordsRef.current.get(key) : null;
      let runtime = key ? runtimeRef.current.get(key) : null;
      const shouldRecordTrip = member.moving && !activeMissionAircraftIds.has(member.id);

      if (shouldRecordTrip && !record) {
        pruneRecordMaps(
          recordsRef.current,
          runtimeRef.current,
          MAX_IN_MEMORY_RECORDS - 1,
        );
        if (recordsRef.current.size >= MAX_IN_MEMORY_RECORDS) continue;
        const tripId = ++tripCounterRef.current;
        key = `${source}:TRIP:${tripId}:${sessionIdRef.current}`;
        const target = member.waypoints?.at(-1) ?? member.targetCoords ?? member.currentCoords;
        record = {
          key,
          recordType: "TRIP",
          missionId: tripId,
          source,
          status: "ACTIVE",
          target: [...target],
          aircraftIds: [member.id],
          startedAt: now,
          completedAt: null,
          snapshots: [],
          events: [],
        };
        runtime = {
          lastSampleAt: 0,
          initialDistances: new Map([[member.id, distanceKm(member.currentCoords, target)]]),
          maxProgress: new Map(),
          previousStatus: "ACTIVE",
          previousProgressBucket: -1,
        };
        recordsRef.current.set(key, record);
        runtimeRef.current.set(key, runtime);
        tripByAircraftRef.current.set(ownerKey, key);
        const event = { type: "TRIP_STARTED", missionKey: key, aircraftId: member.id, message: `${member.name} trip started` };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
      }

      if (shouldRecordTrip && record?.status === "PAUSED") {
        record.status = "ACTIVE";
        const event = { type: "TRIP_RESUMED", missionKey: key, aircraftId: member.id, message: `${member.name} trip recording resumed` };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
      }

      if (shouldRecordTrip && record && now - runtime.lastSampleAt >= SAMPLE_INTERVAL_MS) {
        const initialDistance = runtime.initialDistances.get(member.id) || 0;
        const currentDistance = distanceKm(member.currentCoords, record.target);
        const rawProgress = initialDistance > 0 ? 1 - currentDistance / initialDistance : 0;
        const progress = Math.max(runtime.maxProgress.get(member.id) ?? 0, Math.min(1, Math.max(0, rawProgress)));
        runtime.maxProgress.set(member.id, progress);
        const memberSnapshot = {
          id: member.id,
          name: member.name,
          swarmId: member.swarmId ?? null,
          coordinates: [...member.currentCoords],
          altitudeMslFt: optionalNumber(member.altitudeMslFt ?? member.altitude),
          altitudeDatum: "EGM96_MSL",
          altitudeSource: member.telemetryProtocol || source,
          headingDeg: optionalNumber(member.heading),
          task: member.currentTask || "IDLE",
          status: aircraftStatus(member),
          progress,
        };
        record.snapshots.push({
          timestamp: now,
          missionProgress: progress,
          groups: groupSnapshots([memberSnapshot]),
          aircraft: [memberSnapshot],
        });
        trimSnapshots(record, 1);
        runtime.lastSampleAt = now;
        changed = true;
      }

      if (!shouldRecordTrip && record?.status === "ACTIVE") {
        record.status = "DONE";
        record.completedAt = now;
        const finalSnapshot = record.snapshots.at(-1);
        if (finalSnapshot) {
          finalSnapshot.missionProgress = 1;
          finalSnapshot.groups.forEach(group => { group.progress = 1; });
          finalSnapshot.aircraft.forEach(snapshot => { snapshot.progress = 1; });
        }
        const event = { type: "TRIP_COMPLETED", missionKey: key, aircraftId: member.id, message: `${member.name} trip completed` };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
        tripByAircraftRef.current.delete(ownerKey);
        runtimeRef.current.delete(key);
      }
    }

    for (const [ownerKey, key] of tripByAircraftRef.current) {
      const [ownerSource, aircraftId] = ownerKey.split(":");
      const record = recordsRef.current.get(key);
      if (!record || record.status !== "ACTIVE") continue;
      if (ownerSource !== source) {
        record.status = "PAUSED";
        const event = { type: "TRIP_PAUSED", missionKey: key, aircraftId: Number(aircraftId), message: `${record.recordType}-${record.missionId} recording paused` };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
      } else if (!aircraftById.has(Number(aircraftId))) {
        record.status = "INTERRUPTED";
        record.completedAt = now;
        tripByAircraftRef.current.delete(ownerKey);
        const event = { type: "TRIP_INTERRUPTED", missionKey: key, aircraftId: Number(aircraftId), message: `TRIP-${record.missionId} recording interrupted` };
        pushRecordEvent(record, { ...event, timestamp: now });
        pushEvent(event);
        runtimeRef.current.delete(key);
      }
    }

    for (const member of aircraft) {
      const nextStatus = aircraftStatus(member);
      const previous = previousAircraftStateRef.current.get(member.id);
      if (previous && previous.status !== nextStatus) {
        const event = {
          type: "AIRCRAFT_STATUS",
          aircraftId: member.id,
          groupId: member.swarmId ?? null,
          message: `${member.name}: ${previous.status} -> ${nextStatus}`,
        };
        for (const record of recordsRef.current.values()) {
          if (record.status === "ACTIVE" && record.aircraftIds.includes(member.id)) {
            pushRecordEvent(record, { ...event, timestamp: now });
          }
        }
        pushEvent(event);
      }
      previousAircraftStateRef.current.set(member.id, { status: nextStatus, groupId: member.swarmId ?? null });
    }

    // previousAircraftStateRef only ever grew via .set() above, for every
    // distinct aircraft id ever seen across the whole session — with ids
    // allocated up to MAX_TRACKED_AIRCRAFT and real fleet churn (missions
    // ending/redirecting spawning new ids), that's an unbounded leak, unlike
    // this file's own seenAlertsRef/seenOperationalEventsRef (see
    // addBounded's comment). A FIFO cap isn't the right fix here though — an
    // entry for an id no longer in `aircraft` will NEVER be read again (its
    // whole purpose is comparing THIS tick's status to the SAME id's status
    // next tick), so prune it outright using aircraftById, already built
    // above from this tick's real aircraft set.
    for (const id of Array.from(previousAircraftStateRef.current.keys())) {
      if (!aircraftById.has(id)) previousAircraftStateRef.current.delete(id);
    }

    for (const operationalEvent of operationalEventsRef?.current ?? []) {
      const eventId = operationalEvent.id
        ?? `${operationalEvent.type}:${operationalEvent.receivedAt ?? operationalEvent.timestamp}:${operationalEvent.aircraftId ?? ""}`;
      if (seenOperationalEventsRef.current.has(eventId)) continue;
      addBounded(seenOperationalEventsRef.current, eventId);
      const normalizedEvent = {
        ...operationalEvent,
        id: eventId,
        timestamp: operationalEvent.receivedAt ?? operationalEvent.timestamp ?? now,
        source: operationalEvent.source ?? source,
        level: operationalEventLevel(operationalEvent),
        message: operationalEventMessage(operationalEvent),
      };
      const matchingRecords = [...recordsRef.current.values()].filter(record =>
        (operationalEvent.missionId != null && record.missionId === operationalEvent.missionId)
        || (operationalEvent.aircraftId != null && record.aircraftIds.includes(operationalEvent.aircraftId) && record.status === "ACTIVE"));
      for (const record of matchingRecords) {
        if (!record.events.some(event => event.id === eventId)) pushRecordEvent(record, normalizedEvent);
      }
      pushEvent(normalizedEvent);
    }

    for (const alert of alertLogRef?.current ?? []) {
      const key = `${alert.timestamp ?? alert.time ?? ""}|${alert.msg ?? alert.message ?? alert.text ?? ""}|${alert.type ?? alert.level ?? ""}`;
      if (seenAlertsRef.current.has(key)) continue;
      addBounded(seenAlertsRef.current, key);
      pushEvent({
        type: "SYSTEM_ALERT",
        level: alert.type || alert.level || alert.severity || "info",
        message: alert.msg || alert.message || alert.text || "System alert",
      });
    }

    if (changed) {
      pruneRecordMaps(recordsRef.current, runtimeRef.current);
      setVersion(value => value + 1);
      scheduleMissionHistorySave([...recordsRef.current.values()]);
    }
  }, [aircraft, missions, alertLogRef, operationalEventsRef, source]);

  return useMemo(() => ({
    records: [...recordsRef.current.values()].sort((a, b) => b.startedAt - a.startedAt),
    events: [...eventsRef.current].reverse(),
    version,
  }), [version]);
}
