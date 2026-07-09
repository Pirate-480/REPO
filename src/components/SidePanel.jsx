// components/SidePanel.jsx
import { useState, useEffect } from "react";
import UnitDetailsPanel from "./UnitDetailsPanel.jsx";
import { measurementLabel } from "./MeasureLayer.jsx";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";
import Icon from "./icons/Icon.jsx";

const MEASURE_MODES = [
  { id:"LINEAR", label:"Doğrusal", icon:"measure-linear" },
  { id:"AREA",   label:"Alan",     icon:"measure-area" },
  { id:"CIRCLE", label:"Daire",    icon:"measure-circle" },
];

// TELEMETRİ ve ALARM sekmeleri şimdilik kaldırıldı (kullanıcı isteği) — geri
// eklenmesi gerekirse buraya {key:"TELEMETRI",...}/{key:"ALARM",...} eklemek yeterli.
const TABS = [
  { key:"SURU", label:"SÜRÜ" },
];

const DATA_SOURCES = [
  { id:"SIM", label:"Simülasyon" },
  { id:"WS",  label:"Canlı (WS)" },
];

const WS_STATUS_META = {
  IDLE:         { color:"#5b6472", label:"Beklemede" },
  CONNECTING:   { color:"#f5a623", label:"Bağlanıyor…" },
  OPEN:         { color:"#3ddc84", label:"Bağlı" },
  RECONNECTING: { color:"#f5a623", label:"Yeniden bağlanıyor…" },
  CLOSED:       { color:"#ff3b55", label:"Bağlantı yok" },
  // useHybridEngine.js — gerçek backend mission planlaması/beklemesi başarısız olduğunda.
  FAILED:       { color:"#ff3b55", label:"Görev başarısız" },
};

export default function SidePanel({
  acs, missions = [],
  selCount, movingCount, alertCount,
  onOpenReport, alertLogRef,
  onSelectMany = () => {},
  aircraftCount = 25,
  aircraftCountOptions = [],
  onAircraftCountChange = () => {},
  dataSource = "SIM",
  onDataSourceChange = () => {},
  wsStatus = "IDLE",
  collapsed = false,
  onToggleCollapse = () => {},
  onSaveDrawings = () => {},
  onLoadDrawings = () => {},
  selectTool = {},
  zoneTool = {},
  routeTool = {},
  targetTool = {},
  measureTool = {},
  markerTool = {},
  expanderOpen = false,
  onToggleExpander = () => {},
  weatherRef,
  onCenterAircraft = () => {},
  followAircraftId = null,
  onToggleFollow = () => {},
  onOpenSwapModal = () => {},
}) {
  // Her araç hook'unun (useZoneTool, useRouteTool, ...) döndürdüğü kohezif
  // obje burada, JSX gövdesini değiştirmeden eski düz değişken adlarına açılır.
  const { active: selectToolActive = false, toggle: onToggleSelectTool = () => {} } = selectTool;
  const {
    items: zones = [], remove: onRemoveZone = () => {}, edit: onEditZone = () => {},
    active: zoneDrawActive = false, toggleDraw: onToggleZoneDraw = () => {},
  } = zoneTool;
  const {
    items: routes = [], remove: onRemoveRoute = () => {}, edit: onEditRoute = () => {},
    active: routeDrawActive = false, toggleDraw: onToggleRouteDraw = () => {},
  } = routeTool;
  const {
    items: targets = [], remove: onRemoveTarget = () => {},
    active: targetDrawActive = false, toggleDraw: onToggleTargetDraw = () => {},
  } = targetTool;
  const {
    items: measurements = [], remove: onRemoveMeasurement = () => {}, mode: measureMode = "LINEAR",
    active: measureActive = false, toggleDraw: onToggleMeasure = () => {},
  } = measureTool;
  const { items: markers = [], remove: onRemoveMarker = () => {} } = markerTool;

  const [tab, setTab] = useState("SURU");
  // Ana araç ikonlarından (Cetvel/Çiz) hangisinin alt-mod satırı açık —
  // null | "CETVEL" | "CIZ". Sadece görsel bir açılır-satır durumu, gerçek
  // aktif mod zoneDrawActive/routeDrawActive/measureActive prop'larından okunur.
  const [openFlyout, setOpenFlyout] = useState(null);
  // İkincil bilgi panelleri (Uçak Sayısı / Bilgiler) — hangisi açık: null | "COUNT" | "INFO"
  const [openPanel, setOpenPanel] = useState(null);

  // interactionMode DIŞARIDAN (sağ-tık iptal, başka bir aracın toggle'ı, vb.)
  // NORMAL'e dönerse — yani ne bölge/rota çizimi ne de cetvel aktifken — açık
  // kalmış bir flyout artık YANLIŞ bir izlenim verir (kullanıcı "Çiz" alt-modu
  // görünüyor ama hiçbir çizim aracı aktif değil sanır). Bu, tek gerçek
  // aktiflik kaynağı (useInteractionMode) ile bu panelin salt-görsel
  // openFlyout state'i arasındaki TEK eşitsizlik noktasıydı (bkz. eksikler.md
  // #9 / proje raporu) — kullanıcının kendi tıklamasıyla kapatma zaten çalışıyordu,
  // bu sadece DIŞARIDAN gelen mod değişikliklerini yakalıyor.
  useEffect(() => {
    if (!zoneDrawActive && !routeDrawActive && !measureActive) setOpenFlyout(null);
  }, [zoneDrawActive, routeDrawActive, measureActive]);

  const handleSelectAll   = () => onSelectMany(acs.map(a => a.id));
  const handleSelectAlarm = () => onSelectMany(acs.filter(a => a.geofenceAlert || a.collisionAlert).map(a => a.id));
  const handleSelectLowBat = () => onSelectMany(acs.filter(a => a.battery < 20).map(a => a.id));

  // Daraltılmışken (collapsed) bir araç ikonuna basmak paneli de otomatik
  // genişletir — flyout/panel içeriği gerçek genişlik/okunur metin gerektirir,
  // 44px'lik dar rayda sıkışıp görünmez/okunmaz hale gelmemeli.
  const expandIfCollapsed = () => { if (collapsed) onToggleCollapse(); };

  const handleSelectToolClick = () => { setOpenFlyout(null); onToggleSelectTool(); };
  const handleCetvelMainClick = () => { expandIfCollapsed(); setOpenFlyout(f => f === "CETVEL" ? null : "CETVEL"); };
  const handleCizMainClick    = () => { expandIfCollapsed(); setOpenFlyout(f => f === "CIZ" ? null : "CIZ"); };
  const handleHedefClick      = () => { setOpenFlyout(null); onToggleTargetDraw(); };
  const handleExpanderClick   = () => { expandIfCollapsed(); setOpenFlyout(null); onToggleExpander(); };
  const handleMeasureSubClick = (id) => { setOpenFlyout(null); onToggleMeasure(id); };
  const handleZoneSubClick    = () => { setOpenFlyout(null); onToggleZoneDraw(); };
  const handleRouteSubClick   = () => { setOpenFlyout(null); onToggleRouteDraw(); };
  const handleOpenCount       = () => { expandIfCollapsed(); setOpenPanel(p => p === "COUNT" ? null : "COUNT"); };
  const handleOpenInfo        = () => { expandIfCollapsed(); setOpenPanel(p => p === "INFO" ? null : "INFO"); };

  // Daraltılmışken ikon+tooltip (kompakt ray, referans görseldeki gibi);
  // genişletilmişken ikon+PARLAK GÖRÜNÜR METİN (tooltip'e güvenmeden okunur).
  const btnCls = (extra = "") => `tool-icon-btn ${!collapsed ? "tool-icon-btn--labeled" : ""} ${extra}`.trim();
  const Label = ({ children }) => !collapsed && <span className="tool-icon-btn__label">{children}</span>;

  // Ana araç rayı (Seç/Cetvel/Hedef/Çiz/Expander + ikincil ikonlar + alt-mod
  // flyout'ları) — daraltılmış (collapsed) haldeyken de görünür/tıklanabilir
  // olmalı; sadece liste/panel gövdeleri (bölgeler, hedefler, stat kartları vb.)
  // daraltılmışken gizlenir, çünkü onlar için gerçek genişlik gerekir.
  const toolIconRail = (
    <>
      <div className="tool-icon-row">
        <button className={btnCls(selectToolActive ? "active" : "")} data-tool="select" onClick={handleSelectToolClick} title="Seç">
          <Icon name="select"/><Label>Seç</Label>
        </button>
        <button className={btnCls(measureActive ? "active" : "")} data-tool="ruler" onClick={handleCetvelMainClick} title="Cetvel">
          <Icon name="ruler"/><Label>Cetvel</Label>
        </button>
        <button className={btnCls(targetDrawActive ? "active" : "")} data-tool="target" onClick={handleHedefClick} title="Hedef">
          <Icon name="target"/><Label>Hedef</Label>
        </button>
        <button className={btnCls((zoneDrawActive || routeDrawActive) ? "active" : "")} data-tool={zoneDrawActive ? "zone" : "route"} onClick={handleCizMainClick} title="Çiz">
          <Icon name="draw"/><Label>Çiz</Label>
        </button>
        <button className={btnCls(expanderOpen ? "active" : "")} data-tool="expander" onClick={handleExpanderClick} title="Expander — Zaman Çizelgesi">
          <Icon name="expander"/><Label>Expander</Label>
        </button>
      </div>

      {openFlyout === "CETVEL" && (
        <div className="tool-flyout-row">
          {MEASURE_MODES.map(mm => (
            <button
              key={mm.id}
              className={btnCls(measureActive && measureMode === mm.id ? "active" : "")}
              data-tool="ruler"
              onClick={() => handleMeasureSubClick(mm.id)}
              title={mm.label}
            >
              <Icon name={mm.icon}/><Label>{mm.label}</Label>
            </button>
          ))}
        </div>
      )}

      {openFlyout === "CIZ" && (
        <div className="tool-flyout-row">
          <button className={btnCls(zoneDrawActive ? "active" : "")} data-tool="zone" onClick={handleZoneSubClick} title="Yasak Bölge Çiz">
            <Icon name="poly-shape"/><Label>Yasak Bölge</Label>
          </button>
          <button
            className={btnCls(routeDrawActive ? "active" : "")}
            data-tool="route"
            onClick={handleRouteSubClick}
            title={selCount === 0 ? "Rota çiz (seçim yokken de kaydedilir, sonra atanabilir)" : "Özel Rota Çiz"}
          >
            <Icon name="route"/><Label>Özel Rota</Label>
          </button>
        </div>
      )}

      {/* ── İkincil işlemler — ikon + (genişkende) görünür metin ── */}
      <div className="tool-icon-row">
        <button className={btnCls()} onClick={handleSelectAll} title="Tümünü Seç"><Icon name="checkall"/><Label>Tümünü Seç</Label></button>
        <button className={btnCls()} onClick={handleSelectAlarm} title="Alarmlıları Seç"><Icon name="warning"/><Label>Alarmlıları Seç</Label></button>
        <button className={btnCls()} onClick={handleSelectLowBat} title="Düşük Bataryalıları Seç"><Icon name="battery-low"/><Label>Düşük Batarya</Label></button>
        <button className={btnCls()} onClick={onOpenReport} title="Kara Kutu Raporu"><Icon name="blackbox"/><Label>Kara Kutu</Label></button>
        <button className={btnCls()} onClick={onSaveDrawings} title="Çizimleri Kaydet"><Icon name="save"/><Label>Kaydet</Label></button>
        <button className={btnCls()} onClick={onLoadDrawings} title="Çizimleri Yükle"><Icon name="load"/><Label>Yükle</Label></button>
        <button className={btnCls(openPanel === "COUNT" ? "active" : "")} onClick={handleOpenCount} title="Uçak Sayısı">
          <Icon name="hash"/><Label>Uçak Sayısı</Label>
        </button>
        <button className={btnCls(openPanel === "INFO" ? "active" : "")} onClick={handleOpenInfo} title="Bilgiler">
          <Icon name="chart"/><Label>Bilgiler</Label>
        </button>
      </div>

      {/* COUNT/INFO gövdeleri gerçek genişlik gerektirir — daraltılmış (44px)
          rayda göstermek yerine, kullanıcı önce paneli açmalı. */}
      {openPanel === "COUNT" && !collapsed && (
        <div className="count-selector" style={dataSource === "WS" ? { opacity: 0.45, pointerEvents: "none" } : undefined}>
          <div className="count-selector__label">
            Uçak Sayısı {dataSource === "WS" && "(sunucu tarafından belirlenir)"}
          </div>
          <div className="count-selector__buttons">
            {aircraftCountOptions.map(count => (
              <button key={count}
                className={`count-selector-btn ${aircraftCount === count ? "active" : ""}`}
                onClick={() => onAircraftCountChange(count)}
                disabled={dataSource === "WS"}>
                {count}
              </button>
            ))}
          </div>
        </div>
      )}

      {openPanel === "INFO" && !collapsed && (
        <>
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

          <div className="count-selector">
            <div className="count-selector__label">
              Veri Kaynağı
              {dataSource === "WS" && (
                <span style={{ marginLeft: 8, fontSize: 10, opacity: 0.85 }}>
                  <span style={{
                    display: "inline-block", width: 7, height: 7, borderRadius: "50%",
                    background: (WS_STATUS_META[wsStatus] ?? WS_STATUS_META.IDLE).color,
                    marginRight: 4,
                  }}/>
                  {(WS_STATUS_META[wsStatus] ?? WS_STATUS_META.IDLE).label}
                </span>
              )}
            </div>
            <div className="count-selector__buttons">
              {DATA_SOURCES.map(src => (
                <button key={src.id}
                  className={`count-selector-btn ${dataSource === src.id ? "active" : ""}`}
                  onClick={() => onDataSourceChange(src.id)}>
                  {src.label}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </>
  );

  if (collapsed) {
    return (
      <aside className="side-panel side-panel--collapsed">
        <div className="side-panel__header">
          <button className="side-panel__toggle" onClick={onToggleCollapse} title="Paneli Aç">▶</button>
        </div>
        {toolIconRail}
      </aside>
    );
  }

  return (
    <aside className="side-panel">

      {/* ── Başlık ──────────────────────────────────────── */}
      <div className="side-panel__header">
        <div>
          <div className="side-panel__logo">GCS — v4.0</div>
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
          {toolIconRail}

          {/* ── Yasak Bölgeler ───────────────────────────── */}
          {zones.length > 0 && (
            <div className="mission-list" style={{ flex:"0 0 auto", maxHeight:140 }}>
              <div className="mission-list__title">Yasak Bölgeler</div>
              {zones.map(z => (
                <div key={z.id} className="mission-item" style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:6, cursor:"pointer" }}
                  onClick={() => onEditZone(z.id)}>
                  <span className="color-swatch" style={{ background:z.properties.color }}/>
                  <span className="mission-item__name" style={{ flex:1 }}>{z.properties.name || z.id.replace("zone-", "BÖLGE-")}</span>
                  <span className="mission-item__count">{z.coordinates.length} nokta</span>
                  <button className="quick-select-btn" style={{ padding:"2px 7px" }} onClick={(e) => { e.stopPropagation(); onRemoveZone(z.id); }}>Sil</button>
                </div>
              ))}
            </div>
          )}

          {/* ── Rotalar ──────────────────────────────────── */}
          {routes.length > 0 && (
            <div className="mission-list" style={{ flex:"0 0 auto", maxHeight:140 }}>
              <div className="mission-list__title">Rotalar</div>
              {routes.map(r => (
                <div key={r.id} className="mission-item" style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:6, cursor:"pointer" }}
                  onClick={() => onEditRoute(r.id)}>
                  <span className="mission-item__name" style={{ flex:1 }}>{r.properties.name || r.id.replace("route-", "ROTA-")}</span>
                  <span className="mission-item__count">{r.coordinates.length} nokta</span>
                  <button className="quick-select-btn" style={{ padding:"2px 7px" }} onClick={(e) => { e.stopPropagation(); onRemoveRoute(r.id); }}>Sil</button>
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

          {/* ── Aktif Görevler ─────────────────────────── */}
          <MissionList missions={missions} />

          {/* ── Seçili unsur(lar)ın detay paneli — TELEMETRİ sekmesi
              kaldırıldığından (bkz. TABS yorumu) burada, seçim varken
              doğrudan SÜRÜ sekmesinin altında gösterilir. ── */}
          {selCount > 0 && (
            <UnitDetailsPanel
              displayData={acs} missions={missions} targets={targets} markers={markers}
              weatherRef={weatherRef} onCenterAircraft={onCenterAircraft} onOpenSwapModal={onOpenSwapModal}
              followAircraftId={followAircraftId} onToggleFollow={onToggleFollow}
            />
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