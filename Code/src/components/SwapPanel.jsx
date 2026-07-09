import { useEffect, useMemo, useState } from "react";
import { getSwarmColor } from "../engine/swarmColors.js";
import { SWARM_META } from "../engine/mockTelemetry.js";

// Inter-swarm UAV exchange (PRD Issue #30): pick two UAVs currently in
// different swarms and swap their swarm membership. A centered modal rather
// than a corner panel deliberately avoids the on-screen slot ExpanderPanel
// already uses (Docs/week02/phase-a-plan.md §5 — regression risk table).
export default function SwapPanel({ fleet, onClose, onSwap, onSelectionChange }) {
  const sorted = useMemo(() => [...fleet].sort((a, b) => a.tail.localeCompare(b.tail)), [fleet]);
  const [idA, setIdA] = useState(sorted[0]?.id ?? "");
  const [idB, setIdB] = useState(sorted.find((ac) => ac.id !== sorted[0]?.id)?.id ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // PRD SWM-005/US-CMD-04: reports the live dropdown selection up to App.jsx
  // so the two candidate UAVs can be highlighted on the map while this
  // dialog is open — see components/SwapHighlightLayer.jsx. The unmount
  // cleanup clears it unconditionally, covering every way the dialog can
  // close (Cancel, backdrop click, ✕, or a successful swap calling onClose).
  useEffect(() => {
    onSelectionChange?.(idA, idB);
  }, [idA, idB, onSelectionChange]);

  useEffect(() => {
    return () => onSelectionChange?.(null, null);
  }, [onSelectionChange]);

  const acA = sorted.find((ac) => ac.id === idA);
  const acB = sorted.find((ac) => ac.id === idB);

  const label = (ac) => (ac ? `${ac.tail} — ${SWARM_META[ac.swarmId]?.name ?? `Swarm ${ac.swarmId}`}` : "");

  const validate = () => {
    if (!acA || !acB) return "Select two UAVs.";
    if (acA.id === acB.id) return "Selected UAVs must be different.";
    if (acA.swarmId === acB.swarmId) return "Selected UAVs are already in the same swarm.";
    if (!confirmed) return "Confirm the swap before proceeding.";
    return null;
  };

  const handleSwap = () => {
    const err = validate();
    if (err) {
      setError(err);
      return;
    }
    const ok = onSwap(acA.id, acB.id);
    if (ok) onClose();
    else setError("Swap failed — selection changed. Try again.");
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="swap-panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="swap-panel__header">
          <span>SWAP UAVS BETWEEN SWARMS</span>
          <button className="details-drawer__close" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="swap-panel__body">
          <label className="form-row">
            <span>UAV A</span>
            <select value={idA} onChange={(e) => setIdA(e.target.value)}>
              {sorted.map((ac) => (
                <option key={ac.id} value={ac.id}>
                  {label(ac)}
                </option>
              ))}
            </select>
            {acA && <span className="color-swatch" style={{ background: getSwarmColor(acA.swarmId) }} />}
          </label>
          <label className="form-row">
            <span>UAV B</span>
            <select value={idB} onChange={(e) => setIdB(e.target.value)}>
              {sorted.map((ac) => (
                <option key={ac.id} value={ac.id}>
                  {label(ac)}
                </option>
              ))}
            </select>
            {acB && <span className="color-swatch" style={{ background: getSwarmColor(acB.swarmId) }} />}
          </label>
          <label className="form-row form-row--checkbox">
            <span>I understand this will exchange swarm membership for both UAVs.</span>
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          </label>
          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="details-drawer__footer">
          <button className="btn" onClick={handleSwap}>
            Swap
          </button>
          <button className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
