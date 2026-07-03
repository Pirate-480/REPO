import { useState } from "react";

// Camera-view panel (PRD CAM-001-004, Should-Have priority; Issue #26).
// A lightweight satellite-tile feed centered on the first flying UAV stands
// in for a real onboard camera signal, which does not exist until the
// simulator/telemetry integration lands in Week 3 — deliberately kept
// simple per the Week 1 risk plan rather than porting a heavier renderer.
export default function CameraPanel({ fleet, mapSwapped, onToggleSwap }) {
  const [enlarged, setEnlarged] = useState(false);
  const tracked = fleet[0];

  const tileUrl = tracked
    ? (() => {
        const zoom = 15;
        const n = 2 ** zoom;
        const x = Math.floor(((tracked.lon + 180) / 360) * n);
        const latRad = (tracked.lat * Math.PI) / 180;
        const y = Math.floor(
          ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
        );
        return `https://mt1.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${zoom}`;
      })()
    : null;

  return (
    <div className={`camera-panel ${enlarged ? "camera-panel--enlarged" : ""}`}>
      <div className="camera-panel__header">
        <span>CAMERA {tracked ? `— ${tracked.tail}` : ""}</span>
        <div className="camera-panel__actions">
          <button onClick={() => setEnlarged((v) => !v)} title="Enlarge">
            {enlarged ? "⤡" : "⤢"}
          </button>
          <button onClick={onToggleSwap} title="Swap with map">
            {mapSwapped ? "Map" : "Swap"}
          </button>
        </div>
      </div>
      <div className="camera-panel__feed">
        {tileUrl ? <img src={tileUrl} alt="camera feed" /> : <div className="camera-panel__empty">No UAV in view</div>}
      </div>
    </div>
  );
}
