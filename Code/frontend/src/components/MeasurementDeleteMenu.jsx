// components/MeasurementDeleteMenu.jsx
// Bir ölçüme sağ-tıklandığında açılan küçük silme menüsü — ContextActionMenu.jsx'in
// aynı .context-menu CSS'ini ve dışarı-tıkla/Escape kapatma desenini kullanır.

import { useEffect, useRef } from "react";
import Icon from "./icons/Icon.jsx";

export default function MeasurementDeleteMenu({ x, y, onDelete, onClose }) {
  const rootRef = useRef(null);

  useEffect(() => {
    const onDocMouseDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) onClose();
    };
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", onDocMouseDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={rootRef}
      className="context-menu"
      style={{ left: x, top: y }}
      onMouseDown={e => e.stopPropagation()}
    >
      <div className="context-menu__header">
        <span>Measurement</span>
        <button type="button" className="context-menu__close" onClick={onClose} title="Close (Esc)" aria-label="Close measurement actions">
          <Icon name="close" size={11}/>
        </button>
      </div>
      <button className="context-menu__item" onClick={onDelete}>
        <Icon name="trash" size={14}/> Delete Measurement
      </button>
      <button className="context-menu__item context-menu__item--cancel" onClick={onClose}>
        <Icon name="close" size={14}/> Cancel
      </button>
    </div>
  );
}
