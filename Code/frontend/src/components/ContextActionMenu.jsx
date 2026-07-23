// components/ContextActionMenu.jsx
// Orta çift-tık ile açılan, tıklanan noktaya konumlanan eylem menüsü.
// MENU: Noktaya Git / Hedef Tanımla / Yer İşareti Ekle / Alan Tanımla / İptal
// "Yer İşareti" kendi mini-form adımına geçer (etiket metni). "Alan Tanımla"
// artık DOĞRUDAN bir daire oluşturmuyor — önce bir ŞEKİL SEÇİMİ (Daire /
// Dikdörtgen / Çokgen) adımına geçer (bkz. eksikler.md #4): Daire/Dikdörtgen
// kendi ölçü formuna gider ve tek noktadan (bu menünün açıldığı konum) bir
// şekil kurar; Çokgen ise menüyü kapatıp mevcut "Yasak Bölge" serbest-çizim
// modunu (useZoneTool/ZoneDrawLayer — zaten var olan araç) aktive eder, tek
// noktadan değil kullanıcının haritada tıklayacağı köşelerden kurulur.
import { useEffect, useRef, useState } from "react";
import Icon from "./icons/Icon.jsx";

const STEP_TITLES = {
  MENU: "Map Actions",
  MARKER: "Add Marker",
  SHAPE: "Zone Shape",
  CIRCLE: "Circular Zone",
  RECT: "Rectangular Zone",
  LOITER: "Loiter Here",
};

export default function ContextActionMenu({
  x, y, hasSelection,
  onGoToPoint, onCreateTarget, onCreateMarker, onCreateZone, onDrawPolygonZone, onCreateLoiter, onClose,
}) {
  const [step, setStep] = useState("MENU"); // MENU | MARKER | SHAPE | CIRCLE | RECT | LOITER
  const [markerLabel, setMarkerLabel] = useState("");
  const [zoneRadius, setZoneRadius] = useState("250");
  const [rectHalfW, setRectHalfW] = useState("200");
  const [rectHalfH, setRectHalfH] = useState("150");
  const [loiterRadius, setLoiterRadius] = useState("250");
  const [loiterAltitude, setLoiterAltitude] = useState("300");
  const [loiterAltitudeRef, setLoiterAltitudeRef] = useState("AGL");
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
  const submitCircle = () => {
    const r = parseFloat(zoneRadius);
    if (r > 0) onCreateZone("circle", { radiusMeters: r });
    onClose();
  };
  const submitRect = () => {
    const hw = parseFloat(rectHalfW), hh = parseFloat(rectHalfH);
    if (hw > 0 && hh > 0) onCreateZone("rectangle", { halfWidthM: hw, halfHeightM: hh });
    onClose();
  };
  const submitPolygon = () => {
    onDrawPolygonZone();
    onClose();
  };
  const submitLoiter = () => {
    const radiusMeters = parseFloat(loiterRadius);
    const altitude = parseFloat(loiterAltitude);
    if (radiusMeters > 0 && Number.isFinite(altitude)) {
      onCreateLoiter({ radiusMeters, altitude, altitudeReference: loiterAltitudeRef });
    }
    onClose();
  };

  return (
    <div
      ref={rootRef}
      className="context-menu"
      style={{ left: x, top: y }}
      onMouseDown={e => e.stopPropagation()}
    >
      <div className="context-menu__header">
        <span>{STEP_TITLES[step]}</span>
        <button type="button" className="context-menu__close" onClick={onClose} title="Close (Esc)" aria-label="Close map actions">
          <Icon name="close" size={11}/>
        </button>
      </div>
      {step === "MENU" && (
        <>
          <button
            className="context-menu__item"
            disabled={!hasSelection}
            title={hasSelection ? "" : "Select an aircraft/swarm first"}
            onClick={() => { onGoToPoint(); onClose(); }}
          >
            <Icon name="pin-goto" size={14}/> Go to Point
          </button>
          <button className="context-menu__item" onClick={() => { onCreateTarget(); onClose(); }}>
            <Icon name="target" size={14}/> Define Target
          </button>
          <button className="context-menu__item" onClick={() => setStep("MARKER")}>
            <Icon name="marker-pin" size={14}/> Add Marker
          </button>
          <button className="context-menu__item" onClick={() => setStep("SHAPE")}>
            <Icon name="poly-shape" size={14}/> Define Zone
          </button>
          <button
            className="context-menu__item"
            disabled={!hasSelection}
            title={hasSelection ? "" : "Select an aircraft/swarm first"}
            onClick={() => setStep("LOITER")}
          >
            <Icon name="circle-shape" size={14}/> Loiter Here
          </button>
          <button className="context-menu__item context-menu__item--cancel" onClick={onClose}>
            <Icon name="close" size={14}/> Cancel
          </button>
        </>
      )}

      {step === "LOITER" && (
        <div className="context-menu__form">
          <input
            ref={inputRef}
            className="context-menu__input"
            type="number" min="1" step="10"
            placeholder="Radius (m)"
            value={loiterRadius}
            onChange={e => setLoiterRadius(e.target.value)}
          />
          <input
            className="context-menu__input"
            type="number" step="10"
            placeholder="Altitude"
            value={loiterAltitude}
            onChange={e => setLoiterAltitude(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") submitLoiter(); }}
          />
          <div className="context-menu__form-actions" role="radiogroup" aria-label="Altitude reference">
            <button
              type="button"
              className={`btn${loiterAltitudeRef === "AGL" ? " active" : ""}`}
              aria-pressed={loiterAltitudeRef === "AGL"}
              onClick={() => setLoiterAltitudeRef("AGL")}
              title="Above Ground Level — relative to the terrain right here"
            >
              AGL
            </button>
            <button
              type="button"
              className={`btn${loiterAltitudeRef === "MSL" ? " active" : ""}`}
              aria-pressed={loiterAltitudeRef === "MSL"}
              onClick={() => setLoiterAltitudeRef("MSL")}
              title="Mean Sea Level (EGM96) — an absolute altitude"
            >
              MSL
            </button>
          </div>
          <div className="context-menu__form-actions">
            <button className="btn" onClick={submitLoiter}>Loiter</button>
            <button className="btn danger" onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}

      {step === "MARKER" && (
        <div className="context-menu__form">
          <input
            ref={inputRef}
            className="context-menu__input"
            placeholder="Label (optional)"
            value={markerLabel}
            onChange={e => setMarkerLabel(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") submitMarker(); }}
          />
          <div className="context-menu__form-actions">
            <button className="btn" onClick={submitMarker}>Add</button>
            <button className="btn danger" onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}

      {step === "SHAPE" && (
        <>
          <button className="context-menu__item" onClick={() => setStep("CIRCLE")}>
            <Icon name="circle-shape" size={14}/> Circle
          </button>
          <button className="context-menu__item" onClick={() => setStep("RECT")}>
            <Icon name="rect-shape" size={14}/> Rectangle
          </button>
          <button className="context-menu__item" onClick={submitPolygon}>
            <Icon name="poly-shape" size={14}/> Polygon (draw on map)
          </button>
          <button className="context-menu__item context-menu__item--cancel" onClick={onClose}>
            <Icon name="close" size={14}/> Cancel
          </button>
        </>
      )}

      {step === "CIRCLE" && (
        <div className="context-menu__form">
          <input
            ref={inputRef}
            className="context-menu__input"
            type="number" min="1" step="10"
            placeholder="Radius (m)"
            value={zoneRadius}
            onChange={e => setZoneRadius(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") submitCircle(); }}
          />
          <div className="context-menu__form-actions">
            <button className="btn" onClick={submitCircle}>Create</button>
            <button className="btn danger" onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}

      {step === "RECT" && (
        <div className="context-menu__form">
          <input
            ref={inputRef}
            className="context-menu__input"
            type="number" min="1" step="10"
            placeholder="Half-width (m, E-W)"
            value={rectHalfW}
            onChange={e => setRectHalfW(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") submitRect(); }}
          />
          <input
            className="context-menu__input"
            type="number" min="1" step="10"
            placeholder="Half-height (m, N-S)"
            value={rectHalfH}
            onChange={e => setRectHalfH(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") submitRect(); }}
          />
          <div className="context-menu__form-actions">
            <button className="btn" onClick={submitRect}>Create</button>
            <button className="btn danger" onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
