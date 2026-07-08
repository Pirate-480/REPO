// components/ContextActionMenu.jsx
// Orta çift-tık ile açılan, tıklanan noktaya konumlanan eylem menüsü.
// MENU: Noktaya Git / Hedef Tanımla / Yer İşareti Ekle / Alan Tanımla / İptal
// "Yer İşareti" ve "Alan" seçenekleri kendi mini-form adımına geçer (etiket
// metni / yarıçap girişi), diğerleri tek tıkla uygulanır ve menüyü kapatır.

import { useEffect, useRef, useState } from "react";

export default function ContextActionMenu({
  x, y, hasSelection,
  onGoToPoint, onCreateTarget, onCreateMarker, onCreateZone, onClose,
}) {
  const [step, setStep] = useState("MENU"); // MENU | MARKER | ZONE
  const [markerLabel, setMarkerLabel] = useState("");
  const [zoneRadius, setZoneRadius] = useState("250");
  const rootRef = useRef(null);
  const inputRef = useRef(null);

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

  useEffect(() => {
    if (step !== "MENU") inputRef.current?.focus();
  }, [step]);

  const submitMarker = () => {
    onCreateMarker(markerLabel.trim());
    onClose();
  };
  const submitZone = () => {
    const r = parseFloat(zoneRadius);
    if (r > 0) onCreateZone(r);
    onClose();
  };

  return (
    <div
      ref={rootRef}
      className="context-menu"
      style={{ left: x, top: y }}
      onMouseDown={e => e.stopPropagation()}
    >
      {step === "MENU" && (
        <>
          <button
            className="context-menu__item"
            disabled={!hasSelection}
            title={hasSelection ? "" : "Önce uçak/sürü seçin"}
            onClick={() => { onGoToPoint(); onClose(); }}
          >
            📍 Noktaya Git
          </button>
          <button className="context-menu__item" onClick={() => { onCreateTarget(); onClose(); }}>
            🎯 Hedef Tanımla
          </button>
          <button className="context-menu__item" onClick={() => setStep("MARKER")}>
            📌 Yer İşareti Ekle
          </button>
          <button className="context-menu__item" onClick={() => setStep("ZONE")}>
            ▱ Alan Tanımla
          </button>
          <button className="context-menu__item context-menu__item--cancel" onClick={onClose}>
            ✕ İptal
          </button>
        </>
      )}

      {step === "MARKER" && (
        <div className="context-menu__form">
          <input
            ref={inputRef}
            className="context-menu__input"
            placeholder="Etiket (opsiyonel)"
            value={markerLabel}
            onChange={e => setMarkerLabel(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") submitMarker(); }}
          />
          <div className="context-menu__form-actions">
            <button className="btn" onClick={submitMarker}>Ekle</button>
            <button className="btn danger" onClick={onClose}>İptal</button>
          </div>
        </div>
      )}

      {step === "ZONE" && (
        <div className="context-menu__form">
          <input
            ref={inputRef}
            className="context-menu__input"
            type="number" min="1" step="10"
            placeholder="Yarıçap (m)"
            value={zoneRadius}
            onChange={e => setZoneRadius(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") submitZone(); }}
          />
          <div className="context-menu__form-actions">
            <button className="btn" onClick={submitZone}>Oluştur</button>
            <button className="btn danger" onClick={onClose}>İptal</button>
          </div>
        </div>
      )}
    </div>
  );
}
