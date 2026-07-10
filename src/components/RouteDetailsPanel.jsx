// components/RouteDetailsPanel.jsx
// "Rota Detayları" ekranı — TargetDetailsPanel.jsx deseninde: rota adı, her
// nokta için düzenlenebilir WGS84 (+ yaklaşık EGM96) konum, tersine çevirme,
// toplam uzunluk, kaydetme/silme. Kaydetme SADECE kalıcılığı sağlar, o an
// rotayı uçan uçaklara komut GÖNDERMEZ — seçili İHA'lara (varsa ters çevrilmiş/
// elle düzenlenmiş) bu anki waypoint sırasıyla komut göndermek için ayrı
// "Seçili İHA'ları Bu Rotaya Gönder" eylemi kullanılır (bkz. handleSendToSelection).

import { useState, useEffect } from "react";
import { polylineLengthMeters } from "../engine/geometry.js";
import { formatDistanceMeters } from "../engine/formatters.js";
import { orthometricAltitudeM } from "../engine/egm96Placeholder.js";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import Icon from "./icons/Icon.jsx";

function toPoints(route) {
  const alts = route.properties.altitudesM || [];
  return route.coordinates.map((c, i) => ({ lat: c[0], lng: c[1], altitude: alts[i] ?? 0 }));
}

export default function RouteDetailsPanel({ route, onSave, onDelete, onClose, selCount = 0, onSendToSelection = () => {} }) {
  const [name, setName] = useState(route.properties.name || "");
  const [points, setPoints] = useState(() => toPoints(route));

  useEffect(() => {
    setName(route.properties.name || "");
    setPoints(toPoints(route));
  }, [route.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keeps whatever the user typed (including a transient "", "-", "3." while
  // still typing) instead of snapping to 0 on every keystroke — coercion to
  // a real number only happens at the boundaries that need one (save/send/
  // length calc below), so an in-progress edit is never silently clobbered.
  const updatePoint = (i, field, value) => {
    setPoints(ps => ps.map((p, idx) => idx === i ? { ...p, [field]: value } : p));
  };
  const toNumericPoints = (ps) => ps.map(p => [Number(p.lat) || 0, Number(p.lng) || 0]);

  const handleReverse = () => setPoints(ps => [...ps].reverse());

  const handleSave = () => {
    onSave(route.id, {
      coordinates: toNumericPoints(points),
      properties: { name, altitudesM: points.map(p => Number(p.altitude) || 0) },
    });
    onClose();
  };

  // Seçili İHA'ları BU ANKİ (varsa ters çevrilmiş/elle düzenlenmiş) waypoint
  // sırasıyla rotaya gönderir — Kaydet sadece kalıcılığı sağlıyordu, uçan
  // filoya hiçbir komut basmıyordu (bkz. dosya başı yorumu). Kaydetmeyi de
  // otomatik yapar ki gönderilen rota ile listede görünen rota tutarlı kalsın.
  const handleSendToSelection = () => {
    if (selCount === 0) return;
    handleSave();
    onSendToSelection(toNumericPoints(points));
  };

  const handleDelete = () => {
    onDelete(route.id);
    onClose();
  };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  useEscapeToClose(onClose);

  const totalLength = polylineLengthMeters(toNumericPoints(points));

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 460 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Route details">
        <div className="modal-header">
          <span className="modal-title"><Icon name="route"/> ROUTE DETAILS</span>
          <button className="modal-close" onClick={onClose}>CLOSE</button>
        </div>

        <div className="modal-body">
          <FormRow label="Name">
            <input
              value={name} onChange={e => setName(e.target.value)}
              style={inputStyle} placeholder="Route name"
            />
          </FormRow>

          <FormRow label={`Total Length`}>
            <div style={{ fontFamily:"var(--font-mono)", fontSize:13, fontWeight:700, color:"var(--c-accent)" }}>
              {formatDistanceMeters(totalLength)}
            </div>
          </FormRow>

          <FormRow label={`Points (${points.length})`}>
            <div style={{ display:"flex", flexDirection:"column", gap:8, maxHeight:260, overflowY:"auto" }}>
              {points.map((p, i) => (
                <div key={i} style={{ border:"1px solid var(--c-border)", borderRadius:6, padding:8, background:"rgba(0,15,40,.4)" }}>
                  <div style={{ fontSize:9.5, fontWeight:700, color:"var(--c-muted)", marginBottom:5 }}>POINT {i + 1}</div>
                  <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:6, marginBottom:5 }}>
                    <input type="number" step="0.000001" value={p.lat}
                      onChange={e => updatePoint(i, "lat", e.target.value)} style={smallInputStyle} title="Latitude"/>
                    <input type="number" step="0.000001" value={p.lng}
                      onChange={e => updatePoint(i, "lng", e.target.value)} style={smallInputStyle} title="Longitude"/>
                  </div>
                  <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                    <input type="number" value={p.altitude}
                      onChange={e => updatePoint(i, "altitude", e.target.value)} style={smallInputStyle} title="Altitude (WGS84, m)"/>
                    <span style={{ fontSize:9, color:"var(--c-muted)", whiteSpace:"nowrap" }}>
                      m WGS84 · EGM96≈{orthometricAltitudeM(Number(p.altitude) || 0, Number(p.lat) || 0).toFixed(0)}m
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </FormRow>

          <button className="btn" style={{ width:"100%" }} onClick={handleReverse}>
            <Icon name="reverse" size={14}/> Reverse (1-2-3 → 3-2-1)
          </button>

          <button
            className="btn"
            style={{ width:"100%", marginTop:8, background:"rgba(0,230,118,.12)", borderColor:"rgba(0,230,118,.4)", color:"var(--c-success)" }}
            onClick={handleSendToSelection}
            disabled={selCount === 0}
            title={selCount === 0 ? "Select a unit/swarm on the map first" : `Send the selected ${selCount} UAV(s) to this route`}
          >
            <Icon name="plane-send" size={14}/> Send Selected UAVs to This Route{selCount > 0 ? ` (${selCount})` : ""}
          </button>
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={handleSave}>Save</button>
          <button className="btn danger" onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
        </div>
      </div>
    </div>
  );
}

function FormRow({ label, children }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{
        fontSize: 9, fontWeight: 700, letterSpacing: ".1em", color: "var(--c-muted)",
        textTransform: "uppercase", marginBottom: 5,
      }}>{label}</div>
      {children}
    </div>
  );
}

const inputStyle = {
  width: "100%", background: "rgba(0,15,40,0.8)", border: "1px solid var(--c-border)",
  borderRadius: 4, color: "var(--c-text)", fontSize: 12, fontFamily: "var(--font-ui)",
  padding: "6px 8px",
};

const smallInputStyle = {
  ...inputStyle, fontSize: 10.5, fontFamily: "var(--font-mono)", padding: "4px 6px",
};
