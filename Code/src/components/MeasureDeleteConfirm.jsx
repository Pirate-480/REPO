import { useEffect, useRef } from "react";

// MeasureDeleteConfirm — two-step confirmation before deleting a ruler
// measurement. Clicking the right mouse button on a measurement now shows
// this popup at the cursor position instead of immediately deleting, so the
// user cannot accidentally erase measurements they care about.
//
// The confirm popup auto-dismisses if the user clicks anywhere outside it
// (same pattern as ContextActionMenu).
export default function MeasureDeleteConfirm({ x, y, onConfirm, onCancel }) {
  const ref = useRef(null);

  useEffect(() => {
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onCancel();
    };
    const onKey = (e) => { if (e.key === "Escape") onCancel(); };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [onCancel]);

  // Nudge the popup so it doesn't go off-screen on the right/bottom
  const left = Math.min(x, window.innerWidth  - 240);
  const top  = Math.min(y, window.innerHeight - 60);

  return (
    <div
      ref={ref}
      className="measure-confirm"
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <span className="measure-confirm__label">Delete measurement?</span>
      <button className="btn btn--danger" style={{ padding: "4px 10px", fontSize: "11px" }} onClick={onConfirm}>
        Delete
      </button>
      <button className="btn btn--ghost" style={{ padding: "4px 10px", fontSize: "11px" }} onClick={onCancel}>
        Keep
      </button>
    </div>
  );
}
