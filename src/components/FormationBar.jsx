// components/FormationBar.jsx
// Üst komut çubuğu — sadece seçim varsa görünür
// Tekil seçim: uçak adı + telemetri özeti
// Çoklu seçim: + formasyon modları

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
  onOpenSwarmCreate,// () => void — SwarmCreateModal.jsx'i açar (bkz. eksikler.md #8)
  diveEnabled,      // boolean
  onToggleDive,     // () => void
}) {
  const count = selectedIds.size;
  if (count === 0) return null;

  return (
    <div className="command-bar">

      {/* Sol: seçim özeti */}
      <div className="command-bar__info">
        <span className="command-bar__swatch" style={{ background:"#00c2ff" }}/>
        <span className="command-bar__label">
          {singleAc ? singleAc.name : `${count} Unsur Seçili`}
        </span>
        {singleAc && (
          <span className={`command-bar__count ${singleAc.battery < 20 ? "warn" : ""}`}>
            {singleAc.battery.toFixed(0)}%
            &nbsp;·&nbsp;{singleAc.speed} km/s
            &nbsp;·&nbsp;{singleAc.altitude.toLocaleString()} FT
            &nbsp;·&nbsp;HDG {singleAc.heading}°
          </span>
        )}
      </div>

      {/* Orta: formasyon — 2+ seçimde */}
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

      {/* Sağ: eylem butonları — 2+ HA birlikte gönderildiğinde dispatchRoute
          zaten otomatik sürü oluşturur (bkz. useSimulationEngine.js), ama
          "Sürü Oluştur" kullanıcının uçaklar HENÜZ HAREKET ETMEDEN (park
          hâlindeyken) açıkça bir grup kurmasını sağlar — dispatchRoute daha
          sonra bu grubun swarmId'sini korur, üzerine yazmaz. */}
      <div className="command-bar__actions">
        <button
          className="cmd-btn ghost"
          onClick={onOpenSwarmCreate}
          disabled={count < 2}
          title={count < 2 ? "En az 2 unsur seçin" : "Seçili unsurları bir sürü olarak grupla"}
        >
          <Icon name="plus" size={13}/> Sürü Oluştur
        </button>
        <button className="cmd-btn ghost" onClick={onDisbandSwarm} title="Seçili HA'ları sürüden çıkarıp nötr yap">
          <Icon name="hexagon-outline" size={13}/> Sürüyü Dağıt
        </button>
        <button
          className={`cmd-btn ghost ${diveEnabled ? "active" : ""}`}
          onClick={onToggleDive}
          title="Seçili unsur(lar) şimdi 25° ile dalışa geçseydi nereye/ne zaman çarpacağını haritada göster/gizle"
        >
          <Icon name="dive" size={13}/> Dalış Tahmini
        </button>
        <button className="cmd-btn warn" onClick={onRTB}><Icon name="rtb" size={13}/> Üsse Dönüş</button>
        <button className="cmd-btn ghost" onClick={onClear}><Icon name="close" size={13}/> Temizle</button>
      </div>

      <div className="command-bar__hint">ORTA TIK → Hedefe Gönder</div>
    </div>
  );
}