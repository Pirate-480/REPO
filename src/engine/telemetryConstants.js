// engine/telemetryConstants.js
// Eskiden SIM tick fizik motoruyla (artık kaldırıldı) birlikte tutulan, ama
// motor kaldırıldıktan SONRA da hâlâ gerçek tüketicileri olan paylaşılan
// sabitler/yardımcılar — UnitDetailsPanel.jsx'in menzil/batarya tahmini,
// telemetryReconciler.js'in iz (trail) uzunluğu sınırı, useThrottledSnapshot.js'in
// mission özet fonksiyonu.

import { geoDist } from "../services/RouteOptimizer.js";

export const TICK_MS = 33;
export const TRAIL_MAX = 110;
export const BATTERY_DRAIN_PER_TICK = 0.004;
export const FUEL_DRAIN_PER_TICK = 0.004;

const MOVE_SPEED = 0.00013;
const DEG_PER_SECOND = MOVE_SPEED / (TICK_MS / 1000);

// Görevleri, güncel uçak listesine göre gösterilebilir özet veriye çevirir.
// mission: { id, target, aircraftIds, initialDist:Map<id,deg>, arrivedIds:Set<id>, status, totalWaypoints }
export function summarizeMissions(missions, aircraftList) {
  const aircraftById = new Map(aircraftList.map(a => [a.id, a]));

  return missions.map(m => {
    const members = m.aircraftIds
      .map(id => aircraftById.get(id))
      .filter(Boolean);
    const totalWaypoints = m.totalWaypoints || 1;

    let progressSum = 0;
    let maxEta = 0;
    members.forEach(ac => {
      const arrived = m.arrivedIds.has(ac.id);
      if (arrived) { progressSum += 1; return; }

      const progressSource = ac.formationLeaderId != null
        ? (aircraftById.get(ac.formationLeaderId) ?? ac)
        : ac;

      const initial = m.initialDist.get(progressSource.id) || 0;
      const current = geoDist(progressSource.currentCoords, progressSource.targetCoords);
      const legsRemaining = 1 + (progressSource.waypoints?.length || 0);
      const legsDone = totalWaypoints - legsRemaining;
      const currentLegFraction = (legsDone === 0 && initial > 0)
        ? Math.min(1, Math.max(0, 1 - current / initial))
        : 0;
      const p = Math.min(1, Math.max(0, (legsDone + currentLegFraction) / totalWaypoints));
      progressSum += p;

      const eta = current / DEG_PER_SECOND;
      if (eta > maxEta) maxEta = eta;
    });

    const progress = members.length ? progressSum / members.length : 1;
    return {
      id: m.id,
      target: m.target,
      aircraftIds: m.aircraftIds,
      aircraftCount: m.aircraftIds.length,
      progress,
      etaSeconds: m.status === "DONE" ? 0 : maxEta,
      status: m.status,
    };
  });
}
