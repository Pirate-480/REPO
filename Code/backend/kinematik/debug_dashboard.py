# kinematik/debug_dashboard.py
# /debug/missions'ın döndürdüğü gömülü HTML/JS paneli — main.py'nin
# eskiden içinde barındırdığı 220 satırlık string literal, saf mantık
# içermediği için buraya taşındı. routes.py bunu olduğu gibi döndürür.
#
# UI dili: İngilizce (operatör talebi üzerine) — kod içi yorumlar Türkçe
# kalmaya devam ediyor (bunlar UI değil, bu dosyanın kendi bakım notları).

DEBUG_DASHBOARD_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>Mission Packet Inspector</title>
<style>
  body { font-family: ui-monospace, monospace; background:#0b0e14; color:#d7dde5; margin:0; padding:16px; }
  h1 { font-size:15px; color:#8ab4f8; margin:0 0 12px; }
  .mission { border:1px solid #2a3040; border-radius:6px; margin-bottom:10px; padding:10px 14px; background:#12151d; }
  .mission summary { cursor:pointer; display:flex; gap:14px; align-items:center; list-style:none; }
  .mission summary::-webkit-details-marker { display:none; }
  .id { color:#8ab4f8; font-weight:700; }
  .status { padding:1px 8px; border-radius:10px; font-size:11px; font-weight:700; }
  .st-READY, .st-ACCEPTED { background:#1e3a2a; color:#4ade80; }
  .st-FAILED, .st-REJECTED { background:#3a1e1e; color:#f87171; }
  .st-other { background:#2a2a1e; color:#facc15; }
  .meta { color:#8a94a6; font-size:12px; }
  pre { white-space:pre-wrap; word-break:break-all; background:#0b0e14; border:1px solid #232838; border-radius:4px; padding:8px; margin-top:8px; font-size:12px; }
  #empty { color:#8a94a6; }
  .mapwrap { background:#0b0e14; border:1px solid #232838; border-radius:4px; margin-top:8px; padding:6px; }
  .maplegend { display:flex; gap:12px; font-size:10px; color:#8a94a6; padding:2px 4px 4px; }
  .maplegend span { display:inline-flex; align-items:center; gap:4px; }
  .dot { width:8px; height:8px; border-radius:50%; display:inline-block; }
  .pv { border:1px solid #2a3040; border-radius:6px; margin-bottom:16px; padding:10px 14px; background:#12151d; }
  .pv h2 { font-size:13px; color:#8ab4f8; margin:0 0 10px; }
  .pv-controls { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:8px; }
  .pv select, .pv button { background:#1a1f2b; color:#d7dde5; border:1px solid #2a3040; border-radius:4px; padding:4px 10px; font-family:inherit; font-size:12px; cursor:pointer; }
  .pv button:disabled { opacity:0.4; cursor:default; }
  .pv-counter { color:#8a94a6; font-size:12px; }
  .pv-ac { border:1px solid #232838; border-radius:4px; padding:8px; margin-top:8px; }
  .pv-ac-title { color:#facc15; font-size:12px; font-weight:700; margin-bottom:4px; }
  .pv-cols { display:flex; gap:16px; flex-wrap:wrap; }
  .pv-cols > div { min-width:220px; }
  .pv-cols h3 { font-size:11px; color:#8a94a6; margin:0 0 4px; }
  .pv-ac-bytes { margin-top:8px; padding-top:6px; border-top:1px dashed #232838; font-size:11px; color:#8ab4f8; }
  .pv-ac.pv-ac-hidden { display:none; }
  .topbar { display:flex; align-items:center; gap:10px; margin-bottom:12px; flex-wrap:wrap; }
  .topbar h1 { margin:0; }
  .capture-badge { font-size:11px; padding:2px 8px; border-radius:10px; font-weight:700; border:1px solid transparent; }
  .capture-on { background:#1e3a2a; color:#4ade80; border-color:#2a5a3a; }
  .capture-off { background:#3a1e1e; color:#f87171; border-color:#5a2a2a; }
  .alarm-badge { padding:1px 8px; border-radius:10px; font-size:11px; font-weight:700; }
  .alarm-INFO { background:#1a2a3a; color:#7dd3fc; }
  .alarm-WARNING { background:#2a2a1e; color:#facc15; }
  .alarm-ERROR { background:#3a2a1e; color:#fb923c; }
  .alarm-CRITICAL { background:#3a1e1e; color:#f87171; }
  .filters { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:10px; }
  .filters input[type=text] { background:#1a1f2b; color:#d7dde5; border:1px solid #2a3040; border-radius:4px; padding:4px 10px; font-family:inherit; font-size:12px; min-width:160px; }
  .filters select { background:#1a1f2b; color:#d7dde5; border:1px solid #2a3040; border-radius:4px; padding:4px 10px; font-family:inherit; font-size:12px; }
  .filters label { font-size:12px; color:#8a94a6; display:flex; align-items:center; gap:4px; cursor:pointer; }
  .filters .filter-count { font-size:11px; color:#8a94a6; }
  .am-alarm-row { display:flex; gap:8px; align-items:baseline; padding:4px 0; border-bottom:1px dashed #232838; font-size:12px; }
  .am-alarm-row:last-child { border-bottom:none; }
  .am-alarm-ac { color:#8ab4f8; font-weight:700; min-width:34px; }
  .am-metrics-table { width:100%; border-collapse:collapse; font-size:12px; margin-top:6px; }
  .am-metrics-table th, .am-metrics-table td { text-align:left; padding:3px 8px; border-bottom:1px solid #232838; }
  .am-metrics-table th { color:#8a94a6; font-weight:600; }
  .pv-controls label.livetail { font-size:12px; color:#8a94a6; display:flex; align-items:center; gap:4px; cursor:pointer; }
  .inject { border:1px solid #2a3040; border-radius:6px; margin-bottom:16px; padding:10px 14px; background:#12151d; }
  .inject h2 { font-size:13px; color:#8ab4f8; margin:0 0 10px; }
  .inject-grid { display:flex; gap:8px; align-items:flex-end; flex-wrap:wrap; }
  .inject-grid label { display:flex; flex-direction:column; gap:2px; font-size:11px; color:#8a94a6; }
  .inject-grid input, .inject-grid select { background:#1a1f2b; color:#d7dde5; border:1px solid #2a3040; border-radius:4px; padding:4px 8px; font-family:inherit; font-size:12px; width:90px; }
  .inject-grid button { background:#1a1f2b; color:#d7dde5; border:1px solid #2a3040; border-radius:4px; padding:5px 12px; font-family:inherit; font-size:12px; cursor:pointer; }
  .inject-result { font-size:12px; margin-top:8px; color:#8a94a6; }
  .inject-result.ok { color:#4ade80; }
  .inject-result.err { color:#f87171; }
  .latency-sparkline { display:block; margin-top:8px; }
</style></head>
<body>
<div class="topbar">
  <h1>/plan packet inspector — raw requests from the frontend (newest on top, auto-refreshing)</h1>
  <span class="capture-badge" id="capture-badge">Packet capture: …</span>
</div>
<div class="inject">
  <h2>Send Test Mission — direct POST to /plan (no manual curl needed)</h2>
  <div class="inject-grid">
    <label>Start lat<input type="text" id="inj-start-lat" value="40.98"></label>
    <label>Start lon<input type="text" id="inj-start-lon" value="29.02"></label>
    <label>Goal lat<input type="text" id="inj-goal-lat" value="41.02"></label>
    <label>Goal lon<input type="text" id="inj-goal-lon" value="29.15"></label>
    <label>N<input type="number" id="inj-n" value="3" min="1" max="50"></label>
    <label>Formation
      <select id="inj-formation"><option>V</option><option>LINE</option><option>WALL</option><option>ECHELON</option></select>
    </label>
    <button id="inj-send">Send</button>
  </div>
  <div class="inject-result" id="inj-result"></div>
</div>
<div class="pv">
  <h2>Packet Inspector — raw MAVLink fields and processed wire row sent over WS</h2>
  <div class="pv-controls">
    <select id="pv-mission"><option value="">Select mission…</option></select>
    <button id="pv-load">Load</button>
    <button id="pv-prev" disabled>&larr; Back</button>
    <span class="pv-counter" id="pv-counter">—</span>
    <button id="pv-next" disabled>Next &rarr;</button>
    <input type="text" id="pv-ac-filter" placeholder="Filter by UAV id (e.g. 3)" style="background:#1a1f2b;color:#d7dde5;border:1px solid #2a3040;border-radius:4px;padding:4px 10px;font-family:inherit;font-size:12px;width:150px;">
    <label class="livetail"><input type="checkbox" id="pv-livetail"> Live tail</label>
    <button id="pv-export" disabled title="Download the loaded packet log as JSON">Download (JSON)</button>
  </div>
  <div id="pv-body"><div id="empty">No packet loaded yet…</div></div>
  <svg class="latency-sparkline" id="pv-latency" width="100%" height="40" viewBox="0 0 420 40" style="display:none"></svg>
</div>
<div class="pv">
  <h2>Alarms &amp; Derived Metrics — per-aircraft risk score, battery/fuel and active alarms</h2>
  <div class="pv-controls">
    <select id="am-mission"><option value="">Select mission…</option></select>
    <button id="am-load">Load</button>
  </div>
  <div id="am-body"><div id="empty">Not loaded yet…</div></div>
</div>
<div class="filters">
  <input type="text" id="f-search" placeholder="Search mission id…">
  <select id="f-status"><option value="">All statuses</option></select>
  <select id="f-formation"><option value="">All formations</option></select>
  <label><input type="checkbox" id="f-alarms-only"> Alarms only</label>
  <span class="filter-count" id="f-count"></span>
</div>
<div id="list"><div id="empty">No missions yet…</div></div>
<script>
function statusClass(s) {
  if (!s) return "st-other";
  if (s.startsWith("FAILED") || s.startsWith("REJECTED")) return "st-FAILED";
  if (s === "READY" || s === "ACCEPTED") return "st-READY";
  return "st-other";
}

// Simple equirectangular (flat lat/lon) projection — there is no real map
// basemap here (this tool is fully offline/dependency-free), it's only meant
// to show the relative geometry (start/goal/restricted zone/failure points)
// at correct PROPORTIONS — distortion over small areas (a few km) is negligible.
function renderMapSVG(m) {
  const pts = []; // {lat, lon, kind, label}
  if (m.start) pts.push({ lat: m.start.lat, lon: m.start.lon, kind: "start", label: "Start" });
  if (m.goal) pts.push({ lat: m.goal.lat, lon: m.goal.lon, kind: "goal", label: "Goal" });
  (m.waypoints || []).forEach((wp, i) => pts.push({ lat: wp.lat, lon: wp.lon, kind: "wp", label: `Waypoint ${i + 1}` }));
  const zoneRings = (m.restricted_areas || []).map(z => z.points_lonlat.map(([lon, lat]) => ({ lat, lon })));
  zoneRings.forEach(ring => ring.forEach(p => pts.push({ ...p, kind: "zone" })));
  const failSegments = []; // [{a:{lat,lon}, b:{lat,lon}|null, kind, label}]
  if (m.failure_geometry) {
    for (const ex of m.failure_geometry.points) {
      const a = { lat: ex.points[0][0], lon: ex.points[0][1] };
      const b = ex.points[1] ? { lat: ex.points[1][0], lon: ex.points[1][1] } : null;
      pts.push(a); if (b) pts.push(b);
      failSegments.push({ a, b, kind: ex.kind, label: ex.gamma_deg ? `${ex.kind} (${ex.gamma_deg.toFixed(1)}°)` : ex.kind });
    }
  }
  if (pts.length < 2) return "";

  const lats = pts.map(p => p.lat), lons = pts.map(p => p.lon);
  const latMin = Math.min(...lats), latMax = Math.max(...lats);
  const lonMin = Math.min(...lons), lonMax = Math.max(...lons);
  const padLat = Math.max((latMax - latMin) * 0.15, 0.0005);
  const padLon = Math.max((lonMax - lonMin) * 0.15, 0.0005);
  const W = 420, H = 300;
  const cosLat = Math.cos((latMin + latMax) / 2 * Math.PI / 180); // roughly compensates for longitude compression
  const lonSpan = (lonMax - lonMin + 2 * padLon) * cosLat || 1;
  const latSpan = (latMax - latMin + 2 * padLat) || 1;
  const scale = Math.min(W / lonSpan, H / latSpan);
  const ox = (W - lonSpan * scale) / 2, oy = (H - latSpan * scale) / 2;
  const px = lon => ox + ((lon - (lonMin - padLon)) * cosLat) * scale;
  const py = lat => H - (oy + (lat - (latMin - padLat)) * scale); // lat up = up on screen

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:520px;display:block">`;
  svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="#0b0e14"/>`;

  zoneRings.forEach(ring => {
    if (ring.length < 3) return;
    const d = ring.map(p => `${px(p.lon)},${py(p.lat)}`).join(" ");
    svg += `<polygon points="${d}" fill="#ff3b55" fill-opacity="0.12" stroke="#ff3b55" stroke-width="1.5" stroke-dasharray="4,3"/>`;
  });

  if (m.start && m.goal) {
    svg += `<line x1="${px(m.start.lon)}" y1="${py(m.start.lat)}" x2="${px(m.goal.lon)}" y2="${py(m.goal.lat)}" stroke="#3a4256" stroke-width="1" stroke-dasharray="2,3"/>`;
  }

  failSegments.forEach(seg => {
    const color = seg.kind === "restricted_zone" ? "#ff3b55" : "#f59e0b";
    if (seg.b) {
      svg += `<line x1="${px(seg.a.lon)}" y1="${py(seg.a.lat)}" x2="${px(seg.b.lon)}" y2="${py(seg.b.lat)}" stroke="${color}" stroke-width="3"/>`;
    }
    const mid = seg.b ? { lat: (seg.a.lat + seg.b.lat) / 2, lon: (seg.a.lon + seg.b.lon) / 2 } : seg.a;
    svg += `<circle cx="${px(mid.lon)}" cy="${py(mid.lat)}" r="4" fill="${color}"/>`;
    svg += `<text x="${px(mid.lon) + 6}" y="${py(mid.lat) - 6}" fill="${color}" font-size="9">${seg.label}</text>`;
  });

  if (m.start) svg += `<circle cx="${px(m.start.lon)}" cy="${py(m.start.lat)}" r="6" fill="#4ade80" stroke="#0b0e14" stroke-width="1.5"/>`;
  if (m.goal) svg += `<circle cx="${px(m.goal.lon)}" cy="${py(m.goal.lat)}" r="6" fill="#f87171" stroke="#0b0e14" stroke-width="1.5"/>`;
  (m.waypoints || []).forEach(wp => svg += `<circle cx="${px(wp.lon)}" cy="${py(wp.lat)}" r="4" fill="#8ab4f8" stroke="#0b0e14" stroke-width="1"/>`);

  svg += "</svg>";
  return `<div class="mapwrap">${svg}
    <div class="maplegend">
      <span><i class="dot" style="background:#4ade80"></i>Start</span>
      <span><i class="dot" style="background:#f87171"></i>Goal</span>
      ${zoneRings.length ? '<span><i class="dot" style="background:#ff3b55"></i>Restricted zone</span>' : ""}
      ${failSegments.length ? '<span><i class="dot" style="background:#f59e0b"></i>Failure point (climb/collision)</span>' : ""}
    </div>
  </div>`;
}

function formatBytes(n) {
  if (n == null) return null;
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(2)} KB`;
}

function alarmBadgeHtml(count, maxSeverity) {
  if (!count) return "";
  return `<span class="alarm-badge alarm-${maxSeverity || "INFO"}">⚠ ${count}</span>`;
}

// --- Packet capture status (state.py#DEBUG_PACKET_CAPTURE_ENABLED, via
// /health) — display only, cannot be toggled from here (controlled by an
// env var, doesn't change without a backend restart).
async function refreshCaptureBadge() {
  try {
    const res = await fetch("/health");
    const data = await res.json();
    const badge = document.getElementById("capture-badge");
    const on = !!data.debug_packet_capture_enabled;
    badge.textContent = `Packet capture: ${on ? "ON" : "OFF"}`;
    badge.className = `capture-badge ${on ? "capture-on" : "capture-off"}`;
  } catch (e) {
    // swallow silently — /health may be briefly unreachable, badge keeps its
    // last value, the next refresh cycle corrects it.
  }
}

// --- Packet Inspector: step through the last N packets a mission's WS
// ACTUALLY sent (raw UAV fields + processed wire row) with Prev/Next.
// Fetches from /debug/missions/{mission_id}/packets, independent of the
// main refresh() loop (its own state).
let pvPackets = [];
let pvIndex = 0;

function pvRenderCurrent() {
  const body = document.getElementById("pv-body");
  const counter = document.getElementById("pv-counter");
  const prevBtn = document.getElementById("pv-prev");
  const nextBtn = document.getElementById("pv-next");
  if (!pvPackets.length) {
    body.innerHTML = '<div id="empty">No packets captured yet for this mission…</div>';
    counter.textContent = "—";
    prevBtn.disabled = true; nextBtn.disabled = true;
    return;
  }
  prevBtn.disabled = pvIndex <= 0;
  nextBtn.disabled = pvIndex >= pvPackets.length - 1;
  const pkt = pvPackets[pvIndex];
  const t = new Date(pkt.t * 1000).toLocaleTimeString("en-GB", { hour12: false });
  const sizeLabel = formatBytes(pkt.bytes);
  counter.textContent = `Packet ${pvIndex + 1} / ${pvPackets.length} — ${t}${sizeLabel ? " · " + sizeLabel : ""}`;
  // UAV id filter — empty shows every aircraft, otherwise only the matching
  // card stays visible (cards stay in the DOM, just hidden — no need to
  // re-read the filter input on every Prev/Next).
  const acFilter = document.getElementById("pv-ac-filter").value.trim();
  body.innerHTML = pkt.aircraft.map(ac => `
    <div class="pv-ac${acFilter && String(ac.aircraftId) !== acFilter ? " pv-ac-hidden" : ""}">
      <div class="pv-ac-title">UAV #${ac.aircraftId}</div>
      <div class="pv-cols">
        <div>
          <h3>Full simulated state (raw)</h3>
          <pre>${JSON.stringify(ac.raw, null, 2)}</pre>
        </div>
        <div>
          <h3>Wire row (processed)</h3>
          <pre>${JSON.stringify(ac.wireRow, null, 2)}</pre>
        </div>
      </div>
      <div class="pv-ac-bytes">This aircraft's 3 frames (GLOBAL_POSITION_INT+SYS_STATUS+BATTERY_STATUS): ${ac.bytes == null ? "—" : formatBytes(ac.bytes) + ` (${ac.bytes} bytes)`}</div>
    </div>`).join("");
  document.getElementById("pv-export").disabled = false;
  pvRenderLatencySparkline();
}

// Draws the REAL wall-clock gap between consecutive packets (pkt.t, seconds)
// — makes it visually obvious whether the tick cadence (expected
// ~TELEMETRY_TICK_S) stays constant or whether the WS backed up/spiked.
// DISPLAY ONLY — computes no threshold/alarm.
function pvRenderLatencySparkline() {
  const svg = document.getElementById("pv-latency");
  if (pvPackets.length < 3) { svg.style.display = "none"; return; }
  const deltasMs = [];
  for (let i = 1; i < pvPackets.length; i++) deltasMs.push((pvPackets[i].t - pvPackets[i - 1].t) * 1000);
  const maxMs = Math.max(...deltasMs, 1);
  const W = 420, H = 40, stepX = W / (deltasMs.length - 1 || 1);
  const points = deltasMs.map((d, i) => `${(i * stepX).toFixed(1)},${(H - (d / maxMs) * (H - 4) - 2).toFixed(1)}`).join(" ");
  svg.style.display = "block";
  svg.innerHTML = `
    <polyline points="${points}" fill="none" stroke="#8ab4f8" stroke-width="1.5"/>
    <text x="2" y="10" fill="#8a94a6" font-size="9">tick interval (ms) · max ${maxMs.toFixed(0)}ms</text>`;
}

async function pvLoad() {
  const missionId = document.getElementById("pv-mission").value;
  if (!missionId) return;
  const res = await fetch(`/debug/missions/${missionId}/packets`);
  const data = await res.json();
  pvPackets = data.packets || [];
  pvIndex = pvPackets.length ? pvPackets.length - 1 : 0; // start from the newest packet
  pvRenderCurrent();
}

document.getElementById("pv-load").addEventListener("click", pvLoad);
document.getElementById("pv-prev").addEventListener("click", () => { if (pvIndex > 0) { pvIndex--; pvRenderCurrent(); } });
document.getElementById("pv-next").addEventListener("click", () => { if (pvIndex < pvPackets.length - 1) { pvIndex++; pvRenderCurrent(); } });
document.getElementById("pv-ac-filter").addEventListener("input", () => { if (pvPackets.length) pvRenderCurrent(); });

// Live tail — while checked, reloads the selected mission roughly every 1s
// and auto-jumps to the newest packet (no need to keep clicking Load).
// Doesn't touch the existing Prev/Next/filter logic, just layers on top.
let pvLiveTailTimer = null;
document.getElementById("pv-livetail").addEventListener("change", (e) => {
  if (pvLiveTailTimer) { clearInterval(pvLiveTailTimer); pvLiveTailTimer = null; }
  if (e.target.checked) pvLiveTailTimer = setInterval(pvLoad, 1000);
});

document.getElementById("pv-export").addEventListener("click", () => {
  if (!pvPackets.length) return;
  const missionId = document.getElementById("pv-mission").value || "mission";
  const blob = new Blob([JSON.stringify(pvPackets, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${missionId}-packets.json`;
  a.click();
  URL.revokeObjectURL(url);
});

// Send Test Mission — POSTs directly to /plan, for a quick mission dispatch
// without curl. Calls the EXACT SAME endpoint as the real flight command
// flow (the frontend's dispatchToBackend) — just a convenient trigger from
// this page, not a separate path/logic.
document.getElementById("inj-send").addEventListener("click", async () => {
  const result = document.getElementById("inj-result");
  const num = id => Number(document.getElementById(id).value);
  const payload = {
    start: { lat: num("inj-start-lat"), lon: num("inj-start-lon"), alt: 300 },
    goal: { lat: num("inj-goal-lat"), lon: num("inj-goal-lon"), alt: 300 },
    N: Math.max(1, Math.min(50, Math.round(num("inj-n")) || 1)),
    formation: document.getElementById("inj-formation").value,
  };
  result.textContent = "Sending…";
  result.className = "inject-result";
  try {
    const res = await fetch("/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    result.textContent = `Mission ${data.mission_id} — ${data.status}`;
    result.className = "inject-result ok";
    refresh();
  } catch (err) {
    result.textContent = `Error: ${err.message}`;
    result.className = "inject-result err";
  }
});

function missionSelectOptions(sel, missions) {
  const current = sel.value;
  const ids = missions.map(m => m.mission_id);
  sel.innerHTML = '<option value="">Select mission…</option>' + ids.map(id => `<option value="${id}">${id}</option>`).join("");
  if (ids.includes(current)) sel.value = current;
}
function pvSyncMissionOptions(missions) { missionSelectOptions(document.getElementById("pv-mission"), missions); }
function amSyncMissionOptions(missions) { missionSelectOptions(document.getElementById("am-mission"), missions); }

// --- Alarms & Derived Metrics: fetches GET /alarms/{id} (active alarms,
// tagged by aircraftId) and GET /plan/telemetry-extra/{id}
// (riskScore/batteryMinutesRemaining/fuelRangeKm, per aircraft) together for
// the selected mission. SAME pattern as the Packet Inspector (manual Load,
// its own independent state) — refresh()'s 1.5s list.innerHTML replace
// never touches this section.
async function amLoad() {
  const missionId = document.getElementById("am-mission").value;
  const body = document.getElementById("am-body");
  if (!missionId) return;
  body.innerHTML = "Loading…";
  try {
    const [alarmsRes, metricsRes] = await Promise.all([
      fetch(`/alarms/${missionId}`),
      fetch(`/plan/telemetry-extra/${missionId}`),
    ]);
    if (!alarmsRes.ok || !metricsRes.ok) {
      body.innerHTML = '<div id="empty">Mission not found or not ready yet.</div>';
      return;
    }
    const alarmsData = await alarmsRes.json();
    const metricsData = await metricsRes.json();
    const alarms = alarmsData.alarms || [];
    const aircraft = metricsData.aircraft || [];

    const alarmsHtml = alarms.length
      ? alarms.map(a => `
        <div class="am-alarm-row">
          <span class="am-alarm-ac">#${a.aircraftId}</span>
          <span class="alarm-badge alarm-${a.severity}">${a.severity}</span>
          <span>${a.code}</span>
          <span style="color:#8a94a6">${a.message}</span>
        </div>`).join("")
      : '<div style="color:#8a94a6;font-size:12px;">No active alarms.</div>';

    const metricsRows = aircraft.map(ac => `
      <tr>
        <td>#${ac.aircraftId}</td>
        <td>${ac.riskScore}</td>
        <td>${ac.batteryMinutesRemaining} min</td>
        <td>${ac.fuelRangeKm} km</td>
      </tr>`).join("");
    const metricsHtml = aircraft.length
      ? `<table class="am-metrics-table"><thead><tr><th>UAV</th><th>Risk score</th><th>Battery (until RTB)</th><th>Fuel range</th></tr></thead><tbody>${metricsRows}</tbody></table>`
      : '<div style="color:#8a94a6;font-size:12px;">No metrics.</div>';

    body.innerHTML = `<h3 style="font-size:11px;color:#8a94a6;margin:4px 0;">Active alarms</h3>${alarmsHtml}<h3 style="font-size:11px;color:#8a94a6;margin:10px 0 4px;">Derived metrics</h3>${metricsHtml}`;
  } catch (e) {
    body.innerHTML = '<div id="empty">Failed to load.</div>';
  }
}
document.getElementById("am-load").addEventListener("click", amLoad);

// Populates the status/formation <select> options from EVERY mission SEEN
// (before any filter is applied) — otherwise, the moment one filter is
// applied, the other filters' own options shrink/disappear (bad UX: "why is
// READY not an option anymore?"). Only touches the DOM if the value set
// actually changed (keeps the selected value).
function syncFilterOptions(missions) {
  const statusSel = document.getElementById("f-status");
  const formationSel = document.getElementById("f-formation");
  const statuses = [...new Set(missions.map(m => m.status))].sort();
  const formations = [...new Set(missions.map(m => m.formation).filter(Boolean))].sort();
  const fillIfChanged = (sel, values) => {
    const key = values.join("|");
    if (sel.dataset.optKey === key) return;
    sel.dataset.optKey = key;
    const current = sel.value;
    sel.innerHTML = sel.firstElementChild.outerHTML + values.map(v => `<option value="${v}">${v}</option>`).join("");
    if (values.includes(current)) sel.value = current;
  };
  fillIfChanged(statusSel, statuses);
  fillIfChanged(formationSel, formations);
}

function applyFilters(missions) {
  const search = document.getElementById("f-search").value.trim().toLowerCase();
  const status = document.getElementById("f-status").value;
  const formation = document.getElementById("f-formation").value;
  const alarmsOnly = document.getElementById("f-alarms-only").checked;
  return missions.filter(m => {
    if (search && !m.mission_id.toLowerCase().includes(search)) return false;
    if (status && m.status !== status) return false;
    if (formation && m.formation !== formation) return false;
    if (alarmsOnly && !m.alarm_count) return false;
    return true;
  });
}

async function refresh() {
  const res = await fetch("/debug/missions/data");
  const data = await res.json();
  pvSyncMissionOptions(data.missions);
  amSyncMissionOptions(data.missions);
  syncFilterOptions(data.missions);
  const list = document.getElementById("list");
  const filtered = applyFilters(data.missions);
  document.getElementById("f-count").textContent = `${filtered.length} / ${data.missions.length} missions shown`;
  if (!data.missions.length) { list.innerHTML = '<div id="empty">No missions yet…</div>'; return; }
  if (!filtered.length) { list.innerHTML = '<div id="empty">No missions match the filter…</div>'; return; }
  const openIds = new Set([...list.querySelectorAll("details[open]")].map(d => d.dataset.id));
  list.innerHTML = filtered.map(m => {
    const t = new Date(m.received_at * 1000).toLocaleTimeString("en-GB", { hour12: false });
    const openAttr = openIds.has(m.mission_id) ? "open" : "";
    const reqSize = formatBytes(m.request_bytes);
    const routeSize = formatBytes(m.route_packet_bytes);
    // "how many seconds did it take to find and send the route" — the gap
    // between the moment POST /plan was received and the moment the mission
    // reached READY/FAILED (see routes.py#api_debug_missions_data). Shows
    // "…" while the mission is still planning (hasn't reached a terminal
    // state yet).
    const durationLabel = m.planning_duration_seconds == null
      ? (m.status === "ACCEPTED" || m.status === "BUILDING_ENVIRONMENT" || m.status === "PLANNING_GLOBAL_PATH" ? "planning…" : null)
      : `${m.planning_duration_seconds.toFixed(2)}s`;
    return `<details class="mission" data-id="${m.mission_id}" ${openAttr}>
      <summary>
        <span class="id">${m.mission_id}</span>
        <span class="status ${statusClass(m.status)}">${m.status}</span>
        ${alarmBadgeHtml(m.alarm_count, m.alarm_max_severity)}
        <span class="meta">${t} · N=${m.N} · ${m.formation} · wp=${m.waypoints.length}${m.restricted_areas ? " · restricted zones=" + m.restricted_areas.length : ""}${m.orbit_center ? " · ORBIT r=" + m.orbit_radius_m + "m" : ""} · request=${reqSize}${routeSize ? " · route packet=" + routeSize : ""}${durationLabel ? " · planning time=" + durationLabel : ""}</span>
      </summary>
      ${renderMapSVG(m)}
      <pre>${JSON.stringify(m, null, 2).replace(/</g, "&lt;")}</pre>
    </details>`;
  }).join("");
}
document.getElementById("f-search").addEventListener("input", refresh);
document.getElementById("f-status").addEventListener("change", refresh);
document.getElementById("f-formation").addEventListener("change", refresh);
document.getElementById("f-alarms-only").addEventListener("change", refresh);
refresh();
refreshCaptureBadge();
setInterval(refresh, 1500);
setInterval(refreshCaptureBadge, 5000);
</script>
</body></html>"""
