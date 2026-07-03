// Week 1 stand-in for the Week 3 WebSocket telemetry feed (PRD §11.2/§13
// Week 3). Produces a sample five-plus-UAV flight across two swarm groups so
// multi-group coloring/density can actually be demonstrated (Issue #26), and
// steps their positions each tick so the map isn't static.
//
// Shape matches the PRD's eventual telemetry fields (TEL-004): UAV ID, Swarm
// ID, lat, lon, alt, heading, speed — so swapping this generator for a real
// WebSocket parser in Week 3 does not change anything downstream of it.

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
        fuelPct: 92 - i * 3,
        currentTask: "CRUISE",
      });
      tailNo += 1;
    }
  }
  return uavs;
}

// Pure step function — advances every UAV's position around its swarm's
// center. Kept outside React entirely (PRD TEL-001/TEL-002/§11.3).
export function stepFleet(uavs, dtSeconds) {
  for (const ac of uavs) {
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
  return uavs;
}
