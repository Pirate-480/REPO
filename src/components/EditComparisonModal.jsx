// components/EditComparisonModal.jsx
// Old-vs-new comparison popup shown when Edit Review Mode (HUD CFG) is on
// and a route/zone/measurement editor closes with pending draft changes
// (see hooks/useDraftEditSession.js). Deliberately two lightweight 2D SVG
// schematics rather than two live Cesium globes: a second full WebGL viewer
// per comparison would be expensive (each Cesium Viewer is its own GPU
// context) and, for "did my edit do what I meant" at drawing-vertex scale,
// a flat schematic with numbered points is actually easier to read at a
// glance than two 3D globes would be — same visual language (dashed lines,
// numbered vertices) the map's own drawing preview already uses.
import Icon from "./icons/Icon.jsx";

function boundsOf(pointSets) {
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  pointSets.forEach(points => points.forEach(([lat, lng]) => {
    if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng; if (lng > maxLng) maxLng = lng;
  }));
  if (!Number.isFinite(minLat)) return { minLat: 0, maxLat: 1, minLng: 0, maxLng: 1 };
  // Pad so points never sit exactly on the SVG edge; guarantees a non-zero
  // span even for a single-point (CIRCLE center) or perfectly straight geometry.
  const latPad = Math.max((maxLat - minLat) * 0.18, 0.0005);
  const lngPad = Math.max((maxLng - minLng) * 0.18, 0.0005);
  return { minLat: minLat - latPad, maxLat: maxLat + latPad, minLng: minLng - lngPad, maxLng: maxLng + lngPad };
}

function projector(bounds, size) {
  const { minLat, maxLat, minLng, maxLng } = bounds;
  const spanLat = maxLat - minLat || 1;
  const spanLng = maxLng - minLng || 1;
  // Screen Y grows downward while latitude grows upward (north) — flip.
  return ([lat, lng]) => [
    ((lng - minLng) / spanLng) * size,
    size - ((lat - minLat) / spanLat) * size,
  ];
}

function Schematic({ drawing, bounds, size = 220, color, label }) {
  const project = projector(bounds, size);
  const pts = (drawing?.coordinates ?? []).map(project);
  const isArea = drawing?.properties?.kind === "AREA" || drawing?.type === "zone";
  const isCircle = drawing?.properties?.kind === "CIRCLE";
  const pathD = pts.length > 1
    ? `M ${pts.map(p => p.join(",")).join(" L ")}${isArea ? " Z" : ""}`
    : null;

  return (
    <div className="edit-compare__panel">
      <div className="edit-compare__panel-label">{label}</div>
      <svg viewBox={`0 0 ${size} ${size}`} width="100%" height={size} className="edit-compare__svg">
        <rect x="0" y="0" width={size} height={size} className="edit-compare__bg"/>
        {pathD && (
          <path d={pathD} fill={isArea ? color : "none"} fillOpacity={isArea ? 0.14 : 0}
            stroke={color} strokeWidth="1.6" strokeDasharray="5,4"/>
        )}
        {isCircle && pts[0] && (
          <circle cx={pts[0][0]} cy={pts[0][1]} r={Math.min(size, size) * 0.28} fill={color} fillOpacity="0.12" stroke={color} strokeWidth="1.6" strokeDasharray="5,4"/>
        )}
        {pts.map(([x, y], i) => (
          <g key={i}>
            <circle cx={x} cy={y} r={i === 0 ? 6 : 5} fill={color} fillOpacity="0.85" stroke="#fff" strokeWidth="1"/>
            <text x={x} y={y + 3} textAnchor="middle" fontSize="7" fontWeight="700" fill="#04080a">{i + 1}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export default function EditComparisonModal({ original, next, kind, onApply, onDiscard, onKeepEditing }) {
  const bounds = boundsOf([original?.coordinates ?? [], next?.coordinates ?? []]);
  const pointDelta = (next?.coordinates?.length ?? 0) - (original?.coordinates?.length ?? 0);

  return (
    <div className="modal-overlay" onClick={onKeepEditing}>
      <div className="modal-box" style={{ maxWidth: 560 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Compare edit">
        <div className="modal-header">
          <span className="modal-title"><Icon name="reverse" size={13}/> REVIEW CHANGES — {(kind || "drawing").toUpperCase()}</span>
          <button className="modal-close" onClick={onKeepEditing} title="Close (Esc)" aria-label="Close edit comparison"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="edit-compare__grid">
            <Schematic drawing={original} bounds={bounds} color="#8b98a3" label="BEFORE"/>
            <Schematic drawing={next} bounds={bounds} color="#00cce0" label="AFTER"/>
          </div>
          <div className="edit-compare__summary">
            {pointDelta !== 0 && (
              <span>{pointDelta > 0 ? `+${pointDelta}` : pointDelta} point{Math.abs(pointDelta) === 1 ? "" : "s"}</span>
            )}
            <span>Grey = original position · Cyan = your edit</span>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onKeepEditing}>Keep Editing</button>
          <button className="btn danger" onClick={onDiscard}>Discard Changes</button>
          <button className="btn" onClick={onApply}><Icon name="check" size={13}/> Apply Changes</button>
        </div>
      </div>
    </div>
  );
}
