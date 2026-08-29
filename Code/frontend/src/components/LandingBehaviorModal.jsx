// components/LandingBehaviorModal.jsx
// Second stage of the Landing draw flow — TakeoffBehaviorModal.jsx's mirror
// (bkz. useRouteTool.js'in onPathReady deseni, o modalin AYNI iki-asamali
// deseni). Path cizildikten SONRA, gonderilmeden ONCE operator her ara
// noktanin (son nokta = goal HARIC, HER ZAMAN inis noktasidir) APPROACH
// (hala havada) mi yoksa GROUND (zaten inmis, yer-tasima) mi oldugunu secer
// — bkz. backend/models.py'nin landing_waypoint_stages yorumu,
// uav_adapter.py#plan_uav_mission'in bunu nasil kullandigi. TAKEOFF'un
// aksine burada "rota bitince ne olsun" secimi YOK (Landing HER ZAMAN
// goal'da durur, HER komut gibi) ve "acil inis" bayragi YOK (Landing'in
// butun amaci zaten inmek).
import { useEffect, useState } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

// TakeoffBehaviorModal.jsx#cascadeStageToggle'in AYNI yapisi, ters
// etiketlerle: backend (validation.py#_resolve_landing_stages) bir kez
// 'GROUND' basladiktan sonra tekrar 'APPROACH'a donulmesini reddeder — bu
// yuzden GROUND'a gecis ILERI (index..end), APPROACH'a gecis GERI (0..index)
// cascade eder, tıpkı Takeoff'un GROUND/CLIMB cascade'i gibi (orada erken
// asama=GROUND, gec asama=CLIMB; burada erken asama=APPROACH, gec asama=
// GROUND — yapı aynı, etiketler ters).
function cascadeStageToggle(stages, index) {
  const next = [...stages];
  if (next[index] === "APPROACH") {
    for (let i = index; i < next.length; i++) next[i] = "GROUND";
  } else {
    for (let i = 0; i <= index; i++) next[i] = "APPROACH";
  }
  return next;
}

export default function LandingBehaviorModal({ points, selectedAircraft, onConfirm, onClose }) {
  const [stages, setStages] = useState([]);
  // Runway-config batching — same reasoning as TakeoffBehaviorModal.jsx's
  // identical field (real runways release/receive aircraft sequentially,
  // not all at once, whether departing or arriving).
  const [batchSize, setBatchSize] = useState("");
  const [batchIntervalS, setBatchIntervalS] = useState("30");

  useEffect(() => {
    setBatchSize("");
    setBatchIntervalS("30");
    // One stage per drawn point EXCEPT the last (always goal, never part of
    // landing_waypoint_stages) — defaults to all-APPROACH, reproducing a
    // direct single-leg descent when the operator leaves it untouched.
    setStages(points ? Array.from({ length: Math.max(points.length - 1, 0) }, () => "APPROACH") : []);
  }, [points]);

  useEscapeToClose(onClose);

  if (!points || points.length < 2) return null;
  const aircraftCount = selectedAircraft?.length ?? 0;
  const showBatching = aircraftCount > 1;
  const batchSizeTrimmed = batchSize.trim();
  const batchSizeValue = Number(batchSizeTrimmed);
  const batchingActive = showBatching && batchSizeTrimmed !== "" && batchSizeValue < aircraftCount;
  const batchSizeInvalid = showBatching
    && batchSizeTrimmed !== ""
    && (!Number.isInteger(batchSizeValue) || batchSizeValue < 1);
  const batchIntervalValue = Number(batchIntervalS);
  const batchIntervalInvalid = batchingActive && (!Number.isFinite(batchIntervalValue) || batchIntervalValue <= 0);
  const canConfirm = !batchSizeInvalid && !batchIntervalInvalid;

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm(
      stages,
      batchingActive ? batchSizeValue : null,
      batchingActive ? batchIntervalValue : null,
    );
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Landing stages">
        <div className="modal-header">
          <span className="modal-title"><Icon name="chart"/> LANDING STAGES</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close landing stages"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Affected UAVs</span>
            <span className="report-row__val">{selectedAircraft?.length ?? 0}</span>
          </div>

          <div style={{ marginTop: 12 }}>
            <div className="report-section__title">Mark each drawn point's stage</div>
            {stages.map((stage, index) => (
              <div key={index} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 6 }}>
                <span>Point {index + 1}</span>
                <div className="segmented-toggle" role="group" aria-label={`Point ${index + 1} stage`}>
                  <button
                    type="button"
                    className={`btn subtle small${stage === "APPROACH" ? " active" : ""}`}
                    title="Still airborne, descending toward the next point"
                    onClick={() => setStages(prev => cascadeStageToggle(prev, index))}
                  >
                    Approach
                  </button>
                  <button
                    type="button"
                    className={`btn subtle small${stage === "GROUND" ? " active" : ""}`}
                    title="Already touched down (ground rollout)"
                    onClick={() => setStages(prev => cascadeStageToggle(prev, index))}
                  >
                    Ground
                  </button>
                </div>
              </div>
            ))}
            <div className="swarm-create__member-battery" style={{ marginTop: 6 }}>
              Point {stages.length + 1} (last drawn point) is always the touchdown point — reached by descending.
            </div>
          </div>

          {showBatching && (
            <div style={{ marginTop: 12 }}>
              <div className="report-section__title">Runway batch size — optional</div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="context-menu__input"
                  type="number"
                  placeholder={`All ${aircraftCount} at once (default)`}
                  value={batchSize}
                  onChange={e => setBatchSize(e.target.value)}
                  style={{ flex: 1 }}
                />
                {batchingActive && (
                  <input
                    className="context-menu__input"
                    type="number"
                    aria-label="Seconds between batches"
                    value={batchIntervalS}
                    onChange={e => setBatchIntervalS(e.target.value)}
                    style={{ width: 90 }}
                  />
                )}
              </div>
              <div className="swarm-create__member-battery" style={{ marginTop: 4 }}>
                {batchingActive
                  ? `${Math.ceil(aircraftCount / batchSizeValue)} batches of up to ${batchSizeValue}, ${batchIntervalS || "?"}s apart — each aircraft dispatches its own independent Landing mission from its own current position.`
                  : `How many of these ${aircraftCount} aircraft the runway can receive at once. Leave blank to land all ${aircraftCount} together.`}
              </div>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn subtle" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!canConfirm} onClick={handleConfirm}>
            <Icon name="check" size={13}/> Send Landing
          </button>
        </div>
      </div>
    </div>
  );
}
