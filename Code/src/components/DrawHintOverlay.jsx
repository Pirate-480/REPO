import { useEffect, useState } from "react";

// DrawHintOverlay — context-sensitive on-screen instructions during drawing
// and tool interactions. Reads live drawing state from `hintDataRef` (written
// by RouteDrawLayer, AreaDrawLayer, and MeasureLayer every animation frame)
// via a local rAF loop at ~15Hz — fast enough for responsive live readouts
// without adding React re-render pressure to the main 30Hz rendering path.
//
// Deliberately rendered as an HTML element (not a Cesium label) so it's
// always legible regardless of underlying map content, and so it can show
// multi-part keyboard hints without Cesium's single-string label constraint.
export default function DrawHintOverlay({ activeTool, drawMode, rulerMode, hintDataRef, selectedCount }) {
  const [data, setData] = useState(null);

  // Poll hintDataRef at ~15Hz — a Cesium rAF is used purely for timing, not
  // for rendering. This does not trigger React's reconciler on the hot path
  // since only the hint display state changes (a small string update every
  // ~67ms at most while drawing is active).
  useEffect(() => {
    let raf;
    const tick = () => {
      const next = hintDataRef?.current ?? null;
      setData((prev) => {
        // Only update state if the data actually changed (avoid unnecessary renders)
        if (
          prev === next ||
          (prev && next &&
            prev.vertexCount === next.vertexCount &&
            prev.liveLabel === next.liveLabel &&
            prev.phase === next.phase)
        ) return prev;
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [hintDataRef]);

  // Build the hint segments to display
  const segments = buildHint(activeTool, drawMode, rulerMode, data, selectedCount);
  if (!segments || segments.length === 0) return null;

  return (
    <div className="draw-hint">
      {segments.map((seg, i) => (
        <span key={i}>
          {seg.type === "primary" && <span className="draw-hint__primary">{seg.text}</span>}
          {seg.type === "value"   && <span className="draw-hint__value">{seg.text}</span>}
          {seg.type === "key"     && <span className="draw-hint__key">{seg.text}</span>}
          {seg.type === "sep"     && <span className="draw-hint__sep" />}
        </span>
      ))}
    </div>
  );
}

// ── Hint content logic ──────────────────────────────────────────────────────

function seg(type, text) { return { type, text }; }
const SEP = { type: "sep" };

function buildHint(tool, drawMode, rulerMode, data, selectedCount) {
  const vc  = data?.vertexCount ?? 0;
  const live = data?.liveLabel ?? null;
  const phase = data?.phase ?? "start";

  switch (tool) {
    case "SELECT":
      if (selectedCount === 0) {
        return [
          seg("primary", "Click a UAV to select"),
          SEP,
          seg("primary", "Left-drag to lasso-select"),
          SEP,
          seg("primary", "Middle-double-click for actions"),
        ];
      }
      return [
        seg("value", `${selectedCount} UAV${selectedCount !== 1 ? "s" : ""} selected`),
        SEP,
        seg("primary", "Middle-click to direct"),
        SEP,
        seg("key", "Right-click"),
        seg("primary", "to deselect"),
      ];

    case "TARGET":
      return [
        seg("primary", "Click map to place a target"),
        SEP,
        seg("key", "Right-click"),
        seg("primary", "to cancel"),
      ];

    case "RULER":
      return buildRulerHint(rulerMode, vc, live);

    case "DRAW":
      return buildDrawHint(drawMode, vc, live);

    default:
      return null;
  }
}

function buildRulerHint(mode, vc, live) {
  switch (mode) {
    case "LINEAR":
      if (vc === 0) return [
        seg("primary", "Click to start measuring distance"),
        SEP, seg("key", "Right-click"), seg("primary", "to cancel"),
      ];
      if (vc === 1) return [
        seg("primary", "1 point placed — click for more"),
        SEP, seg("key", "Double-click"), seg("primary", "or"), seg("key", "Enter"), seg("primary", "to finish"),
      ];
      return [
        seg("primary", `${vc} points`),
        ...(live ? [SEP, seg("value", live)] : []),
        SEP, seg("key", "Double-click"), seg("primary", "or"), seg("key", "Enter"), seg("primary", "to finish"),
        SEP, seg("key", "Right-click"), seg("primary", "to cancel"),
      ];

    case "CIRCLE":
      if (vc === 0 && !live) return [
        seg("primary", "Click to set circle center"),
        SEP, seg("key", "Right-click"), seg("primary", "to cancel"),
      ];
      return [
        seg("primary", "Center set"),
        ...(live ? [SEP, seg("value", live)] : []),
        SEP, seg("primary", "Click to place circle"),
      ];

    case "AREA":
      if (vc < 3) return [
        vc === 0
          ? seg("primary", "Click to start polygon area")
          : seg("primary", `${vc} ${vc === 1 ? "vertex" : "vertices"} — need 3+ to close`),
        SEP, seg("key", "Right-click"), seg("primary", "to cancel"),
      ];
      return [
        seg("primary", `${vc} vertices`),
        ...(live ? [SEP, seg("value", live)] : []),
        SEP, seg("key", "Double-click"), seg("primary", "or"), seg("key", "Enter"), seg("primary", "to finish"),
      ];

    default: return null;
  }
}

function buildDrawHint(mode, vc, live) {
  switch (mode) {
    case "ROUTE":
      if (vc === 0) return [
        seg("primary", "Click to place first waypoint"),
        SEP, seg("key", "Right-click"), seg("primary", "to cancel"),
      ];
      if (vc === 1) return [
        seg("primary", "1 waypoint — click for more"),
        SEP, seg("key", "Double-click"), seg("primary", "or"), seg("key", "Enter"), seg("primary", "to finish (need 2+)"),
      ];
      return [
        seg("primary", `${vc} waypoints`),
        ...(live ? [SEP, seg("value", live)] : []),
        SEP, seg("key", "Double-click"), seg("primary", "or"), seg("key", "Enter"), seg("primary", "to finish"),
        SEP, seg("key", "Right-click"), seg("primary", "to cancel"),
      ];

    case "POLYGON":
      if (vc < 3) return [
        vc === 0
          ? seg("primary", "Click to add polygon vertices")
          : seg("primary", `${vc} ${vc === 1 ? "vertex" : "vertices"} — need 3+ to close`),
        SEP, seg("key", "Right-click"), seg("primary", "to cancel"),
      ];
      return [
        seg("primary", `${vc} vertices`),
        ...(live ? [SEP, seg("value", live)] : []),
        SEP, seg("key", "Double-click"), seg("primary", "or"), seg("key", "Enter"), seg("primary", "to close"),
      ];

    case "CIRCLE":
      if (vc === 0) return [
        seg("primary", "Click to set circle center"),
        SEP, seg("key", "Right-click"), seg("primary", "to cancel"),
      ];
      return [
        seg("primary", "Center set"),
        ...(live ? [SEP, seg("value", live)] : []),
        SEP, seg("primary", "Click to set radius and place"),
      ];

    default: return null;
  }
}
