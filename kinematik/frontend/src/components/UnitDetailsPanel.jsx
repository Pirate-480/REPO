// components/UnitDetailsPanel.jsx
// Sol panelin alt kısmı — seçili birim(ler)in detay verisi
// Tekil: detaylı metrikler
// Çoklu: özet tablo

import { useState } from "react";
import { RTB_BATTERY_THRESHOLD, LOW_SIGNAL_THRESHOLD, ATATURK_COORDS, ADANA_COORDS } from "../services/TelemetryData.js";
import { TICK_MS, BATTERY_DRAIN_PER_TICK } from "../engine/simulationEngine.js";

export default function UnitDetailsPanel({ selectedIds, displayData, missions = [] }) {
  // displayData'dan doğrudan ac.selected oku — Set eşleşme gecikmesi olmaz
  const selected = displayData.filter(a => a.selected);
  const count    = selected.length;
  if (count === 0) return null;

  const single = count === 1 ? selected[0] : null;

  return (
    <div className="telemetry-panel">
      {single ? (
        <AircraftCard ac={single} missions={missions}/>
      ) : (
        <MultiSummary aircraft={selected} missions={missions}/>
      )}
    </div>
  );
}

// Öklid derece mesafesini kabaca km'ye çevirir (1° ≈ 111km) — geoDist ile aynı formül
function distKm(a, b) {
  const dl = a[0] - b[0], dn = a[1] - b[1];
  return Math.sqrt(dl * dl + dn * dn) * 111;
}

function originBaseCoords(origin) {
  return origin === "ADANA" ? ADANA_COORDS : ATATURK_COORDS;
}

// RTB eşiğine kadar kalan tahmini süre (dk) — gerçek tükenme hızından (BATTERY_DRAIN_PER_TICK) hesaplanır
function estimateBatteryMinutes(battery) {
  const remaining = battery - RTB_BATTERY_THRESHOLD;
  if (remaining <= 0) return 0;
  const ticksLeft = remaining / BATTERY_DRAIN_PER_TICK;
  return (ticksLeft * TICK_MS) / 1000 / 60;
}

// ── Tek uçak için tam telemetri kartı ─────────────────────────
// Hem tekil seçimde hem çoklu seçimin her satırında (aynı, eksiksiz veriyle)
// kullanılır — "seçilen tüm uçakların verisine erişilebilmeli" isteği burada
// karşılanıyor: özet tablo değil, her uçak için tam kart.
function AircraftCard({ ac, missions, title = "Aktif Telemetri" }) {
  const batClass = ac.battery < RTB_BATTERY_THRESHOLD ? "crit" : ac.battery < 25 ? "warn" : "";
  const sigClass = ac.signalStrength < LOW_SIGNAL_THRESHOLD ? "crit"
                 : ac.signalStrength < 50 ? "warn" : "good";
  const status   = ac.geofenceAlert  ? "SINIR İHLALİ"
                 : ac.collisionAlert ? "KRİTİK MESAFE"
                 : ac.rtb            ? "ÜSSE DÖNÜŞ"
                 : ac.moving         ? "İNTİKALDE"
                 :                     "MEVZİDE";

  const activeMission = missions.find(m => m.status === "ACTIVE" && m.aircraftIds.includes(ac.id));

  return (
    <>
      {title && <div className="telemetry-panel__title">{title}</div>}
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8 }}>
        <div className="telemetry-panel__name">{ac.name}</div>
        <span className={`popup-badge ${ac.rtb?"rtb":ac.moving?"moving":"idle"}`}>
          {status}
        </span>
      </div>

      <div className="telemetry-panel__grid">
        <Metric label="Hız"    value={ac.speed}                  unit=" km/s"/>
        <Metric label="İrtifa" value={ac.altitude.toLocaleString()} unit=" FT"/>
        <Metric label="Batarya" value={`${ac.battery.toFixed(0)}`} unit="%" cls={batClass}/>
        <Metric label="Heading" value={`${ac.heading}`}           unit="°"/>
        <Metric label="Sinyal"  value={ac.signalStrength}          unit="" cls={sigClass}/>
        <Metric label="Menşe"   value={ac.origin}                  unit="" small/>
      </div>

      {/* Sinyal bar */}
      <div style={{marginTop:6}}>
        <div className="sparkline-label" style={{display:"flex",justifyContent:"space-between"}}>
          <span>SİNYAL (RSSI)</span>
          <span style={{
            fontFamily:"monospace", fontWeight:700,
            color: sigClass==="crit"?"#ff3b55":sigClass==="warn"?"#f5a623":"#00e676"
          }}>{ac.signalStrength}</span>
        </div>
        <div className="signal-bar">
          <div className={`signal-bar__fill ${sigClass}`} style={{width:`${ac.signalStrength}%`}}/>
        </div>
        {ac.signalStrength < LOW_SIGNAL_THRESHOLD && (
          <div className="link-warn">⚠ Link Kesintisi Riski</div>
        )}
      </div>

      {/* Konum / Rota bilgisi */}
      <div className="telemetry-panel__title" style={{marginTop:12}}>Konum &amp; Rota</div>
      <div className="telemetry-panel__grid">
        <Metric label="Şu Anki Konum"
          value={`${ac.currentCoords[0].toFixed(4)}`}
          unit={`, ${ac.currentCoords[1].toFixed(4)}`}
          small/>
        {ac.moving ? (
          <>
            <Metric label="Hedef Konum"
              value={`${ac.targetCoords[0].toFixed(4)}`}
              unit={`, ${ac.targetCoords[1].toFixed(4)}`}
              small/>
            <Metric label="Hedefe Kalan" value={distKm(ac.currentCoords, ac.targetCoords).toFixed(1)} unit=" km"/>
          </>
        ) : (
          <Metric label="Durum" value="Mevzide bekliyor" unit="" small/>
        )}
      </div>

      {/* Uçuş durumu — güvenlik, batarya ömrü, üsse mesafe */}
      <div className="telemetry-panel__title" style={{marginTop:12}}>Uçuş Durumu</div>
      <div className="telemetry-panel__grid">
        <Metric label="Güvenlik Sınırı"
          value={ac.geofenceAlert ? "Dışarıda" : "İçeride"}
          unit="" cls={ac.geofenceAlert ? "crit" : "good"}/>
        <Metric label="Çarpışma Riski"
          value={ac.collisionAlert ? "Var" : "Yok"}
          unit="" cls={ac.collisionAlert ? "crit" : "good"}/>
        <Metric label="Ana Üsse Mesafe"
          value={distKm(ac.currentCoords, originBaseCoords(ac.origin)).toFixed(1)} unit=" km"/>
        <Metric label="Kalan Pil Ömrü"
          value={ac.rtb ? "Dönüşte" : ac.battery <= RTB_BATTERY_THRESHOLD ? "Eşikte" : Math.round(estimateBatteryMinutes(ac.battery))}
          unit={ac.rtb || ac.battery <= RTB_BATTERY_THRESHOLD ? "" : " dk"}
          cls={batClass}/>
        <Metric label="Kayıtlı Rota Noktası" value={ac.trail?.length ?? 0} unit=""/>
        <Metric label="Filo No" value={ac.id} unit=""/>
      </div>

      {/* Görev bilgisi */}
      {activeMission && (
        <div style={{ marginTop:10 }}>
          <div className="telemetry-panel__title">Bağlı Olduğu Görev</div>
          <div className="mission-item" style={{ marginBottom:0 }}>
            <div className="mission-item__header">
              <span className="mission-item__name">GÖREV-{activeMission.id}</span>
              <span className="mission-item__count">{activeMission.aircraftCount} uçak</span>
            </div>
            <div className="mission-item__progress-bar">
              <div className="mission-item__progress-fill" style={{ width:`${Math.round(activeMission.progress*100)}%` }}/>
            </div>
            <div className="mission-item__footer">
              <span>%{Math.round(activeMission.progress * 100)}</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ── Çoklu seçim ──────────────────────────────────────────────
// Üstte kısa bir sürü özeti, altında TEK bir uçağın tam kartı — ◀/▶ ve
// açılır seçici ile seçili uçaklar arasında istediğin an geçiş yapılır.
function MultiSummary({ aircraft, missions }) {
  const [idx, setIdx] = useState(0);
  const safeIdx  = aircraft.length > 0 ? idx % aircraft.length : 0;
  const current  = aircraft[safeIdx] ?? null;

  const goNext = () => setIdx(i => (i + 1) % aircraft.length);
  const goPrev = () => setIdx(i => (i - 1 + aircraft.length) % aircraft.length);

  const avgBat  = (aircraft.reduce((s,a) => s + a.battery, 0)  / aircraft.length).toFixed(0);
  const avgSpd  = Math.round(aircraft.reduce((s,a) => s + a.speed, 0)   / aircraft.length);
  const moving  = aircraft.filter(a => a.moving).length;
  const alerts  = aircraft.filter(a => a.geofenceAlert || a.collisionAlert).length;

  return (
    <>
      <div className="telemetry-panel__title">Sürü Özeti ({aircraft.length} uçak)</div>
      <div className="telemetry-panel__grid">
        <Metric label="Unsur"     value={aircraft.length} unit=""/>
        <Metric label="İntikalde" value={moving}          unit=""/>
        <Metric label="Ort.Bat."  value={avgBat}          unit="%" cls={avgBat<20?"crit":avgBat<30?"warn":""}/>
        <Metric label="Ort.Hız"   value={avgSpd}          unit=" km/s"/>
        {alerts > 0 && <Metric label="Alarm" value={alerts} unit="" cls="crit"/>}
      </div>

      {/* ── Uçak seçici — ◀/▶ ve açılır liste ile istenen ana geç ── */}
      <div style={{ display:"flex", alignItems:"center", gap:6, margin:"10px 0 8px" }}>
        <button onClick={goPrev} style={navBtnStyle}>◀</button>
        <select
          value={safeIdx}
          onChange={e => setIdx(Number(e.target.value))}
          style={selectStyle}
        >
          {aircraft.map((a, i) => (
            <option key={a.id} value={i} style={{ background:"#080b10" }}>
              {i === safeIdx ? "▶ " : "  "}{a.name}
              {a.rtb ? " — RTB" : a.collisionAlert || a.geofenceAlert ? " — ALARM" : ""}
            </option>
          ))}
        </select>
        <button onClick={goNext} style={navBtnStyle}>▶</button>
        <span style={{ fontSize:9, color:"var(--c-muted)", fontFamily:"var(--font-mono)", whiteSpace:"nowrap" }}>
          {safeIdx + 1}/{aircraft.length}
        </span>
      </div>

      {current && <AircraftCard ac={current} missions={missions} title={null}/>}
    </>
  );
}

const navBtnStyle = {
  width:22, height:22, flexShrink:0,
  display:"flex", alignItems:"center", justifyContent:"center",
  background:"rgba(0,15,40,0.8)", border:"1px solid var(--c-border)", borderRadius:3,
  color:"var(--c-accent)", fontSize:10, cursor:"pointer",
  fontFamily:"var(--font-mono)", padding:0,
};
const selectStyle = {
  flex:1, background:"rgba(0,15,40,0.8)", border:"1px solid var(--c-border)", borderRadius:4,
  color:"var(--c-accent)", fontSize:10, fontFamily:"var(--font-mono)", fontWeight:700,
  padding:"3px 6px", letterSpacing:"0.04em", cursor:"pointer", appearance:"none",
};

// ── Yardımcı metrik kutusu ────────────────────────────────────
function Metric({ label, value, unit, cls="", small=false }) {
  return (
    <div className="tel-metric">
      <span className="tel-metric__label">{label}</span>
      <span className={`tel-metric__val ${cls}`} style={small?{fontSize:11}:{}}>
        {value}<span className="tel-metric__unit">{unit}</span>
      </span>
    </div>
  );
}