import { FLEET_TRAIL_LAYER_CONFIG } from "../config/index.js";

// engine/fleetTrailBuffer.js
// Per-swarm "whole mission" trail buffer, consumed by components/
// FleetTrailLayer.jsx. Lives here (this app's own src/engine/, not
// Code/proxy) because it's pure per-SWARM logic with no dependency on the
// proxy package's telemetry-reconciliation internals — unlike
// @proxy/backendAdapter/telemetryReconciler.js's per-AIRCRAFT trail ring
// (see that file's TRAIL_MAX_AGE_MS/TRAIL_MAX_DISTANCE_M), which this is
// deliberately separate from: that one is short/dense and expires by real
// time/distance; this one is meant to span the swarm's WHOLE
// flight (start/taxi/takeoff through to the end) and must NEVER drop a point
// due to age — only THIN older points to stay memory-bounded, never discard
// them outright, so "the whole journey" always remains representable even
// after hours of flight.
//
// Design: two tiers, no wall-clock bookkeeping needed at all (unlike the
// per-aircraft ring, this one only ever cares about point COUNT):
//   - `recent`: a fixed-capacity ring (FLEET_TRAIL_RECENT_CAPACITY) holding
//     the newest points at full density — this is what a viewer zoomed in on
//     an active swarm actually sees moving.
//   - `archive`: a plain growable array. Whenever `recent`'s ring is full and
//     a new point pushes the oldest one out, that oldest point is appended
//     here instead of being discarded. Once `archive` reaches
//     FLEET_TRAIL_ARCHIVE_CAP, it is HALVED (every 2nd point kept) rather
//     than trimmed — this doubles the archive's effective point-to-point
//     interval each time it happens, so total memory stays bounded forever
//     while a point from the very start of the mission is still present
///    (just increasingly sparse), satisfying "doesn't disappear unless told
//     to" without needing a single timestamp anywhere in this module.
// Total memory per swarm is therefore capped at
// FLEET_TRAIL_RECENT_CAPACITY + FLEET_TRAIL_ARCHIVE_CAP points, REGARDLESS
// of how long the mission runs — this is a per-SWARM buffer (one per swarm,
// not one per aircraft), so even at hundreds of aircraft across a few dozen
// swarms this stays a small, fixed total.
export const FLEET_TRAIL_RECENT_CAPACITY = FLEET_TRAIL_LAYER_CONFIG.recentCapacity;
export const FLEET_TRAIL_ARCHIVE_CAP = FLEET_TRAIL_LAYER_CONFIG.archiveCap;

export function createFleetTrailBuffer() {
  return {
    recent: { buffer: Array.from({ length: FLEET_TRAIL_RECENT_CAPACITY }), cursor: 0, count: 0 },
    archive: [],
    cachedLinear: null,
  };
}

export function resetFleetTrailBuffer(buffer) {
  buffer.recent = { buffer: Array.from({ length: FLEET_TRAIL_RECENT_CAPACITY }), cursor: 0, count: 0 };
  buffer.archive = [];
  buffer.cachedLinear = null;
}

// point: [lat, lon, ...] — no timestamp needed (see header comment: this
// buffer only ever reasons about point count, never age).
export function pushFleetTrailPoint(buffer, point) {
  const { recent } = buffer;
  if (recent.count === FLEET_TRAIL_RECENT_CAPACITY) {
    // Ring is full — the point about to be overwritten (the current oldest,
    // sitting right at the write cursor) is archived, not discarded.
    buffer.archive.push(recent.buffer[recent.cursor]);
    if (buffer.archive.length > FLEET_TRAIL_ARCHIVE_CAP) {
      // Halve: keep every 2nd point. This is the ONLY place archive density
      // decreases — it happens O(log total-pushes) times over a mission's
      // life, not on every push, so the amortized cost per push stays O(1).
      const halved = Array.from({ length: Math.ceil(buffer.archive.length / 2) });
      for (let i = 0; i < halved.length; i++) halved[i] = buffer.archive[i * 2];
      buffer.archive = halved;
    }
  } else {
    recent.count++;
  }
  recent.buffer[recent.cursor] = point;
  recent.cursor = (recent.cursor + 1) % FLEET_TRAIL_RECENT_CAPACITY;
  buffer.cachedLinear = null;
}

// Flattens to a single oldest->newest array: sparse archive first (the
// mission's older history, thinned but never gone), then the dense recent
// ring — the same "materialize on read, memoize until next push" idiom as
// telemetryReconciler.js's per-aircraft trail (reads happen far less often
// than the ~20Hz WS push rate, see that file's own comment on this).
export function materializeFleetTrail(buffer) {
  if (buffer.cachedLinear) return buffer.cachedLinear;
  const { recent, archive } = buffer;
  const { buffer: ring, cursor, count } = recent;
  const start = count < FLEET_TRAIL_RECENT_CAPACITY ? 0 : cursor;
  const linear = Array.from({ length: archive.length + count });
  for (let i = 0; i < archive.length; i++) linear[i] = archive[i];
  for (let i = 0; i < count; i++) linear[archive.length + i] = ring[(start + i) % FLEET_TRAIL_RECENT_CAPACITY];
  buffer.cachedLinear = linear;
  return linear;
}
