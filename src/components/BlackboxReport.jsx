import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

export default function BlackboxReport({ log, onClose, onDownload }) {
  useEscapeToClose(onClose);
  if (!log) return null;
  const totalAlerts  = log.alerts.length;
  const dangerAlerts = log.alerts.filter(a => a.type === "danger").length;
  const warnAlerts   = log.alerts.filter(a => a.type === "warning").length;
  const durationMs   = log.endTime - log.startTime;
  const durationMin  = Math.floor(durationMs / 60000);
  const durationSec  = Math.floor((durationMs % 60000) / 1000);
  const startStr     = new Date(log.startTime).toLocaleTimeString("en-GB", { hour12: false });
  const endStr       = new Date(log.endTime).toLocaleTimeString("en-GB", { hour12: false });

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Black box flight summary">
        <div className="modal-header">
          <span className="modal-title"><Icon name="blackbox"/> BLACK BOX — FLIGHT SUMMARY</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close black box report"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-section">
            <div className="report-section__title">Operation Info</div>
            <div className="report-row"><span className="report-row__label">Start</span><span className="report-row__val">{startStr}</span></div>
            <div className="report-row"><span className="report-row__label">End</span><span className="report-row__val">{endStr}</span></div>
            <div className="report-row"><span className="report-row__label">Duration</span><span className="report-row__val">{durationMin}m {durationSec}s</span></div>
            <div className="report-row"><span className="report-row__label">Total Records</span><span className="report-row__val">{log.records.length}</span></div>
          </div>
          <div className="report-section">
            <div className="report-section__title">Alert Summary</div>
            <div className="report-row"><span className="report-row__label">Total Alerts</span><span className="report-row__val">{totalAlerts}</span></div>
            <div className="report-row"><span className="report-row__label">Critical</span><span className={`report-row__val ${dangerAlerts > 0 ? "crit" : ""}`}>{dangerAlerts}</span></div>
            <div className="report-row"><span className="report-row__label">Warning</span><span className={`report-row__val ${warnAlerts > 0 ? "warn" : ""}`}>{warnAlerts}</span></div>
          </div>
          <div className="report-section">
            <div className="report-section__title">Aircraft Summary</div>
            {log.aircraftSummary.map(ac => (
              <div key={ac.name} className="report-row">
                <span className="report-row__label">{ac.name}</span>
                <span className="report-row__val" style={{fontSize:"11px"}}>
                  Battery:{ac.finalBattery.toFixed(0)}% | Speed:{ac.avgSpeed}km/h | RTB:{ac.rtbCount}x
                </span>
              </div>
            ))}
          </div>
          {log.alerts.length > 0 && (
            <div className="report-section">
              <div className="report-section__title">Recent Alerts</div>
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
