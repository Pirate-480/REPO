import Icon from "./icons/Icon.jsx";

export default function BlackboxReport({ log, onClose, onDownload }) {
  if (!log) return null;
  const totalAlerts  = log.alerts.length;
  const dangerAlerts = log.alerts.filter(a => a.type === "danger").length;
  const warnAlerts   = log.alerts.filter(a => a.type === "warning").length;
  const durationMs   = Date.now() - log.startTime;
  const durationMin  = Math.floor(durationMs / 60000);
  const durationSec  = Math.floor((durationMs % 60000) / 1000);
  const startStr     = new Date(log.startTime).toLocaleTimeString("en-GB", { hour12: false });
  const now          = new Date().toLocaleTimeString("en-GB", { hour12: false });

  return (
    <div className="modal-overlay">
      <div className="modal-box">
        <div className="modal-header">
          <span className="modal-title"><Icon name="blackbox"/> KARA KUTU — UÇUŞ ÖZETİ</span>
          <button className="modal-close" onClick={onClose}>KAPAT</button>
        </div>
        <div className="modal-body">
          <div className="report-section">
            <div className="report-section__title">Operasyon Bilgisi</div>
            <div className="report-row"><span className="report-row__label">Başlangıç</span><span className="report-row__val">{startStr}</span></div>
            <div className="report-row"><span className="report-row__label">Bitiş</span><span className="report-row__val">{now}</span></div>
            <div className="report-row"><span className="report-row__label">Süre</span><span className="report-row__val">{durationMin}dk {durationSec}sn</span></div>
            <div className="report-row"><span className="report-row__label">Toplam Kayıt</span><span className="report-row__val">{log.records.length}</span></div>
          </div>
          <div className="report-section">
            <div className="report-section__title">Uyarı Özeti</div>
            <div className="report-row"><span className="report-row__label">Toplam Uyarı</span><span className="report-row__val">{totalAlerts}</span></div>
            <div className="report-row"><span className="report-row__label">Kritik</span><span className={`report-row__val ${dangerAlerts > 0 ? "crit" : ""}`}>{dangerAlerts}</span></div>
            <div className="report-row"><span className="report-row__label">Uyarı</span><span className={`report-row__val ${warnAlerts > 0 ? "warn" : ""}`}>{warnAlerts}</span></div>
          </div>
          <div className="report-section">
            <div className="report-section__title">Uçak Özeti</div>
            {log.aircraftSummary.map(ac => (
              <div key={ac.name} className="report-row">
                <span className="report-row__label">{ac.name}</span>
                <span className="report-row__val" style={{fontSize:"11px"}}>
                  Pil:{ac.finalBattery.toFixed(0)}% | Hız:{ac.avgSpeed}km/h | RTB:{ac.rtbCount}x
                </span>
              </div>
            ))}
          </div>
          {log.alerts.length > 0 && (
            <div className="report-section">
              <div className="report-section__title">Son Uyarılar</div>
              {log.alerts.slice(-10).reverse().map((a, i) => (
                <div key={i} className={`alert-item ${a.type}`} style={{marginBottom:3}}>
                  <span>{a.msg}</span>
                  <span className="alert-item__time">{a.time}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onDownload}>Download JSON</button>
          <button className="btn danger" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}