import { useState } from "react";
import { MAP_STYLES, MAP_STYLE_ID } from "../config/mapStyles.js";

// Camera-view panel (PRD CAM-001-004, Should-Have priority; Issue #26).
// A lightweight satellite-tile feed centered on the first flying UAV stands
// in for a real onboard camera signal, which does not exist until the
// simulator/telemetry integration lands in Week 3 — deliberately kept
// simple per the Week 1 risk plan rather than porting a heavier renderer.
//
// This used to point at an unofficial mt1.google.com tile endpoint directly
// (a plain <img> tag never hits Cesium's WebGL-texture CORS check, so that
// slipped past every map-style CORS test, which only ever exercised
// MapView's Cesium layers). It was fixed to pull from the registry instead
// — reusing MAP_STYLES rather than hardcoding a URL here — and now that
// GSAT_GOOGLE is a registered, explicitly-decided-on style (see
// mapStyles.js and Docs/week01/incident-map-resolution.md), this points
// there for real sub-meter thumbnail detail. Deliberately NOT tied to
// whichever cartographic style is active on the main map (DARK/TOPO etc.)
// — a camera feed should always look like a satellite photo regardless of
// the operator's chosen basemap style.
const CAMERA_TILE_URL = MAP_STYLES[MAP_STYLE_ID.GSAT_GOOGLE].layers[0].url;
// Shallower than the map's own z20 cap — a small fixed-size thumbnail
// doesn't need the deepest available tile, and z17 keeps real, undistorted
// detail without fetching the heaviest tiles for a display this size.
const CAMERA_TILE_ZOOM = 17;

export default function CameraPanel({ fleet, selectedIds, mapSwapped, onToggleSwap }) {
  const [enlarged, setEnlarged] = useState(false);
  const tracked = fleet.find((ac) => selectedIds?.has(ac.id)) ?? fleet[0];

  const tileUrl = tracked
    ? (() => {
        const zoom = CAMERA_TILE_ZOOM;
        const n = 2 ** zoom;
        const x = Math.floor(((tracked.lon + 180) / 360) * n);
        const latRad = (tracked.lat * Math.PI) / 180;
        const y = Math.floor(
          ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
        );
        return CAMERA_TILE_URL.replace("{z}", zoom).replace("{x}", x).replace("{y}", y);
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
