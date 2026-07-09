// components/FormationBar.jsx
// Üst komut çubuğu — sadece bir seçim varken görünür.
// Tekil seçim: uçak adı + telemetri özeti.
// Çoklu seçim: + formasyon modları.

import { FORMATION_MODES } from "../services/TelemetryData.js";
import Icon from "./icons/Icon.jsx";

export default function FormationBar({
  selectedIds,      // Set<number>
  singleAc,         // aircraft | null
  activeFormation,  // string
  onFormationChange,// (mode) => void
  onRTB,            // () => void
  onClear,          // () => void
  onDisbandSwarm,   // () => void
  onOpenSwarmCreate,// () => void — opens SwarmCreateModal.jsx
  diveEnabled,      // boolean
  onToggleDive,     // () => void
}) {
  const count = selectedIds.size;
  if (count === 0) return null;

  return (
    <div className="command-bar">

      {/* Left: selection summary */}
      <div className="command-bar__info">
        <span className="command-bar__swatch" style={{ background:"var(--c-accent)" }}/>
        <span className="command-bar__label">
          {singleAc ? singleAc.name : `${count} Birim Seçili`}
        </span>
        {singleAc && (
          <span className={`command-bar__count ${singleAc.battery < 20 ? "warn" : ""}`}>
            {singleAc.battery.toFixed(0)}%
            &nbsp;·&nbsp;{singleAc.speed} km/h
            &nbsp;·&nbsp;{singleAc.altitude.toLocaleString()} FT
            &nbsp;·&nbsp;HDG {singleAc.heading}°
          </span>
        )}
      </div>

      {/* Center: formation — shown at 2+ selected */}
      {count > 1 && (
        <div className="command-bar__formations">
          <span className="command-bar__section-label">FORMASYON</span>
          {FORMATION_MODES.map(fm => (
            <button
              key={fm.id}
              className={`formation-btn ${activeFormation === fm.id ? "active" : ""}`}
              onClick={() => onFormationChange(fm.id)}
              title={fm.label}
            >
              <span className="formation-btn__icon">{fm.icon}</span>
              <span className="formation-btn__label">{fm.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Sağ: eylem butonları — 2+ İHA'yı birlikte göndermek dispatchRoute
          üzerinden zaten otomatik bir sürü kurar (bkz. useSimulationEngine.js),
          ama "Sürü Oluştur" kullanıcının uçakları hareket etmeden ÖNCE
          (hâlâ parktayken) açıkça gruplamasını sağlar — dispatchRoute daha
          sonra o grubun swarmId'sini ÜZERİNE YAZMADAN korur. */}
      <div className="command-bar__actions">
        <button
          className="cmd-btn ghost"
          onClick={onOpenSwarmCreate}
          disabled={count < 2}
          title={count < 2 ? "En az 2 birim seçin" : "Seçili birimleri bir sürüye grupla"}
        >
          <Icon name="plus" size={13}/> Sürü Oluştur
        </button>
        <button className="cmd-btn ghost" onClick={onDisbandSwarm} title="Seçili İHA'ları sürülerinden çıkar ve nötrle">
          <Icon name="hexagon-outline" size={13}/> Sürüyü Dağıt
        </button>
        <button
          className={`cmd-btn ghost ${diveEnabled ? "active" : ""}`}
          onClick={onToggleDive}
          title="Seçili birim(ler) şimdi 25°'de dalışa geçerse nereye/ne zaman çarpacağını göster/gizle"
        >
          <Icon name="dive" size={13}/> Dalış Tahmini
        </button>
        <button className="cmd-btn warn" onClick={onRTB}><Icon name="rtb" size={13}/> Üsse Dön</button>
        <button className="cmd-btn ghost" onClick={onClear}><Icon name="close" size={13}/> Temizle</button>
      </div>

      <div className="command-bar__hint">ORTA TIK → Noktaya Gönder</div>
    </div>
  );
}
