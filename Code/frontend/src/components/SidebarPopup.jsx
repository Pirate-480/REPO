// components/SidebarPopup.jsx
// Portal flyout for SidePanel category buttons with pin, drag, and maximize.
import { useCallback, useEffect, useRef, useState } from "react";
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
  layout = null,
  onLayoutChange,
  anchorSide = "left",
  isActive = true,
  pinpointActiveRef = null,
}) {
  const rootRef = useRef(null);
  const [maximized, setMaximized] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [closing, setClosing] = useState(false);
  const [dragOffset, setDragOffset] = useState(layout?.dragOffset ?? null);
  const [popupWidthState, setPopupWidthState] = useState(layout?.width ?? width);
  const dragStateRef = useRef(null);
  const pendingLayoutRef = useRef(null);
  const closeTimerRef = useRef(null);
  const closingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => onCloseRef.current(), 100);
  }, []);

  useEffect(() => () => window.clearTimeout(closeTimerRef.current), []);

  useEffect(() => {
    setDragOffset(layout?.dragOffset ?? null);
    setPopupWidthState(layout?.width ?? width);
  }, [layout, width]);

  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (!isActive || e.key !== "Escape") return;
      const topmostPopup = Array.from(document.querySelectorAll(".sidebar-flyout:not(.sidebar-flyout--closing)"))
        .reduce((topmost, candidate) => {
          if (!topmost) return candidate;
          const topmostZ = Number.parseInt(window.getComputedStyle(topmost).zIndex, 10) || 0;
          const candidateZ = Number.parseInt(window.getComputedStyle(candidate).zIndex, 10) || 0;
          return candidateZ >= topmostZ ? candidate : topmost;
        }, null);
      if (topmostPopup !== rootRef.current) return;
      if (maximized) setMaximized(false);
      else requestClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isActive, maximized, requestClose]);

  useEffect(() => {
    if (maximized || pinned) return;
    const onDown = (e) => {
      if (rootRef.current?.contains(e.target)) return;
      // A "Pin on Map" vertex-relocate capture (see PointCoordinateList.jsx)
      // owns the NEXT map click by design — that click is this popup's own
      // request, not a dismissal of it. Without this guard, using "Pin on
      // Map" on an unpinned Zone/Route/Measurement details popup closed the
      // whole popup the instant you clicked the map to place the point,
      // instead of just resolving the pin.
      if (pinpointActiveRef?.current) return;
      requestClose();
    };
    const id = setTimeout(() => document.addEventListener("mousedown", onDown), 180);
    return () => {
      clearTimeout(id);
      document.removeEventListener("mousedown", onDown);
    };
  }, [maximized, pinned, requestClose, pinpointActiveRef]);

  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight;
  const popupWidth = clamp(popupWidthState, 240, Math.max(240, viewportWidth - EDGE_MARGIN * 2));
  const baseLeft = anchorSide === "right"
    ? viewportWidth - sidebarWidth - popupWidth - EDGE_MARGIN - stackIndex * 18
    : sidebarWidth + stackIndex * 18;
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
      const nextOffset = {
        x: dragState.origin.x + (ev.clientX - dragState.startX),
        y: dragState.origin.y + (ev.clientY - dragState.startY),
      };
      pendingLayoutRef.current = { dragOffset: nextOffset, width: popupWidthState };
      setDragOffset(nextOffset);
    };
    const onUp = () => {
      if (pendingLayoutRef.current) onLayoutChange?.(pendingLayoutRef.current);
      dragStateRef.current = null;
      pendingLayoutRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startResize = (e) => {
    if (maximized) return;
    e.preventDefault();
    e.stopPropagation();
    onFocus?.();
    const startX = e.clientX;
    const startWidth = popupWidth;
    const maxWidth = Math.max(240, viewportWidth - EDGE_MARGIN * 2);
    const onMove = (ev) => {
      const nextWidth = clamp(startWidth + (ev.clientX - startX), 240, maxWidth);
      pendingLayoutRef.current = { dragOffset: dragOffset ?? { x: 0, y: 0 }, width: nextWidth };
      setPopupWidthState(nextWidth);
    };
    const onUp = () => {
      if (pendingLayoutRef.current) onLayoutChange?.(pendingLayoutRef.current);
      pendingLayoutRef.current = null;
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
    // The mission timeline is an interactive layer at z=1100. Popups must
    // sit above it or their visible controls become untouchable wherever the
    // timeline overlaps them; keep modal dialogs (z=1500) above both.
    zIndex: Math.min(1450, 1200 + zIndexBoost),
    opacity: mounted ? 1 : 0,
    transform: mounted ? "translateX(0)" : "translateX(-8px)",
  };
  const maxStyle = {
    top: 16,
    right: anchorSide === "right" ? sidebarWidth + 16 : 16,
    bottom: 16,
    left: anchorSide === "right" ? 16 : sidebarWidth + 16,
    opacity: mounted ? 1 : 0,
    transform: "none",
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={rootRef}
      className={`sidebar-flyout ${maximized ? "sidebar-flyout--maximized" : ""} ${pinned ? "sidebar-flyout--pinned" : ""} ${isActive ? "sidebar-flyout--active" : ""} ${closing ? "sidebar-flyout--closing" : ""}`}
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
            onClick={requestClose}
            title="Close (Esc)"
          >
            <Icon name="close" size={11}/>
          </button>
        </div>
      </div>
      <div className="sidebar-flyout__body">{children}</div>
      {!maximized && <div className="sidebar-flyout__resize-grip" onMouseDown={startResize} title="Resize popup"/>}
    </div>,
    document.body,
  );
}
