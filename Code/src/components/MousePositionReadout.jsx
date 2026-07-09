import { useMapMousePosition } from "../hooks/useMapMousePosition.js";

// Mouse lat/lon/DTED readout (PRD Issue #28), bottom-left above the HUD bar.
// DTED/terrain elevation is always shown as unavailable — this project uses
// a flat Cesium.EllipsoidTerrainProvider with no real elevation data
// anywhere (confirmed in Docs/week02/phase-a-plan.md §1), so fabricating a
// value here would misrepresent simulated data as real (per the project's
// standing rule against claiming unverified data is live).
export default function MousePositionReadout({ viewer }) {
  const position = useMapMousePosition(viewer);

  return (
    <div className="mouse-position-readout">
      {position ? (
        <>
          <span className="mouse-position-readout__item">
            <span className="mouse-position-readout__label">LAT</span>
            <span className="mouse-position-readout__value">{position[0].toFixed(5)}°</span>
          </span>
          <span className="mouse-position-readout__item">
            <span className="mouse-position-readout__label">LON</span>
            <span className="mouse-position-readout__value">{position[1].toFixed(5)}°</span>
          </span>
        </>
      ) : (
        <span className="mouse-position-readout__item">
          <span className="mouse-position-readout__label">off map</span>
        </span>
      )}
      <span className="mouse-position-readout__item">
        <span className="mouse-position-readout__label">DTED</span>
        <span className="mouse-position-readout__value mouse-position-readout__value--unavailable">unavailable</span>
      </span>
    </div>
  );
}
