// Week 1 stand-in for the Week 3 WebSocket telemetry feed (PRD §11.2/§13
// Week 3). Produces a sample five-plus-UAV flight across two swarm groups so
// multi-group coloring/density can actually be demonstrated (Issue #26), and
// steps their positions each tick so the map isn't static.
//
// Shape matches the PRD's eventual telemetry fields (TEL-004): UAV ID, Swarm
// ID, lat, lon, alt, heading, speed — so swapping this generator for a real
// WebSocket parser in Week 3 does not change anything downstream of it.
//
// Week 2 additions (Issues #28-#30): fuel/wind/home-reference/center-of-
// gravity/alarms/faults are all simulated values with no real source — see
// Docs/week02/phase-a-plan.md §4 for the specific assumptions behind each
// (burn rate, wind model, CG, alert thresholds). None of this is presented
// as live or verified data anywhere in the UI.
import { formationOffset, computeFormationTargetPosition } from "./formations.js";
import { evaluateAlerts } from "./alarms.js";
import { haversineMeters } from "./geometry.js";

export const TASK_TYPES = [
  { id: "IDLE", label: "Standing by" },
  { id: "TAXI", label: "Taxi" },
  { id: "CRUISE", label: "Cruise" },
  { id: "LOITER", label: "Loiter" },
  { id: "RTB", label: "Return to base" },
];

const SWARM_DEFS = [
  { swarmId: 1, name: "Alpha", center: [39.92, 32.85], count: 3, radiusM: 1800, speed: 32 },
  { swarmId: 2, name: "Bravo", center: [39.95, 32.9], count: 2, radiusM: 1200, speed: 26 },
];

export const SWARM_META = Object.fromEntries(SWARM_DEFS.map((s) => [s.swarmId, { name: s.name }]));

// Week 2 (Issue #29): a single ambient wind condition shared by every UAV —
// the original project notes describe wind as one condition ("wind direction
// in degrees and wind strength"), not a per-vehicle sensor reading. Drifts
// slowly via a bounded random-walk (stepWind, called once per tick) rather
// than being re-randomized on every render, so it reads as a stable
// simulated condition instead of noise. Every UAV object holds a reference
// to this same object (see createInitialFleet) so it flows through the
// existing throttled-snapshot pipeline with no extra plumbing.
export const globalWind = { directionDeg: 250, speedMps: 6 };

function stepWind(dtSeconds) {
  globalWind.directionDeg = (globalWind.directionDeg + (Math.sin(Date.now() / 9000) * 4) * dtSeconds + 360) % 360;
  globalWind.speedMps = Math.max(0, globalWind.speedMps + Math.sin(Date.now() / 13000) * 0.05 * dtSeconds);
}

function metersToDegLat(m) {
  return m / 111320;
}
function metersToDegLng(m, atLat) {
  return m / (111320 * Math.cos((atLat * Math.PI) / 180));
}

export function createInitialFleet() {
  const uavs = [];
  let tailNo = 1;
  for (const swarm of SWARM_DEFS) {
    for (let i = 0; i < swarm.count; i++) {
      const angle0 = (360 / swarm.count) * i;
      // Deterministic (not random) per-UAV spread for burn rate / center of
      // gravity — varies by tail number so UAVs are visibly distinguishable
      // in the telemetry panel, without introducing non-reproducible values.
      uavs.push({
        id: `uav-${tailNo}`,
        tail: `UAV ${String(tailNo).padStart(2, "0")}`,
        swarmId: swarm.swarmId,
        angle: angle0,
        angularSpeedDegPerSec: swarm.speed / (swarm.radiusM / 60),
        center: swarm.center,
        radiusM: swarm.radiusM,
        lat: swarm.center[0],
        lon: swarm.center[1],
        alt: 900 + i * 40,
        heading: 0,
        speed: swarm.speed,
        currentTask: "CRUISE",
        // Week 2 (Issue #29) — all simulated, see Docs/week02/phase-a-plan.md §4.
        fuel: {
          remainingPct: 92 - i * 3,
          capacityUnit: "percent",
          burnRatePerHourPct: 6 + ((tailNo * 37) % 5),
        },
        homeReference: swarm.center,
        centerOfGravity: {
          longitudinalPct: ((tailNo * 53) % 21) - 10,
          lateralPct: ((tailNo * 29) % 21) - 10,
        },
        assignedTargetId: null,
        wind: globalWind,
        alarms: [],
        faults: [],
        lastUpdatedAt: Date.now(),
      });
      tailNo += 1;
    }
  }
  return uavs;
}

// Pure step function — advances every UAV's position around its swarm's
// center, applies fuel burn/wind/alert evaluation (Week 2), and — for any
// swarm with an active formation command — repositions its followers
// relative to the leader (see engine/formations.js). Kept outside React
// entirely (PRD TEL-001/TEL-002/§11.3).
//
// `formations` is a Map<swarmId, { type, leaderId }>, owned by the caller
// (see hooks/useSimulation.js's formationsRef) so App.jsx can command a
// formation without this function needing any React dependency.
//
// Followers close the gap to their target at a bounded real-world speed
// rather than a percentage-of-remaining-distance blend. A percentage blend
// (`lat += (target - lat) * min(1, dt * rate)`) looks smooth at a steady
// 30Hz tick, but a single large `dt` — a backgrounded/throttled browser tab
// is enough to trigger one, confirmed while live-testing this feature —
// pushes the blend factor to 1 and snaps the follower straight to the
// target in one frame: a genuine teleport, the exact thing this is meant to
// prevent. Capping the per-tick step to a maximum meters/second guarantees
// bounded motion regardless of how large dt gets.
const FORMATION_CLOSING_SPEED_MPS = 80; // comfortably faster than any swarm's cruise speed (26-32 m/s) so followers can still catch up to a moving formation slot

export function stepFleet(uavs, dtSeconds, formations = new Map()) {
  const now = Date.now();
  stepWind(dtSeconds);

  // Determine this tick's formation followers up front. A follower's
  // position is owned entirely by the formation pass below — it must NOT
  // also get the natural-orbit assignment in the loop that follows,
  // otherwise that unconditional `ac.lat = nextLat` would overwrite (throw
  // away) every tick's formation catch-up progress before it can
  // accumulate, permanently trapping the follower at its natural-orbit
  // distance from the leader no matter how many ticks pass. (Caught live
  // while testing: distance-to-leader sat flat instead of closing.)
  const followerIds = new Set();
  if (formations && formations.size > 0) {
    for (const [swarmId, formation] of formations) {
      if (!formation || !formation.type) continue;
      const members = uavs.filter((ac) => ac.swarmId === swarmId);
      if (members.length < 2) continue;
      const leaderId = members.some((m) => m.id === formation.leaderId) ? formation.leaderId : members[0].id;
      members.forEach((ac) => {
        if (ac.id !== leaderId) followerIds.add(ac.id);
      });
    }
  }

  for (const ac of uavs) {
    if (!followerIds.has(ac.id)) {
      ac.angle = (ac.angle + ac.angularSpeedDegPerSec * dtSeconds) % 360;
      const rad = (ac.angle * Math.PI) / 180;
      const dLat = metersToDegLat(ac.radiusM * Math.cos(rad));
      const dLng = metersToDegLng(ac.radiusM * Math.sin(rad), ac.center[0]);
      const nextLat = ac.center[0] + dLat;
      const nextLon = ac.center[1] + dLng;
      const dy = nextLat - ac.lat;
      const dx = nextLon - ac.lon;
      if (dx !== 0 || dy !== 0) {
        ac.heading = (Math.atan2(dx, dy) * 180) / Math.PI;
        if (ac.heading < 0) ac.heading += 360;
      }
      ac.lat = nextLat;
      ac.lon = nextLon;
    }

    ac.fuel.remainingPct = Math.max(0, ac.fuel.remainingPct - (ac.fuel.burnRatePerHourPct * dtSeconds) / 3600);
    ac.lastUpdatedAt = now;
  }

  // Formation followers: the leader's position above is always the source
  // of truth (untouched here) — only followers get eased toward a
  // leader-relative offset, so a formation command never stops or snaps
  // anything.
  if (formations && formations.size > 0) {
    const byId = new Map(uavs.map((ac) => [ac.id, ac]));
    for (const [swarmId, formation] of formations) {
      if (!formation || !formation.type) continue;
      const members = uavs.filter((ac) => ac.swarmId === swarmId);
      if (members.length < 2) continue;
      const leader = byId.get(formation.leaderId) ?? members[0];
      const followers = members.filter((ac) => ac.id !== leader.id);
      const maxStepM = FORMATION_CLOSING_SPEED_MPS * dtSeconds;
      followers.forEach((ac, idx) => {
        const { alongM, acrossM } = formationOffset(formation.type, idx + 1);
        const target = computeFormationTargetPosition(leader, alongM, acrossM);
        const remainingM = haversineMeters([ac.lat, ac.lon], target);
        if (remainingM <= maxStepM || remainingM === 0) {
          ac.lat = target[0];
          ac.lon = target[1];
        } else {
          const frac = maxStepM / remainingM;
          ac.lat += (target[0] - ac.lat) * frac;
          ac.lon += (target[1] - ac.lon) * frac;
        }
        ac.heading = leader.heading;
      });
    }
  }

  for (const ac of uavs) {
    const { alarms, faults } = evaluateAlerts(ac, now);
    ac.alarms = alarms;
    ac.faults = faults;
  }

  return uavs;
}
