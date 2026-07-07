import { useEffect, useRef } from "react";

// Middle-double-click positional action menu (PRD §9.2 / US-OPR-03):
// Go to Point, Define Target, Define Marker, Cancel.
export default function ContextActionMenu({ x, y, hasSelection, onGoToPoint, onDefineTarget, onDefineMarker, onClose }) {
  const rootRef = useRef(null);

  useEffect(() => {
    const onDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) onClose();
    };
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div ref={rootRef} className="context-menu" style={{ left: x, top: y }} onMouseDown={(e) => e.stopPropagation()}>
      <button
        className="context-menu__item"
        disabled={!hasSelection}
        title={hasSelection ? "" : "Select a UAV first"}
        onClick={() => {
          onGoToPoint();
          onClose();
        }}
      >
        Go to Point
      </button>
      <button
        className="context-menu__item"
        onClick={() => {
          onDefineTarget();
          onClose();
        }}
      >
        Define Target
      </button>
      <button
        className="context-menu__item"
        onClick={() => {
          onDefineMarker();
          onClose();
        }}
      >
        Define Marker
      </button>
      <button className="context-menu__item context-menu__item--cancel" onClick={onClose}>
        Cancel
      </button>
    </div>
  );
}
