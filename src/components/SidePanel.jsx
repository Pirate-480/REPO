// components/SidePanel.jsx
import { useState, useEffect } from "react";
import UnitDetailsPanel from "./UnitDetailsPanel.jsx";
import { measurementLabel } from "./MeasureLayer.jsx";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";

const MEASURE_MODES = [
  { id:"LINEAR", label:"Doğrusal", icon:"📏" },
  { id:"AREA",   label:"Alan",     icon:"📐" },
  { id:"CIRCLE", label:"Daire",    icon:"⭕" },
];

const TABS = [
  { key:"SURU",      label:"SÜRÜ" },
  { key:"TELEMETRI", label:"TELEMETRİ" },
  { key:"ALARM",     label:"ALARM" },
];

export default function SidePanel({
  acs, missions = [], selectedIds,
  selCount, movingCount, alertCount,
  onOpenReport, alertLogRef,
  onSelectMany = () => {},
  aircraftCount = 25,
  aircraftCountOptions = [],
  onAircraftCountChange = () => {},
  collapsed = false,
  onToggleCollapse = () => {},
  zones = [],
  onRemoveZone = () => {},
  onSaveDrawings = () => {},
  onLoadDrawings = () => {},
  zoneDrawActive = false,
  onToggleZoneDraw = () => {},
  routeDrawActive = false,
  onToggleRouteDraw = () => {},
  targets = [],
  onRemoveTarget = () => {},
  targetDrawActive = false,
  onToggleTargetDraw = () => {},
  measurements = [],
  onRemoveMeasurement = () => {},
  measureMode = "LINEAR",
  measureActive = false,
  onToggleMeasure = () => {},
  markers = [],
  onRemoveMarker = () => {},
  expanderOpen = false,
  onToggleExpander = () => {},
}) {
  const [tab, setTab] = useState("SURU");

  const handleSelectAll   = () => onSelectMany(acs.map(a => a.id));
  const handleSelectAlarm = () => onSelectMany(acs.filter(a => a.geofenceAlert || a.collisionAlert).map(a => a.id));
  const handleSelectLowBat = () => onSelectMany(acs.filter(a => a.battery < 20).map(a => a.id));

  if (collapsed) {
    return (
      <aside className="side-panel side-panel--collapsed">
        <div className="side-panel__header">
          <button className="side-panel__toggle" onClick={onToggleCollapse} title="Paneli Aç">▶</button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="side-panel">

      {/* ── Başlık ──────────────────────────────────────── */}
      <div className="side-panel__header">
        <div>
          <div className="side-panel__logo">GCS — v3.0</div>
          <div className="side-panel__title">Taktik Sürü Yönetimi</div>
        </div>
        <button className="side-panel__toggle" onClick={onToggleCollapse} title="Paneli Kapat">◀</button>
      </div>

      {/* ── Sekmeler ─────────────────────────────────────── */}
      <div className="side-tabs">
        {TABS.map(t => (
          <button key={t.key}
            className={`side-tab-btn ${tab === t.key ? "active" : ""}`}
            onClick={() => setTab(t.key)}>
            {t.label}
            {t.key === "ALARM" && alertCount > 0 && (
              <span className="side-tab-btn__badge">({alertCount})</span>
            )}
          </button>
        ))}
      </div>

      {tab === "SURU" && (
        <div className="side-tab-body">
          {/* ── Hızlı Seçim ───────────────────────────── */}
          <div className="quick-select-row">
            <button className="quick-select-btn" onClick={handleSelectAll}>Tümünü Seç</button>
            <button className="quick-select-btn" onClick={handleSelectAlarm}>Alarmlıları Seç</button>
            <button className="quick-select-btn" onClick={handleSelectLowBat}>Düşük Bataryalıları Seç</button>
            <button className="quick-select-btn" onClick={onOpenReport} title="Kara Kutu Raporu">⬛ Kara Kutu</button>
            <button className={`quick-select-btn ${expanderOpen ? "active" : ""}`} onClick={onToggleExpander} title="Zaman Çizelgesi">
              🕒 Zaman Çizelgesi
            </button>
          </div>

          {/* ── Bölge / Rota / Hedef Araçları ──────────────────── */}
          <div className="quick-select-row">
            <button
              className={`quick-select-btn ${zoneDrawActive ? "active" : ""}`}
              onClick={onToggleZoneDraw}
            >
              {zoneDrawActive ? "✕ Çizimi Bitir" : "▱ Yasak Bölge Çiz"}
            </button>
            <button
              className={`quick-select-btn ${routeDrawActive ? "active" : ""}`}
              onClick={onToggleRouteDraw}
              disabled={!routeDrawActive && selCount === 0}
              title={selCount === 0 ? "Önce uçak/sürü seçin" : ""}
            >
              {routeDrawActive ? "✕ Rota Çizimini İptal Et" : "✎ Özel Rota Çiz"}
            </button>
            <button
              className={`quick-select-btn ${targetDrawActive ? "active" : ""}`}
              onClick={onToggleTargetDraw}
            >
              {targetDrawActive ? "✕ Hedef Eklemeyi Bitir" : "🎯 Hedef"}
            </button>
          </div>

          {/* ── Cetvel (ölçüm) Araçları ─────────────────── */}
          <div className="quick-select-row">
            {MEASURE_MODES.map(mm => (
              <button
                key={mm.id}
                className={`quick-select-btn ${measureActive && measureMode === mm.id ? "active" : ""}`}
                onClick={() => onToggleMeasure(mm.id)}
                title={`Cetvel — ${mm.label}`}
              >
                {mm.icon} {mm.label}
              </button>
            ))}
          </div>

          {/* ── Çizimleri Kaydet / Yükle ─────────────────── */}
          <div className="quick-select-row">
            <button className="quick-select-btn" onClick={onSaveDrawings} title="Tüm çizimleri (bölge/rota/hedef) JSON olarak indir">
              💾 Çizimleri Kaydet
            </button>
            <button className="quick-select-btn" onClick={onLoadDrawings} title="Kaydedilmiş bir çizim dosyası yükle">
              📂 Çizimleri Yükle
            </button>
          </div>

          {/* ── Yasak Bölgeler ───────────────────────────── */}
          {zones.length > 0 && (
            <div className="mission-list" style={{ flex:"0 0 auto", maxHeight:140 }}>
              <div className="mission-list__title">Yasak Bölgeler</div>
              {zones.map(z => (
                <div key={z.id} className="mission-item" style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
                  <span className="mission-item__name">{z.id.replace("zone-", "BÖLGE-")}</span>
                  <span className="mission-item__count">{z.coordinates.length} nokta</span>
                  <button className="quick-select-btn" style={{ padding:"2px 7px" }} onClick={() => onRemoveZone(z.id)}>Sil</button>
                </div>
              ))}
            </div>
          )}

          {/* ── Hedefler ──────────────────────────────────── */}
          {targets.length > 0 && (
            <div className="mission-list" style={{ flex:"0 0 auto", maxHeight:140 }}>
              <div className="mission-list__title">Hedefler</div>
              {targets.map(t => {
                const level = TARGET_IMPORTANCE_LEVELS.find(l => l.id === t.properties.importance);
                return (
                  <div key={t.id} className="mission-item" style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:6 }}>
                    <span className="color-swatch" style={{ background:t.properties.color }}/>
                    <span className="mission-item__name" style={{ flex:1 }}>{t.properties.name || t.id}</span>
                    <span className="mission-item__count">{level?.label ?? "—"}</span>
                    <button className="quick-select-btn" style={{ padding:"2px 7px" }} onClick={() => onRemoveTarget(t.id)}>Sil</button>
                  </div>
                );
              })}
            </div>
          )}

          {/* ── Ölçümler ──────────────────────────────────── */}
          {measurements.length > 0 && (
            <div className="mission-list" style={{ flex:"0 0 auto", maxHeight:140 }}>
              <div className="mission-list__title">Ölçümler</div>
              {measurements.map(m => (
                <div key={m.id} className="mission-item" style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
                  <span className="mission-item__name">{m.id.replace("measurement-", "ÖLÇÜM-")}</span>
                  <span className="mission-item__count">{measurementLabel(m)}</span>
                  <button className="quick-select-btn" style={{ padding:"2px 7px" }} onClick={() => onRemoveMeasurement(m.id)}>Sil</button>
                </div>
              ))}
            </div>
          )}

          {/* ── Yer İşaretleri ────────────────────────────── */}
          {markers.length > 0 && (
            <div className="mission-list" style={{ flex:"0 0 auto", maxHeight:140 }}>
              <div className="mission-list__title">Yer İşaretleri</div>
              {markers.map(mk => (
                <div key={mk.id} className="mission-item" style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
                  <span className="mission-item__name">{mk.properties.label || mk.id.replace("marker-", "İŞARET-")}</span>
                  <button className="quick-select-btn" style={{ padding:"2px 7px" }} onClick={() => onRemoveMarker(mk.id)}>Sil</button>
                </div>
              ))}
            </div>
          )}

          {/* ── Stat Kartları ─────────────────────────── */}
          <div className="stat-grid">
            <div className="stat-card">
              <div className="stat-card__label">Toplam</div>
              <div className="stat-card__value accent">{acs.length}</div>
            </div>
            <div className={`stat-card ${selCount > 0 ? "danger" : ""}`}>
              <div className="stat-card__label">Seçili</div>
              <div className={`stat-card__value ${selCount > 0 ? "danger" : ""}`}>{selCount}</div>
            </div>
            <div className={`stat-card ${movingCount > 0 ? "warning" : "success"}`}>
              <div className="stat-card__label">İntikalde</div>
              <div className={`stat-card__value ${movingCount > 0 ? "warning" : "success"}`}>{movingCount}</div>
            </div>
            <div className={`stat-card ${alertCount > 0 ? "danger" : ""}`}>
              <div className="stat-card__label">Alarm</div>
              <div className={`stat-card__value ${alertCount > 0 ? "danger" : ""}`}>{alertCount}</div>
            </div>
          </div>

          {/* ── Uçak Sayısı Seçimi ────────────────────── */}
          <div className="count-selector">
            <div className="count-selector__label">Uçak Sayısı</div>
            <div className="count-selector__buttons">
              {aircraftCountOptions.map(count => (
                <button key={count}
                  className={`count-selector-btn ${aircraftCount === count ? "active" : ""}`}
                  onClick={() => onAircraftCountChange(count)}>
                  {count}
                </button>
              ))}
            </div>
          </div>

          {/* ── Aktif Görevler ─────────────────────────── */}
          <MissionList missions={missions} />
        </div>
      )}

      {tab === "TELEMETRI" && (
        <div className="side-tab-body">
          {selCount > 0 ? (
            <UnitDetailsPanel selectedIds={selectedIds} displayData={acs} missions={missions} />
          ) : (
            <div className="tab-empty-msg">Seçili birim yok</div>
          )}
        </div>
      )}

      {tab === "ALARM" && (
        <div className="side-tab-body">
          <AlertStrip logRef={alertLogRef} full max={50} />
        </div>
      )}
    </aside>
  );
}

// ── Aktif Görevler ─────────────────────────────────────────────
function formatEta(seconds) {
  if (!seconds || seconds <= 0 || !isFinite(seconds)) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m}dk ${s}sn` : `${s}sn`;
}

function MissionList({ missions }) {
  const active = missions.filter(m => m.status === "ACTIVE");

  if (active.length === 0) {
    return <div className="tab-empty-msg">Aktif görev yok</div>;
  }

  return (
    <div className="mission-list">
      <div className="mission-list__title">Aktif Görevler</div>
      {active.map(m => (
        <div key={m.id} className="mission-item">
          <div className="mission-item__header">
            <span className="mission-item__name">GÖREV-{m.id}</span>
            <span className="mission-item__count">{m.aircraftCount} uçak</span>
          </div>
          <div className="mission-item__sub">
            {m.target[0].toFixed(4)}, {m.target[1].toFixed(4)}
          </div>
          <div className="mission-item__progress-bar">
            <div className="mission-item__progress-fill" style={{ width:`${Math.round(m.progress * 100)}%` }}/>
          </div>
          <div className="mission-item__footer">
            <span>%{Math.round(m.progress * 100)}</span>
            <span>ETA: {formatEta(m.etaSeconds)}</span>
          </div>
        </div>
      ))}
    </div>
  );
}


function AlertStrip({ logRef, full = false, max = 6 }) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const t = setInterval(
      () => setItems([...(logRef.current || [])].slice(-max).reverse()), 500
    );
    return () => clearInterval(t);
  }, [logRef, max]);

  if (!items.length) {
    return full ? <div className="tab-empty-msg">Aktif alarm yok</div> : null;
  }
  return (
    <div className={`alert-strip ${full ? "alert-strip--full" : ""}`}>
      {items.map((a, i) => (
        <div key={i} className={`alert-item ${a.type}`}>
          <span>{a.msg}</span>
          <span className="alert-item__time">{a.time}</span>
        </div>
      ))}
    </div>
  );
}