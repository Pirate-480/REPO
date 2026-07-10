// components/SidebarPopup.jsx
// Portal flyout for SidePanel category buttons with pin, drag, and maximize.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./icons/Icon.jsx";

const POPUP_WIDTH = 300;
const EDGE_MARGIN = 10;
const MIN_VISIBLE_HEIGHT = 180;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export default function SidebarPopup({
  sidebarWidth,
  topOffset = 58,
  stackIndex = 0,
  title,
  pinned = false,
  onTogglePin,
  onClose,
  onFocus,
  children,
  width = POPUP_WIDTH,
  zIndexBoost = 0,
}) {
  const rootRef = useRef(null);
  const [maximized, setMaximized] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [dragOffset, setDragOffset] = useState(null);
  const dragStateRef = useRef(null);

  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      if (maximized) setMaximized(false);
      else onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, maximized]);

  useEffect(() => {
    if (maximized || pinned) return;
    const onDown = (e) => {
      if (rootRef.current?.contains(e.target)) return;
      onClose();
    };
    const id = setTimeout(() => document.addEventListener("mousedown", onDown), 180);
    return () => {
      clearTimeout(id);
      document.removeEventListener("mousedown", onDown);
    };
  }, [onClose, maximized, pinned]);

  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight;
  const popupWidth = Math.min(width, viewportWidth - EDGE_MARGIN * 2);
  const baseLeft = sidebarWidth + stackIndex * 18;
  const baseTop = Math.max(topOffset, EDGE_MARGIN) + stackIndex * 18;
  const rawLeft = baseLeft + (dragOffset?.x ?? 0);
  const rawTop = baseTop + (dragOffset?.y ?? 0);
  const left = clamp(rawLeft, EDGE_MARGIN, Math.max(EDGE_MARGIN, viewportWidth - popupWidth - EDGE_MARGIN));
  const top = clamp(rawTop, EDGE_MARGIN, Math.max(EDGE_MARGIN, viewportHeight - MIN_VISIBLE_HEIGHT));

  const startDrag = (e) => {
    if (maximized || e.target.closest("button")) return;
    e.preventDefault();
    onFocus?.();
    dragStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origin: dragOffset ?? { x: 0, y: 0 },
    };
    const onMove = (ev) => {
      const dragState = dragStateRef.current;
      if (!dragState) return;
      setDragOffset({
        x: dragState.origin.x + (ev.clientX - dragState.startX),
        y: dragState.origin.y + (ev.clientY - dragState.startY),
      });
    };
    const onUp = () => {
      dragStateRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const normalStyle = {
    left,
    top,
    width: popupWidth,
    maxHeight: `calc(100vh - ${top + EDGE_MARGIN}px)`,
    zIndex: Math.min(1400, 1000 + zIndexBoost),
    opacity: mounted ? 1 : 0,
    transform: mounted ? "translateX(0)" : "translateX(-8px)",
  };
  const maxStyle = {
    top: 16,
    right: 16,
    bottom: 16,
    left: sidebarWidth + 16,
    opacity: mounted ? 1 : 0,
    transform: "none",
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={rootRef}
      className={`sidebar-flyout ${maximized ? "sidebar-flyout--maximized" : ""} ${pinned ? "sidebar-flyout--pinned" : ""}`}
      style={maximized ? maxStyle : normalStyle}
      onMouseDown={onFocus}
    >
      <div className="sidebar-flyout__header" onMouseDown={startDrag}>
        <span className="sidebar-flyout__title">
          <Icon name="move" size={10} className="sidebar-flyout__drag-hint"/>
          {title}
        </span>
        <div className="sidebar-flyout__actions">
          <button
            className={`sidebar-flyout__iconbtn ${pinned ? "sidebar-flyout__iconbtn--pinned" : ""}`}
            onClick={onTogglePin}
            title={pinned ? "Unpin" : "Pin popup"}
          >
            <Icon name={pinned ? "pin" : "pin-off"} size={11}/>
          </button>
          <button
            className="sidebar-flyout__iconbtn"
            onClick={() => setMaximized(isMaximized => !isMaximized)}
            title={maximized ? "Restore (Esc)" : "Expand to full screen"}
          >
            <Icon name={maximized ? "rect-shape" : "expand"} size={11}/>
          </button>
          <button
            className="sidebar-flyout__iconbtn sidebar-flyout__iconbtn--close"
            onClick={onClose}
            title="Close (Esc)"
          >
            <Icon name="close" size={11}/>
          </button>
        </div>
      </div>
      <div className="sidebar-flyout__body">{children}</div>
    </div>,
    document.body,
  );
}
