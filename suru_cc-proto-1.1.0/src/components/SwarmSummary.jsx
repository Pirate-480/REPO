// components/SwarmSummary.jsx
// Ekranın uygun bir köşesinde sürülerin özet gösterimi (1.Hafta isteri) —
// her sürü kendi dinamik rengiyle (engine/swarmColors.js), adet ve ortalama
// batarya bilgisiyle listelenir.

import { useMemo, useState } from "react";
import { getSwarmColor } from "../engine/swarmColors.js";
import Icon from "./icons/Icon.jsx";

export default function SwarmSummary({ acs, swarmNames = {} }) {
  const [collapsed, setCollapsed] = useState(false);

  const swarms = useMemo(() => {
    const map = new Map();
    for (const ac of acs) {
      if (ac.swarmId == null) continue; // nötr (henüz bir sürüye atanmamış) uçaklar listelenmez
      if (!map.has(ac.swarmId)) map.set(ac.swarmId, { swarmId: ac.swarmId, count: 0, batSum: 0, speedSum: 0, moving: 0, alertCount: 0 });
      const s = map.get(ac.swarmId);
      s.count += 1;
      s.batSum += ac.battery;
      s.speedSum += ac.speed;
      if (ac.moving) s.moving += 1;
      if (ac.geofenceAlert) s.alertCount += 1;
    }
    return [...map.values()].sort((a, b) => a.swarmId - b.swarmId);
  }, [acs]);

  if (swarms.length === 0) return null;

  return (
    <div className="swarm-summary">
      <button
        type="button"
        className="swarm-summary__header"
        onClick={() => setCollapsed(c => !c)}
        aria-expanded={!collapsed}
      >
        <span>SWARMS ({swarms.length})</span>
        <span>{collapsed ? "▸" : "▾"}</span>
      </button>
      {!collapsed && (
        <div className="swarm-summary__list">
          {swarms.map(s => (
            <div key={s.swarmId} className="swarm-summary__item">
              <div className="swarm-summary__row">
                <span className="color-swatch" style={{ background: getSwarmColor(s.swarmId) }}/>
                <span className="swarm-summary__name">{swarmNames[s.swarmId] || `SWARM-${s.swarmId}`}</span>
                <span className="swarm-summary__count">{s.count}</span>
                <span className={`swarm-summary__bat ${(s.batSum / s.count) < 25 ? "warn" : ""}`}>
                  {Math.round(s.batSum / s.count)}%
                </span>
                {s.alertCount > 0 && (
                  <span className="swarm-summary__alert"><Icon name="warning" size={11}/>{s.alertCount}</span>
                )}
              </div>
              <div className="swarm-summary__subrow">
                <span>{s.moving}/{s.count} en route</span>
                <span>{Math.round(s.speedSum / s.count)} km/h avg</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
