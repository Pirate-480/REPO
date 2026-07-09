// components/SwarmCreateModal.jsx
// "Sürü Oluştur" onay ekranı — SwarmSwapModal.jsx ile AYNI modal-overlay/
// modal-box iskeleti (bkz. index.css). Eskiden tek tıkla, sıfır geri bildirimle
// çalışıyordu (bkz. eksikler.md #8); artık seçili unsurların bir listesini ve
// isteğe bağlı bir isim alanını gösterip AÇIKÇA onay ister — engine.formSwarm
// hâlâ tek eylemde grup kurar (renk atama tamamen otomatik/deterministik kalır,
// bkz. engine/swarmColors.js — elle renk seçimi YOK, çakışmasız renk garantisi
// bozulmasın diye), bu ekran sadece isim + görünürlük ekler.
import { useState } from "react";
import Icon from "./icons/Icon.jsx";

export default function SwarmCreateModal({ selectedAircraft, onConfirm, onClose }) {
  const [name, setName] = useState("");

  if (!selectedAircraft || selectedAircraft.length < 2) return null;

  const handleConfirm = () => {
    onConfirm(name.trim());
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 380 }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title"><Icon name="plus"/> SÜRÜ OLUŞTUR</span>
          <button className="modal-close" onClick={onClose}>KAPAT</button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Seçili Birimler</span>
            <span className="report-row__val">{selectedAircraft.length} İHA</span>
          </div>

          <div style={{ marginTop: 12 }}>
            <div className="report-section__title">Üyeler</div>
            <div style={{ maxHeight: 140, overflowY: "auto", border: "1px solid var(--c-border)", padding: "4px 8px" }}>
              {selectedAircraft.map(ac => (
                <div key={ac.id} style={{ fontSize: 11.5, fontFamily: "var(--font-mono)", color: "var(--c-text)", padding: "3px 0" }}>
                  {ac.name}
                </div>
              ))}
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="report-section__title">Sürü Adı (opsiyonel)</div>
            <input
              className="context-menu__input"
              placeholder="örn. Kuzey Devriyesi"
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") handleConfirm(); }}
              autoFocus
            />
            <div style={{ marginTop: 6, fontSize: 10, color: "var(--c-muted)" }}>
              Boş bırakılırsa varsayılan "SÜRÜ-N" etiketi kullanılır. Renk otomatik
              atanır ve asla çakışmaz (mevcut sürü renk mantığına bakın).
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>İptal</button>
          <button className="btn" onClick={handleConfirm}>
            <Icon name="check" size={13}/> Sürü Oluştur
          </button>
        </div>
      </div>
    </div>
  );
}
