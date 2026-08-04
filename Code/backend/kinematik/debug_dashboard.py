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
  .copy-btn { display:inline-flex; align-items:center; gap:3px; padding:1px 7px; font-size:10px; font-family:inherit; background:#1a1f2b; color:#8a94a6; border:1px solid #2a3040; border-radius:3px; cursor:pointer; line-height:1.6; }
  .copy-btn:hover { color:#8ab4f8; border-color:#8ab4f8; }
  .copy-btn.copied { color:#4ade80; border-color:#4ade80; }
  .id-row { display:inline-flex; align-items:center; gap:6px; }
  .pre-wrap { position:relative; }
  .pre-wrap .copy-btn { position:absolute; top:6px; right:6px; }
  .section-copy { float:right; }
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
  .ops-grid { display:grid; grid-template-columns:minmax(280px, .75fr) minmax(480px, 1.25fr); gap:12px; margin-bottom:16px; }
  .ops-panel { border:1px solid #2a3040; border-radius:6px; padding:10px 14px; background:#12151d; }
  .ops-panel h2 { font-size:13px; color:#8ab4f8; margin:0 0 10px; }
  .ops-controls { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .ops-controls label { display:flex; flex-direction:column; gap:2px; color:#8a94a6; font-size:11px; }
  .ops-controls select, .ops-controls button { background:#1a1f2b; color:#d7dde5; border:1px solid #2a3040; border-radius:4px; padding:5px 10px; font-family:inherit; font-size:12px; }
  .ops-controls select { min-width:150px; }
  .ops-controls button { cursor:pointer; }
  .ops-controls button:disabled { opacity:.4; cursor:default; }
  .ops-controls button.active { color:#4ade80; border-color:#4ade80; background:#1e3a2a; }
  .ops-controls button.danger { color:#f87171; border-color:#5a2a2a; }
  .sim-state { display:inline-flex; align-items:center; gap:6px; min-width:130px; color:#4ade80; font-size:12px; font-weight:700; }
  .sim-state::before { content:""; width:8px; height:8px; border-radius:50%; background:#4ade80; }
  .sim-state.paused { color:#facc15; }
  .sim-state.paused::before { background:#facc15; }
  .fault-alarms { max-height:130px; overflow:auto; margin-top:8px; padding-top:6px; border-top:1px dashed #232838; }
  @media (max-width:900px) { .ops-grid { grid-template-columns:1fr; } }
  .latency-sparkline { display:block; margin-top:8px; }
  .nav-link { color:#8ab4f8; font-size:12px; text-decoration:none; border:1px solid #2a3040; border-radius:4px; padding:4px 10px; }
  .nav-link:hover { background:#1a1f2b; }
  .detail-link { margin-left:auto; color:#8ab4f8; font-size:11px; text-decoration:none; border:1px solid #2a3040; border-radius:4px; padding:2px 8px; white-space:nowrap; }
  .detail-link:hover { background:#1a1f2b; }
</style></head>
<body>
<div class="topbar">
  <h1>/plan packet inspector — raw requests from the frontend (newest on top, auto-refreshing)</h1>
  <span class="capture-badge" id="capture-badge">Packet capture: …</span>
  <a href="/debug/architecture" class="nav-link" style="margin-left:auto">System Architecture (frontend → backend → proxy/gateway) →</a>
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
<div class="ops-grid">
  <section class="ops-panel" aria-labelledby="sim-controls-title">
    <h2 id="sim-controls-title">Simulation Time</h2>
    <div class="ops-controls">
      <span id="sim-state" class="sim-state">Loading…</span>
      <button type="button" class="sim-speed" data-scale="0.5">0.5x</button>
      <button type="button" class="sim-speed" data-scale="1">1x</button>
      <button type="button" class="sim-speed" data-scale="5">5x</button>
      <button type="button" class="sim-speed" data-scale="20">20x</button>
      <button type="button" id="sim-pause">Pause</button>
      <button type="button" id="sim-resume">Resume</button>
    </div>
    <div class="inject-result" id="sim-result"></div>
  </section>
  <section class="ops-panel" aria-labelledby="fault-controls-title">
    <h2 id="fault-controls-title">Fault Injection</h2>
    <div class="ops-controls">
      <label>Eligible mission
        <select id="fault-mission"><option value="">Select mission…</option></select>
      </label>
      <label>Aircraft
        <select id="fault-aircraft"><option value="">Select aircraft…</option></select>
      </label>
      <button type="button" class="fault-action danger" data-failure="MOTOR_FAILURE">Motor failure</button>
      <button type="button" class="fault-action danger" data-failure="GPS_LOSS">GPS loss</button>
      <button type="button" class="fault-action danger" data-failure="BATTERY_DROP">Battery drop</button>
      <button type="button" class="fault-action" data-failure="CLEAR">Clear</button>
    </div>
    <div class="inject-result" id="fault-result"></div>
    <div class="fault-alarms" id="fault-alarms"><div id="empty">Select a mission and aircraft to monitor alarms.</div></div>
  </section>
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
  <h2>Alarms &amp; Derived Metrics — per-aircraft risk score, battery/fuel and active alarms<span id="am-copy" class="section-copy"></span></h2>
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
// ── Copy-to-clipboard — used everywhere a mission id or JSON blob is shown.
// Text travels through a data-copy="..." attribute (see escapeHtmlAttr) rather
// than a closure, since these buttons live inside innerHTML-built template
// strings — there's no live JS scope an inline onclick could close over.
async function copyToClipboard(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    // Fallback for a non-secure context/older browser without navigator.clipboard.
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch (e2) { /* nothing more to try */ }
    document.body.removeChild(ta);
  }
  if (!btn) return;
  const original = btn.textContent;
  btn.textContent = "Copied!";
  btn.classList.add("copied");
  clearTimeout(btn._copyResetTimer);
  btn._copyResetTimer = setTimeout(() => { btn.textContent = original; btn.classList.remove("copied"); }, 1200);
}
function escapeHtmlAttr(text) {
  return String(text).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function copyBtnHtml(text, label) {
  return `<button type="button" class="copy-btn" data-copy="${escapeHtmlAttr(text)}" onclick="event.stopPropagation();copyToClipboard(this.dataset.copy,this)" title="Copy to clipboard">📋 ${label}</button>`;
}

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

  // Requested route, IN ORDER (start -> waypoints as given in the request ->
  // goal) — previously this only drew a single straight start-goal line and
  // left every waypoint as an unconnected dot, which for a many-waypoint
  // mission (see the wp=11/wp=20 examples this was reported against) just
  // looks like scattered noise instead of a route. This is the REQUESTED
  // via-point order, not the obstacle-avoiding path the planner actually
  // solves (that geometry isn't in this row — see the note in the legend).
  const routePts = [];
  if (m.start) routePts.push(m.start);
  (m.waypoints || []).forEach(wp => routePts.push(wp));
  if (m.goal) routePts.push(m.goal);
  if (routePts.length >= 2) {
    const d = routePts.map(p => `${px(p.lon)},${py(p.lat)}`).join(" ");
    svg += `<polyline points="${d}" fill="none" stroke="#8ab4f8" stroke-width="1.5" stroke-dasharray="5,4"/>`;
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
  (m.waypoints || []).forEach((wp, i) => {
    svg += `<circle cx="${px(wp.lon)}" cy="${py(wp.lat)}" r="4" fill="#8ab4f8" stroke="#0b0e14" stroke-width="1"/>`;
    svg += `<text x="${px(wp.lon) + 6}" y="${py(wp.lat) - 6}" fill="#8ab4f8" font-size="8">${i + 1}</text>`;
  });

  svg += "</svg>";
  return `<div class="mapwrap">${svg}
    <div class="maplegend">
      <span><i class="dot" style="background:#4ade80"></i>Start</span>
      <span><i class="dot" style="background:#f87171"></i>Goal</span>
      <span><i class="dot" style="background:#8ab4f8"></i>Requested route order (straight-line — not the obstacle-avoiding path actually flown)</span>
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
      <div class="pv-ac-title">UAV #${ac.aircraftId} ${copyBtnHtml(JSON.stringify(ac, null, 2), "Copy")}</div>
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

// --- Simulation-time controls. GET /sim/time is authoritative; button state
// is always rendered from its response rather than optimistically assumed.
function simRender(clock) {
  const scale = Number(clock.scale);
  const paused = Boolean(clock.paused);
  const scaleLabel = Number.isInteger(scale) ? scale.toFixed(0) : String(scale);
  const stateEl = document.getElementById("sim-state");
  stateEl.textContent = paused ? `Paused at ${scaleLabel}x` : `Running at ${scaleLabel}x`;
  stateEl.classList.toggle("paused", paused);
  document.querySelectorAll(".sim-speed").forEach(button => {
    button.classList.toggle("active", !paused && Number(button.dataset.scale) === scale);
  });
  document.getElementById("sim-pause").classList.toggle("active", paused);
  document.getElementById("sim-resume").classList.toggle("active", !paused);
}

async function simRequest(payload = null) {
  const result = document.getElementById("sim-result");
  try {
    const response = await fetch("/sim/time", payload == null ? undefined : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
    simRender(data);
    result.textContent = payload == null ? "" : "Simulation time updated.";
    result.className = "inject-result ok";
  } catch (error) {
    result.textContent = `Error: ${error.message}`;
    result.className = "inject-result err";
  }
}
document.querySelectorAll(".sim-speed").forEach(button => {
  button.addEventListener("click", () => simRequest({
    scale: Number(button.dataset.scale),
    paused: false,
  }));
});
document.getElementById("sim-pause").addEventListener("click", () => simRequest({ paused: true }));
document.getElementById("sim-resume").addEventListener("click", () => simRequest({ paused: false }));

// --- Fault controls. Eligibility is intentionally separate from the general
// mission-list filters: rejected/failed records remain visible in the main
// inspector but are never offered as fault-injection targets.
let faultMissions = [];
function isFaultEligible(mission) {
  const status = String(mission.status || "").toUpperCase();
  return !status.startsWith("FAILED") && !status.startsWith("REJECTED");
}
function faultSyncAircraftOptions() {
  const missionId = document.getElementById("fault-mission").value;
  const aircraftSelect = document.getElementById("fault-aircraft");
  const mission = faultMissions.find(item => item.mission_id === missionId);
  const aircraftIds = mission
    ? Array.from({ length: Math.max(0, Number(mission.N) || 0) }, (_, index) => String(index + 1))
    : [];
  const optionsKey = `${missionId}|${aircraftIds.join("|")}`;
  if (aircraftSelect.dataset.optKey !== optionsKey) {
    const current = aircraftSelect.value;
    aircraftSelect.dataset.optKey = optionsKey;
    aircraftSelect.innerHTML = '<option value="">Select aircraft…</option>'
      + aircraftIds.map(id => `<option value="${id}">UAV #${id}</option>`).join("");
    if (aircraftIds.includes(current)) aircraftSelect.value = current;
  }
  document.querySelectorAll(".fault-action").forEach(button => {
    button.disabled = !missionId || !aircraftSelect.value;
  });
}
function faultSyncMissionOptions(missions) {
  faultMissions = missions.filter(isFaultEligible);
  const select = document.getElementById("fault-mission");
  const ids = faultMissions.map(mission => mission.mission_id);
  const optionsKey = faultMissions
    .map(mission => `${mission.mission_id}:${mission.status}:${mission.N}`)
    .join("|");
  if (select.dataset.optKey !== optionsKey) {
    const current = select.value;
    select.dataset.optKey = optionsKey;
    select.innerHTML = '<option value="">Select mission…</option>'
      + faultMissions.map(mission => `<option value="${mission.mission_id}">${mission.mission_id} · ${mission.status}</option>`).join("");
    if (ids.includes(current)) select.value = current;
  }
  faultSyncAircraftOptions();
}
function faultRenderAlarms(alarms) {
  const selectedAircraft = Number(document.getElementById("fault-aircraft").value);
  const relevant = (alarms || []).filter(alarm => Number(alarm.aircraftId) === selectedAircraft);
  document.getElementById("fault-alarms").innerHTML = relevant.length
    ? relevant.map(alarm => `<div class="am-alarm-row"><span class="am-alarm-ac">#${alarm.aircraftId}</span><span class="alarm-badge alarm-${alarm.severity}">${alarm.severity}</span><span>${alarm.code}</span><span style="color:#8a94a6">${alarm.message}</span></div>`).join("")
    : '<div id="empty">No active alarms for the selected aircraft.</div>';
}
async function faultLoadAlarms() {
  const missionId = document.getElementById("fault-mission").value;
  const aircraftId = document.getElementById("fault-aircraft").value;
  if (!missionId || !aircraftId) {
    document.getElementById("fault-alarms").innerHTML = '<div id="empty">Select a mission and aircraft to monitor alarms.</div>';
    return;
  }
  try {
    const response = await fetch(`/alarms/${missionId}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
    faultRenderAlarms(data.alarms);
  } catch (error) {
    document.getElementById("fault-alarms").innerHTML = `<div class="inject-result err">Alarm refresh failed: ${error.message}</div>`;
  }
}
async function faultInject(failure) {
  const missionId = document.getElementById("fault-mission").value;
  const aircraftId = Number(document.getElementById("fault-aircraft").value);
  const result = document.getElementById("fault-result");
  if (!missionId || !aircraftId) return;
  result.textContent = "Injecting…";
  result.className = "inject-result";
  try {
    const response = await fetch(`/debug/inject/${missionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aircraft_id: aircraftId, failure }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
    result.textContent = `${failure} applied to UAV #${aircraftId}.`;
    result.className = "inject-result ok";
    await faultLoadAlarms();
  } catch (error) {
    result.textContent = `Error: ${error.message}`;
    result.className = "inject-result err";
  }
}
document.getElementById("fault-mission").addEventListener("change", () => {
  faultSyncAircraftOptions();
  faultLoadAlarms();
});
document.getElementById("fault-aircraft").addEventListener("change", () => {
  faultSyncAircraftOptions();
  faultLoadAlarms();
});
document.querySelectorAll(".fault-action").forEach(button => {
  button.addEventListener("click", () => faultInject(button.dataset.failure));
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
    document.getElementById("am-copy").innerHTML = copyBtnHtml(JSON.stringify({ alarms, metrics: aircraft }, null, 2), "Copy JSON");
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
  faultSyncMissionOptions(data.missions);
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
    // This mission's OWN planning worker's cache snapshot (bkz. routes.py#
    // _build_mission_debug_row) — a per-mission figure, not a system-wide one
    // (see /debug/architecture's cache note for why there is no single number).
    const gc = m.route_cache_stats && m.route_cache_stats.assembled_graph_cache;
    const cacheLabel = gc ? ` · graph-cache ${gc.hits_total}h/${gc.misses_total}m` : "";
    // corridor_widening: how many legs needed A* to retry with a wider
    // search corridor (bkz. state.py#mission_corridor_widening) — 0 legs
    // widened is the common/fast case, so this label only appears when it
    // actually happened (a route that took longer than usual to find).
    const cw = m.corridor_widening;
    const wideningLabel = cw && cw.legs_widened > 0
      ? ` · corridor widened (${cw.legs_widened}/${cw.total_legs} legs, max ${cw.max_widening_count}x)` : "";
    return `<details class="mission" data-id="${m.mission_id}" ${openAttr}>
      <summary>
        <span class="id-row"><span class="id">${m.mission_id}</span>${copyBtnHtml(m.mission_id, "")}</span>
        <span class="status ${statusClass(m.status)}">${m.status}</span>
        ${alarmBadgeHtml(m.alarm_count, m.alarm_max_severity)}
        <span class="meta">${t} · N=${m.N} · ${m.formation} · wp=${m.waypoints.length}${m.restricted_areas ? " · restricted zones=" + m.restricted_areas.length : ""}${m.orbit_center ? " · ORBIT r=" + m.orbit_radius_m + "m" : ""} · request=${reqSize}${routeSize ? " · route packet=" + routeSize : ""}${durationLabel ? " · planning time=" + durationLabel : ""}${cacheLabel}${wideningLabel}</span>
        <a class="detail-link" href="/debug/missions/${m.mission_id}" onclick="event.stopPropagation()" title="Open this mission's own page: full JSON, map, packets, physics, alarms &amp; metrics all in one place">Open Detail Page ↗</a>
      </summary>
      ${renderMapSVG(m)}
      <div class="pre-wrap">${copyBtnHtml(JSON.stringify(m, null, 2), "Copy JSON")}<pre>${JSON.stringify(m, null, 2).replace(/</g, "&lt;")}</pre></div>
    </details>`;
  }).join("");
}
document.getElementById("f-search").addEventListener("input", refresh);
document.getElementById("f-status").addEventListener("change", refresh);
document.getElementById("f-formation").addEventListener("change", refresh);
document.getElementById("f-alarms-only").addEventListener("change", refresh);
refresh();
refreshCaptureBadge();
simRequest();
setInterval(refresh, 1500);
setInterval(refreshCaptureBadge, 5000);
setInterval(simRequest, 5000);
setInterval(faultLoadAlarms, 2000);
</script>
</body></html>"""

# kinematik/debug_dashboard.py — DEBUG_MISSION_DETAIL_HTML
# /debug/missions/{mission_id}'in döndürdüğü tek-mission sayfası. Ayrı bir
# HTML doküman/script olduğu için DEBUG_DASHBOARD_HTML ile bazı küçük saf
# fonksiyonlar (statusClass/formatBytes/alarmBadgeHtml/renderMapSVG) BİLEREK
# tekrarlanır — bu panelin tamamı framework'süz, derlemesiz, tek-dosyalık
# gömülü string'ler olacak şekilde tasarlandı (bkz. DEBUG_DASHBOARD_HTML'in
# başlık yorumu); bunun için ayrı bir paylaşılan .js dosyası eklemek bu
# projeye yeni bir yapı sokardı ki istenen bu değil. Mission id, sunucu tarafı
# bir şablon parametresi DEĞİL — sayfa yüklenince location.pathname'den
# istemci tarafında okunur, böylece bu string main.py/routes.py'nin geri
# kalanı gibi mission başına yeniden oluşturulmaz, tek bir sabit kalır.
DEBUG_MISSION_DETAIL_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>Mission Detail</title>
<style>
  body { font-family: ui-monospace, monospace; background:#0b0e14; color:#d7dde5; margin:0; padding:16px; }
  h1 { font-size:15px; color:#8ab4f8; margin:0; }
  h2 { font-size:13px; color:#8ab4f8; margin:0 0 10px; }
  h3 { font-size:11px; color:#8a94a6; margin:0 0 4px; }
  .topbar { display:flex; align-items:center; gap:10px; margin-bottom:12px; flex-wrap:wrap; }
  .nav-link { color:#8ab4f8; font-size:12px; text-decoration:none; border:1px solid #2a3040; border-radius:4px; padding:4px 10px; }
  .nav-link:hover { background:#1a1f2b; }
  .status { padding:1px 8px; border-radius:10px; font-size:11px; font-weight:700; }
  .st-READY, .st-ACCEPTED { background:#1e3a2a; color:#4ade80; }
  .st-FAILED, .st-REJECTED { background:#3a1e1e; color:#f87171; }
  .st-other { background:#2a2a1e; color:#facc15; }
  .section { border:1px solid #2a3040; border-radius:6px; margin-bottom:16px; padding:10px 14px; background:#12151d; }
  .meta { color:#8a94a6; font-size:12px; }
  pre { white-space:pre-wrap; word-break:break-all; background:#0b0e14; border:1px solid #232838; border-radius:4px; padding:8px; margin-top:8px; font-size:12px; }
  #empty { color:#8a94a6; font-size:12px; }
  .copy-btn { display:inline-flex; align-items:center; gap:3px; padding:1px 7px; font-size:10px; font-family:inherit; background:#1a1f2b; color:#8a94a6; border:1px solid #2a3040; border-radius:3px; cursor:pointer; line-height:1.6; }
  .copy-btn:hover { color:#8ab4f8; border-color:#8ab4f8; }
  .copy-btn.copied { color:#4ade80; border-color:#4ade80; }
  .id-row { display:inline-flex; align-items:center; gap:6px; }
  .pre-wrap { position:relative; }
  .pre-wrap .copy-btn { position:absolute; top:6px; right:6px; }
  .section-copy { float:right; }
  .mapwrap { background:#0b0e14; border:1px solid #232838; border-radius:4px; margin-top:8px; padding:6px; }
  .maplegend { display:flex; gap:12px; font-size:10px; color:#8a94a6; padding:2px 4px 4px; }
  .maplegend span { display:inline-flex; align-items:center; gap:4px; }
  .dot { width:8px; height:8px; border-radius:50%; display:inline-block; }
  .pv-controls { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:8px; }
  .pv-controls select, .pv-controls button, .pv-controls input, .pv-controls label { background:#1a1f2b; color:#d7dde5; border:1px solid #2a3040; border-radius:4px; padding:4px 10px; font-family:inherit; font-size:12px; cursor:pointer; }
  .pv-controls button:disabled { opacity:0.4; cursor:default; }
  .pv-counter { color:#8a94a6; font-size:12px; }
  .pv-ac { border:1px solid #232838; border-radius:4px; padding:8px; margin-top:8px; }
  .pv-ac-title { color:#facc15; font-size:12px; font-weight:700; margin-bottom:4px; }
  .pv-cols { display:flex; gap:16px; flex-wrap:wrap; }
  .pv-cols > div { min-width:220px; }
  .pv-ac-bytes { margin-top:8px; padding-top:6px; border-top:1px dashed #232838; font-size:11px; color:#8ab4f8; }
  .pv-ac.pv-ac-hidden { display:none; }
  .alarm-badge { padding:1px 8px; border-radius:10px; font-size:11px; font-weight:700; }
  .alarm-INFO { background:#1a2a3a; color:#7dd3fc; }
  .alarm-WARNING { background:#2a2a1e; color:#facc15; }
  .alarm-ERROR { background:#3a2a1e; color:#fb923c; }
  .alarm-CRITICAL { background:#3a1e1e; color:#f87171; }
  .am-alarm-row { display:flex; gap:8px; align-items:baseline; padding:4px 0; border-bottom:1px dashed #232838; font-size:12px; }
  .am-alarm-row:last-child { border-bottom:none; }
  .am-alarm-ac { color:#8ab4f8; font-weight:700; min-width:34px; }
  table.dt { width:100%; border-collapse:collapse; font-size:11px; margin-top:6px; }
  table.dt th, table.dt td { text-align:left; padding:3px 8px; border-bottom:1px solid #232838; white-space:nowrap; }
  table.dt th { color:#8a94a6; font-weight:600; position:sticky; top:0; background:#12151d; }
  .table-scroll { overflow-x:auto; }
  .live-toggle { font-size:12px; color:#8a94a6; display:flex; align-items:center; gap:4px; cursor:pointer; }
  .latency-sparkline { display:block; margin-top:8px; }
</style></head>
<body>
<div class="topbar">
  <a href="/debug/missions" class="nav-link">← Mission List</a>
  <a href="/debug/architecture" class="nav-link">System Architecture →</a>
  <h1 id="page-title">Mission …</h1>
  <span id="page-title-copy"></span>
  <span class="status st-other" id="page-status">…</span>
</div>

<div class="section" id="overview-section">
  <h2>Overview &amp; Map</h2>
  <div id="overview-body"><div id="empty">Loading…</div></div>
</div>

<div class="section" id="cache-section">
  <h2>Route Planner Cache (this mission's worker)<span id="cache-copy" class="section-copy"></span></h2>
  <div id="cache-body"><div id="empty">Loading…</div></div>
  <h3 style="margin-top:14px;">Corridor Widening</h3>
  <div id="widening-body"><div id="empty">Loading…</div></div>
</div>

<div class="section" id="raw-section">
  <h2>Raw Mission Record (POST /plan payload + backend-derived fields)<span id="raw-copy" class="section-copy"></span></h2>
  <div id="raw-body"><div id="empty">Loading…</div></div>
</div>

<div class="section" id="pv-section">
  <h2>Packet Inspector — raw MAVLink fields and processed wire row actually sent over WS</h2>
  <div class="pv-controls">
    <button id="pv-prev" disabled>&larr; Back</button>
    <span class="pv-counter" id="pv-counter">—</span>
    <button id="pv-next" disabled>Next &rarr;</button>
    <input type="text" id="pv-ac-filter" placeholder="Filter by UAV id (e.g. 3)" style="width:150px;">
    <label class="live-toggle"><input type="checkbox" id="pv-livetail" style="width:auto;padding:0;"> Live tail</label>
    <button id="pv-export" disabled title="Download the loaded packet log as JSON">Download (JSON)</button>
    <span id="pv-copy-all"></span>
  </div>
  <div id="pv-body"><div id="empty">No packets captured yet for this mission…</div></div>
  <svg class="latency-sparkline" id="pv-latency" width="100%" height="40" viewBox="0 0 420 40" style="display:none"></svg>
</div>

<div class="section" id="physics-section">
  <h2>Physics — leader + every aircraft's intermediate kinematic/energy state<span id="physics-copy" class="section-copy"></span></h2>
  <div class="pv-controls">
    <label class="live-toggle"><input type="checkbox" id="phys-livetail" style="width:auto;padding:0;" checked> Live tail (2s)</label>
    <span class="meta" id="phys-updated"></span>
  </div>
  <div id="physics-body"><div id="empty">Loading… (only available once the mission is READY and flying)</div></div>
</div>

<div class="section" id="am-section">
  <h2>Alarms &amp; Derived Metrics<span id="am-copy" class="section-copy"></span></h2>
  <div id="am-body"><div id="empty">Loading…</div></div>
</div>

<script>
const MISSION_ID = location.pathname.split("/").filter(Boolean).pop();
document.title = `Mission ${MISSION_ID} — Detail`;

// ── Copy-to-clipboard — same helper as the mission-list page (DEBUG_DASHBOARD_HTML),
// duplicated per this file's own "no shared .js file" convention (see its header comment).
async function copyToClipboard(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch (e2) { /* nothing more to try */ }
    document.body.removeChild(ta);
  }
  if (!btn) return;
  const original = btn.textContent;
  btn.textContent = "Copied!";
  btn.classList.add("copied");
  clearTimeout(btn._copyResetTimer);
  btn._copyResetTimer = setTimeout(() => { btn.textContent = original; btn.classList.remove("copied"); }, 1200);
}
function escapeHtmlAttr(text) {
  return String(text).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function copyBtnHtml(text, label, extraClass) {
  return `<button type="button" class="copy-btn ${extraClass || ""}" data-copy="${escapeHtmlAttr(text)}" onclick="event.stopPropagation();copyToClipboard(this.dataset.copy,this)" title="Copy to clipboard">📋 ${label}</button>`;
}
document.getElementById("page-title-copy").innerHTML = copyBtnHtml(MISSION_ID, "Copy ID");

function statusClass(s) {
  if (!s) return "st-other";
  if (s.startsWith("FAILED") || s.startsWith("REJECTED")) return "st-FAILED";
  if (s === "READY" || s === "ACCEPTED") return "st-READY";
  return "st-other";
}
function formatBytes(n) {
  if (n == null) return null;
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(2)} KB`;
}
function alarmBadgeHtml(count, maxSeverity) {
  if (!count) return "";
  return `<span class="alarm-badge alarm-${maxSeverity || "INFO"}">⚠ ${count}</span>`;
}

// Same equirectangular projection as the mission list page (DEBUG_DASHBOARD_HTML's
// renderMapSVG) — duplicated intentionally, see this file's own header comment.
function renderMapSVG(m) {
  const pts = [];
  if (m.start) pts.push({ lat: m.start.lat, lon: m.start.lon, kind: "start", label: "Start" });
  if (m.goal) pts.push({ lat: m.goal.lat, lon: m.goal.lon, kind: "goal", label: "Goal" });
  (m.waypoints || []).forEach((wp, i) => pts.push({ lat: wp.lat, lon: wp.lon, kind: "wp", label: `Waypoint ${i + 1}` }));
  const zoneRings = (m.restricted_areas || []).map(z => z.points_lonlat.map(([lon, lat]) => ({ lat, lon })));
  zoneRings.forEach(ring => ring.forEach(p => pts.push({ ...p, kind: "zone" })));
  const failSegments = [];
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
  const cosLat = Math.cos((latMin + latMax) / 2 * Math.PI / 180);
  const lonSpan = (lonMax - lonMin + 2 * padLon) * cosLat || 1;
  const latSpan = (latMax - latMin + 2 * padLat) || 1;
  const scale = Math.min(W / lonSpan, H / latSpan);
  const ox = (W - lonSpan * scale) / 2, oy = (H - latSpan * scale) / 2;
  const px = lon => ox + ((lon - (lonMin - padLon)) * cosLat) * scale;
  const py = lat => H - (oy + (lat - (latMin - padLat)) * scale);

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:520px;display:block">`;
  svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="#0b0e14"/>`;
  zoneRings.forEach(ring => {
    if (ring.length < 3) return;
    const d = ring.map(p => `${px(p.lon)},${py(p.lat)}`).join(" ");
    svg += `<polygon points="${d}" fill="#ff3b55" fill-opacity="0.12" stroke="#ff3b55" stroke-width="1.5" stroke-dasharray="4,3"/>`;
  });
  // Requested route, IN ORDER (start -> waypoints as given in the request ->
  // goal) — see the list-page copy of this function for why the old single
  // straight start-goal line plus unconnected waypoint dots looked wrong for
  // many-waypoint missions. Not the obstacle-avoiding path actually flown
  // (that geometry isn't in this row).
  const routePts = [];
  if (m.start) routePts.push(m.start);
  (m.waypoints || []).forEach(wp => routePts.push(wp));
  if (m.goal) routePts.push(m.goal);
  if (routePts.length >= 2) {
    const d = routePts.map(p => `${px(p.lon)},${py(p.lat)}`).join(" ");
    svg += `<polyline points="${d}" fill="none" stroke="#8ab4f8" stroke-width="1.5" stroke-dasharray="5,4"/>`;
  }
  failSegments.forEach(seg => {
    const color = seg.kind === "restricted_zone" ? "#ff3b55" : "#f59e0b";
    if (seg.b) svg += `<line x1="${px(seg.a.lon)}" y1="${py(seg.a.lat)}" x2="${px(seg.b.lon)}" y2="${py(seg.b.lat)}" stroke="${color}" stroke-width="3"/>`;
    const mid = seg.b ? { lat: (seg.a.lat + seg.b.lat) / 2, lon: (seg.a.lon + seg.b.lon) / 2 } : seg.a;
    svg += `<circle cx="${px(mid.lon)}" cy="${py(mid.lat)}" r="4" fill="${color}"/>`;
    svg += `<text x="${px(mid.lon) + 6}" y="${py(mid.lat) - 6}" fill="${color}" font-size="9">${seg.label}</text>`;
  });
  if (m.start) svg += `<circle cx="${px(m.start.lon)}" cy="${py(m.start.lat)}" r="6" fill="#4ade80" stroke="#0b0e14" stroke-width="1.5"/>`;
  if (m.goal) svg += `<circle cx="${px(m.goal.lon)}" cy="${py(m.goal.lat)}" r="6" fill="#f87171" stroke="#0b0e14" stroke-width="1.5"/>`;
  (m.waypoints || []).forEach((wp, i) => {
    svg += `<circle cx="${px(wp.lon)}" cy="${py(wp.lat)}" r="4" fill="#8ab4f8" stroke="#0b0e14" stroke-width="1"/>`;
    svg += `<text x="${px(wp.lon) + 6}" y="${py(wp.lat) - 6}" fill="#8ab4f8" font-size="8">${i + 1}</text>`;
  });
  svg += "</svg>";
  return `<div class="mapwrap">${svg}
    <div class="maplegend">
      <span><i class="dot" style="background:#4ade80"></i>Start</span>
      <span><i class="dot" style="background:#f87171"></i>Goal</span>
      <span><i class="dot" style="background:#8ab4f8"></i>Requested route order (straight-line — not the obstacle-avoiding path actually flown)</span>
      ${zoneRings.length ? '<span><i class="dot" style="background:#ff3b55"></i>Restricted zone</span>' : ""}
      ${failSegments.length ? '<span><i class="dot" style="background:#f59e0b"></i>Failure point (climb/collision)</span>' : ""}
    </div>
  </div>`;
}

// --- Overview + Raw JSON: GET /debug/missions/{id}/data (single-mission
// row — same shape as one entry of /debug/missions/data, see routes.py's
// _build_mission_debug_row, shared by both endpoints so they can't diverge).
async function loadOverview() {
  const res = await fetch(`/debug/missions/${MISSION_ID}/data`);
  if (!res.ok) {
    document.getElementById("overview-body").innerHTML = '<div id="empty">Mission not found — it may predate this backend process or have aged out of the debug log.</div>';
    document.getElementById("raw-body").innerHTML = "";
    return;
  }
  const m = await res.json();
  document.getElementById("page-title").textContent = `Mission ${m.mission_id}`;
  const statusEl = document.getElementById("page-status");
  statusEl.textContent = m.status;
  statusEl.className = `status ${statusClass(m.status)}`;
  const t = new Date(m.received_at * 1000).toLocaleTimeString("en-GB", { hour12: false });
  const reqSize = formatBytes(m.request_bytes);
  const routeSize = formatBytes(m.route_packet_bytes);
  const durationLabel = m.planning_duration_seconds == null ? null : `${m.planning_duration_seconds.toFixed(2)}s`;
  document.getElementById("overview-body").innerHTML = `
    <div class="meta">${t} · N=${m.N} · ${m.formation} · waypoints=${m.waypoints.length}${m.restricted_areas ? " · restricted zones=" + m.restricted_areas.length : ""}${m.orbit_center ? " · ORBIT r=" + m.orbit_radius_m + "m" : ""} · request=${reqSize}${routeSize ? " · route packet=" + routeSize : ""}${durationLabel ? " · planning time=" + durationLabel : ""} ${alarmBadgeHtml(m.alarm_count, m.alarm_max_severity)}</div>
    ${renderMapSVG(m) || '<div id="empty">Not enough geometry to plot (need at least start+goal).</div>'}`;
  renderCacheSection(m.route_cache_stats, m.corridor_widening);
  const rawJson = JSON.stringify(m, null, 2);
  document.getElementById("raw-copy").innerHTML = copyBtnHtml(rawJson, "Copy JSON");
  document.getElementById("raw-body").innerHTML = `<pre>${rawJson.replace(/</g, "&lt;")}</pre>`;
}

// route_cache_stats: this mission's OWN planning-worker's tile-blob/
// assembled-graph LRU snapshot (bkz. routes.py#_build_mission_debug_row) —
// a per-mission figure, since each worker process holds an independent cache
// (see /debug/architecture's cache note for why there's no single global
// number). null: mission hasn't reached READY/FAILED yet, or the active
// profile uses the ResidentTileProvider mmap path (no LRU cache to report).
function renderCacheSection(stats, widening) {
  const body = document.getElementById("cache-body");
  if (!stats) {
    document.getElementById("cache-copy").innerHTML = "";
    body.innerHTML = '<div id="empty">No cache snapshot for this mission (still planning, or the active profile has no tile/graph LRU to report).</div>';
  } else {
    document.getElementById("cache-copy").innerHTML = copyBtnHtml(JSON.stringify(stats, null, 2), "Copy JSON");
    const row = (label, c) => c ? `
      <tr><td>${label}</td><td>${c.hits_total}</td><td>${c.misses_total}</td>
      <td>${c.hits_total + c.misses_total > 0 ? Math.round(100 * c.hits_total / (c.hits_total + c.misses_total)) + "%" : "n/a"}</td>
      <td>${c.cached_bytes != null ? (c.cached_bytes / 1024 / 1024).toFixed(1) + " MB" : "n/a"} / ${c.budget_bytes != null ? (c.budget_bytes / 1024 / 1024).toFixed(0) + " MB" : "n/a"}</td>
      <td>${c.evictions_total ?? "n/a"}</td></tr>` : "";
    body.innerHTML = `<div class="table-scroll"><table class="dt">
      <thead><tr><th>Cache</th><th>Hits</th><th>Misses</th><th>Hit rate</th><th>Size / budget</th><th>Evictions</th></tr></thead>
      <tbody>${row("Tile-blob (compressed, per-tile)", stats.tile_blob_cache)}${row("Assembled graph (per tile-set, merged CSR)", stats.assembled_graph_cache)}</tbody>
    </table></div>`;
  }
  // corridor_widening: how many legs of THIS mission needed A* to retry with
  // a wider search corridor (bkz. uav/service.py's W,2W,4W,8W widening,
  // state.py#mission_corridor_widening). 0 legs widened is the fast/common
  // case and renders as a quiet note, not a warning.
  const cwBody = document.getElementById("widening-body");
  if (!cwBody) return;
  if (!widening) {
    cwBody.innerHTML = '<div id="empty">No widening snapshot for this mission (still planning).</div>';
  } else if (widening.legs_widened === 0) {
    cwBody.innerHTML = `<div class="note">All ${widening.total_legs} leg(s) found a path at the default corridor width — no widening needed.</div>`;
  } else {
    cwBody.innerHTML = `<div class="meta">${widening.legs_widened} / ${widening.total_legs} leg(s) needed a wider search corridor · ${widening.widening_steps_total} total widening step(s) · max ${widening.max_widening_count}x width on any single leg</div>`;
  }
}

// --- Packet Inspector — same UI/behavior as the mission-list page's Packet
// Inspector, just permanently scoped to MISSION_ID (no mission picker needed).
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
    document.getElementById("pv-copy-all").innerHTML = "";
    return;
  }
  prevBtn.disabled = pvIndex <= 0;
  nextBtn.disabled = pvIndex >= pvPackets.length - 1;
  const pkt = pvPackets[pvIndex];
  const t = new Date(pkt.t * 1000).toLocaleTimeString("en-GB", { hour12: false });
  const sizeLabel = formatBytes(pkt.bytes);
  counter.textContent = `Packet ${pvIndex + 1} / ${pvPackets.length} — ${t}${sizeLabel ? " · " + sizeLabel : ""}`;
  document.getElementById("pv-copy-all").innerHTML = copyBtnHtml(JSON.stringify(pkt, null, 2), "Copy this packet (all UAVs)");
  const acFilter = document.getElementById("pv-ac-filter").value.trim();
  body.innerHTML = pkt.aircraft.map(ac => `
    <div class="pv-ac${acFilter && String(ac.aircraftId) !== acFilter ? " pv-ac-hidden" : ""}">
      <div class="pv-ac-title">UAV #${ac.aircraftId} ${copyBtnHtml(JSON.stringify(ac, null, 2), "Copy")}</div>
      <div class="pv-cols">
        <div><h3>Full simulated state (raw)</h3><pre>${JSON.stringify(ac.raw, null, 2)}</pre></div>
        <div><h3>Wire row (processed)</h3><pre>${JSON.stringify(ac.wireRow, null, 2)}</pre></div>
      </div>
      <div class="pv-ac-bytes">This aircraft's 3 frames (GLOBAL_POSITION_INT+SYS_STATUS+BATTERY_STATUS): ${ac.bytes == null ? "—" : formatBytes(ac.bytes) + ` (${ac.bytes} bytes)`}</div>
    </div>`).join("");
  document.getElementById("pv-export").disabled = false;
  pvRenderLatencySparkline();
}
function pvRenderLatencySparkline() {
  const svg = document.getElementById("pv-latency");
  if (pvPackets.length < 3) { svg.style.display = "none"; return; }
  const deltasMs = [];
  for (let i = 1; i < pvPackets.length; i++) deltasMs.push((pvPackets[i].t - pvPackets[i - 1].t) * 1000);
  const maxMs = Math.max(...deltasMs, 1);
  const W = 420, H = 40, stepX = W / (deltasMs.length - 1 || 1);
  const points = deltasMs.map((d, i) => `${(i * stepX).toFixed(1)},${(H - (d / maxMs) * (H - 4) - 2).toFixed(1)}`).join(" ");
  svg.style.display = "block";
  svg.innerHTML = `<polyline points="${points}" fill="none" stroke="#8ab4f8" stroke-width="1.5"/><text x="2" y="10" fill="#8a94a6" font-size="9">tick interval (ms) · max ${maxMs.toFixed(0)}ms</text>`;
}
async function pvLoad() {
  const res = await fetch(`/debug/missions/${MISSION_ID}/packets`);
  const data = await res.json();
  pvPackets = data.packets || [];
  pvIndex = pvPackets.length ? pvPackets.length - 1 : 0;
  pvRenderCurrent();
}
document.getElementById("pv-prev").addEventListener("click", () => { if (pvIndex > 0) { pvIndex--; pvRenderCurrent(); } });
document.getElementById("pv-next").addEventListener("click", () => { if (pvIndex < pvPackets.length - 1) { pvIndex++; pvRenderCurrent(); } });
document.getElementById("pv-ac-filter").addEventListener("input", () => { if (pvPackets.length) pvRenderCurrent(); });
let pvLiveTailTimer = null;
document.getElementById("pv-livetail").addEventListener("change", (e) => {
  if (pvLiveTailTimer) { clearInterval(pvLiveTailTimer); pvLiveTailTimer = null; }
  if (e.target.checked) pvLiveTailTimer = setInterval(pvLoad, 1000);
});
document.getElementById("pv-export").addEventListener("click", () => {
  if (!pvPackets.length) return;
  const blob = new Blob([JSON.stringify(pvPackets, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `${MISSION_ID}-packets.json`; a.click();
  URL.revokeObjectURL(url);
});

// --- Physics — GET /debug/missions/{id}/physics, previously only reachable
// via curl/raw JSON; this is its first UI surface. 404s until the mission
// reaches READY and starts flying (see routes.py#api_debug_mission_physics),
// which is expected, not an error — shown as the same quiet "not ready yet"
// state the rest of this dashboard already uses for that condition.
function physicsRow(ac) {
  return `<tr>
    <td>${ac.aircraftId != null ? "#" + ac.aircraftId : "LEADER"}</td>
    <td>${ac.status}</td>
    <td>${ac.speed_mps}</td>
    <td>${ac.altitude_m}</td>
    <td>${ac.vz_mps}</td>
    <td>${ac.roll_deg}</td>
    <td>${ac.pitch_deg}</td>
    <td>${ac.flight_path_angle_deg}</td>
    <td>${ac.angle_of_attack_deg}</td>
    <td>${ac.yaw_deg}</td>
    <td>${ac.yaw_rate_deg_s}</td>
    <td>${ac.battery_pct}</td>
    <td>${ac.fuel_pct}</td>
    <td>${ac.motor_rpm}</td>
    <td>${ac.propulsion_power_w}</td>
    <td>${ac.separation_min_m ?? "—"}</td>
  </tr>`;
}
async function physicsLoad() {
  const body = document.getElementById("physics-body");
  const updated = document.getElementById("phys-updated");
  try {
    const res = await fetch(`/debug/missions/${MISSION_ID}/physics`);
    if (!res.ok) {
      body.innerHTML = '<div id="empty">Not available yet — mission isn\\'t READY/flying, or has already ended.</div>';
      return;
    }
    const data = await res.json();
    const rows = [physicsRow({ aircraftId: null, ...data.leader }), ...data.aircraft.map(physicsRow)].join("");
    body.innerHTML = `<div class="table-scroll"><table class="dt"><thead><tr>
      <th>UAV</th><th>Status</th><th>Speed (m/s)</th><th>Alt (m)</th><th>VS (m/s)</th>
      <th>Roll (°)</th><th>Pitch (°)</th><th>FPA (°)</th><th>AoA (°)</th><th>Yaw (°)</th><th>Yaw Rate (°/s)</th>
      <th>Battery (%)</th><th>Fuel (%)</th><th>Motor RPM</th><th>Power (W)</th><th>Min Sep (m)</th>
    </tr></thead><tbody>${rows}</tbody></table></div>`;
    updated.textContent = `Updated ${new Date(data.t * 1000).toLocaleTimeString("en-GB", { hour12: false })}`;
    document.getElementById("physics-copy").innerHTML = copyBtnHtml(JSON.stringify(data, null, 2), "Copy JSON");
  } catch (e) {
    body.innerHTML = '<div id="empty">Failed to load.</div>';
  }
}
let physTimer = null;
function physicsScheduleTail() {
  if (physTimer) { clearInterval(physTimer); physTimer = null; }
  if (document.getElementById("phys-livetail").checked) physTimer = setInterval(physicsLoad, 2000);
}
document.getElementById("phys-livetail").addEventListener("change", physicsScheduleTail);

// --- Alarms & Derived Metrics — same shape as the mission-list page's
// Alarms & Derived Metrics panel, permanently scoped to MISSION_ID.
async function amLoad() {
  const body = document.getElementById("am-body");
  try {
    const [alarmsRes, metricsRes] = await Promise.all([
      fetch(`/alarms/${MISSION_ID}`),
      fetch(`/plan/telemetry-extra/${MISSION_ID}`),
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
      ? alarms.map(a => `<div class="am-alarm-row"><span class="am-alarm-ac">#${a.aircraftId}</span><span class="alarm-badge alarm-${a.severity}">${a.severity}</span><span>${a.code}</span><span style="color:#8a94a6">${a.message}</span></div>`).join("")
      : '<div style="color:#8a94a6;font-size:12px;">No active alarms.</div>';
    const metricsRows = aircraft.map(ac => `<tr><td>#${ac.aircraftId}</td><td>${ac.riskScore}</td><td>${ac.batteryMinutesRemaining} min</td><td>${ac.fuelRangeKm} km</td></tr>`).join("");
    const metricsHtml = aircraft.length
      ? `<table class="dt"><thead><tr><th>UAV</th><th>Risk score</th><th>Battery (until RTB)</th><th>Fuel range</th></tr></thead><tbody>${metricsRows}</tbody></table>`
      : '<div style="color:#8a94a6;font-size:12px;">No metrics.</div>';
    body.innerHTML = `<h3>Active alarms</h3>${alarmsHtml}<h3 style="margin-top:10px;">Derived metrics</h3>${metricsHtml}`;
    document.getElementById("am-copy").innerHTML = copyBtnHtml(JSON.stringify({ alarms, metrics: aircraft }, null, 2), "Copy JSON");
  } catch (e) {
    body.innerHTML = '<div id="empty">Failed to load.</div>';
  }
}

loadOverview();
pvLoad();
physicsLoad();
physicsScheduleTail();
amLoad();
setInterval(loadOverview, 3000);
setInterval(amLoad, 3000);
</script>
</body></html>"""

# kinematik/debug_dashboard.py — DEBUG_ARCHITECTURE_HTML
# /debug/architecture: a static reference page (plus a couple of live /health
# pings) explaining the actual request/data flow across every process this
# system is made of. Written because "proxy" and "gateway" in this codebase
# do NOT mean what those words usually mean in a web app, and that's a real,
# repeated source of confusion:
#   - Code/proxy/backendAdapter is a JS *module-resolution alias* (the "@proxy"
#     import path in vite.config.js) — there is no network hop, no reverse
#     proxy process, nothing to start or point at a port. The frontend calls
#     the backend directly.
#   - Code/gateway is a SEPARATE, OPTIONAL process — a MAVLink byte-relay for
#     real hardware/SITL — that is only used in "real MAVLink" telemetry mode.
#     It has nothing to do with the "backend" telemetry mode this whole debug
#     dashboard (/debug/missions and everything under it) is built around;
#     the two modes are mutually exclusive per Code/frontend/.env.local's
#     VITE_TELEMETRY_ENGINE setting (see how_to_run.md §6-9).
# Facts here (ports, env vars, endpoints) are cross-checked against
# how_to_run.md and the actual route/config files, not just described from
# memory — keep it that way if this ever needs updating.
DEBUG_ARCHITECTURE_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>System Architecture</title>
<style>
  body { font-family: ui-monospace, monospace; background:#0b0e14; color:#d7dde5; margin:0; padding:16px; max-width:1100px; }
  h1 { font-size:15px; color:#8ab4f8; margin:0; }
  h2 { font-size:13px; color:#8ab4f8; margin:0 0 10px; }
  h3 { font-size:12px; color:#facc15; margin:14px 0 6px; }
  .topbar { display:flex; align-items:center; gap:10px; margin-bottom:16px; flex-wrap:wrap; }
  .nav-link { color:#8ab4f8; font-size:12px; text-decoration:none; border:1px solid #2a3040; border-radius:4px; padding:4px 10px; }
  .nav-link:hover { background:#1a1f2b; }
  .section { border:1px solid #2a3040; border-radius:6px; margin-bottom:16px; padding:10px 14px; background:#12151d; }
  p { font-size:12px; line-height:1.6; color:#d7dde5; margin:0 0 8px; }
  code { background:#1a1f2b; border:1px solid #2a3040; border-radius:3px; padding:1px 5px; font-size:11px; color:#8ab4f8; }
  .note { font-size:12px; color:#8a94a6; }
  .warn { color:#facc15; }
  table.dt { width:100%; border-collapse:collapse; font-size:12px; margin-top:6px; }
  table.dt th, table.dt td { text-align:left; padding:5px 10px; border-bottom:1px solid #232838; }
  table.dt th { color:#8a94a6; font-weight:600; }
  .flow-row { display:flex; align-items:stretch; gap:0; flex-wrap:wrap; margin:14px 0; }
  .box { border:1px solid #2a3040; border-radius:6px; padding:10px 12px; background:#0b0e14; min-width:160px; flex:1; }
  .box.dim { opacity:0.55; border-style:dashed; }
  .box-title { font-weight:700; font-size:12px; color:#8ab4f8; margin-bottom:4px; }
  .box-port { font-size:11px; color:#facc15; }
  .box-desc { font-size:11px; color:#8a94a6; margin-top:4px; }
  .arrow { display:flex; align-items:center; justify-content:center; min-width:44px; color:#8a94a6; font-size:18px; }
  .arrow-label { font-size:9px; color:#8a94a6; text-align:center; }
  .status-pill { display:inline-flex; align-items:center; gap:6px; font-size:12px; padding:3px 10px; border-radius:10px; font-weight:700; }
  .status-up { background:#1e3a2a; color:#4ade80; }
  .status-down { background:#3a1e1e; color:#f87171; }
  .status-unknown { background:#2a2a1e; color:#facc15; }
  .status-grid { display:flex; gap:16px; flex-wrap:wrap; }
  ol.steps { font-size:12px; line-height:1.9; padding-left:20px; }
  ol.steps li { margin-bottom:4px; }
  .copy-btn { display:inline-flex; align-items:center; gap:3px; padding:1px 7px; font-size:10px; font-family:inherit; background:#1a1f2b; color:#8a94a6; border:1px solid #2a3040; border-radius:3px; cursor:pointer; line-height:1.6; }
  .copy-btn:hover { color:#8ab4f8; border-color:#8ab4f8; }
  .copy-btn.copied { color:#4ade80; border-color:#4ade80; }
  .section-copy { float:right; }
  .stat-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(190px, 1fr)); gap:8px; margin-top:8px; }
  .stat-box { border:1px solid #2a3040; border-radius:5px; padding:7px 10px; background:#0b0e14; }
  .stat-box .stat-label { font-size:10px; color:#8a94a6; text-transform:uppercase; letter-spacing:0.03em; }
  .stat-box .stat-value { font-size:15px; color:#d7dde5; font-weight:700; margin-top:2px; }
  .stat-box .stat-value.ok { color:#4ade80; }
  .stat-box .stat-value.warn { color:#facc15; }
  .stat-box .stat-value.bad { color:#f87171; }
  .stat-sub { font-size:10px; color:#8a94a6; margin-top:8px; }
</style></head>
<body>
<div class="topbar">
  <a href="/debug/missions" class="nav-link">← Mission List</a>
  <h1>System Architecture — every process, port, and hop in the pipeline</h1>
</div>

<div class="section">
  <h2>Live status (checked from your browser, right now)</h2>
  <div class="status-grid">
    <span>Backend (this process, :8000) <span class="status-pill status-unknown" id="status-backend">checking…</span></span>
    <span>Gateway (:8765, optional/real-MAVLink-only) <span class="status-pill status-unknown" id="status-gateway">checking…</span></span>
  </div>
  <p class="note" style="margin-top:8px;">The gateway check is a cross-origin request from this page to a different port — it can fail with "unreachable" even when the gateway <em>is</em> running, if its CORS policy doesn't allow it. Treat "unreachable" as "can't confirm from here," not proof it's down; a reliable check is <code>curl http://127.0.0.1:8765/health</code> from a terminal.</p>
</div>

<div class="section">
  <h2>Route planner: cache &amp; performance <span class="section-copy" id="health-copy"></span></h2>
  <p class="note">Pulled from <code>GET /health</code> every few seconds. Planning always runs in an isolated worker process (<code>PLANNING_POOL_WORKERS</code>, see Mode 1 below) with its own independent tile-blob/assembled-graph LRU cache — so this is <strong>not a single live global counter</strong>, it's the snapshot the <em>most recently completed mission's worker</em> reported (see that mission's own card on the <a href="/debug/missions" class="nav-link" style="padding:0;border:none;">mission list</a> for the authoritative per-mission figure). The <strong>assembled-graph cache</strong> row is the direct payoff of this session's <code>/plan</code> latency fix (<code>uav/tileprovider.py#SQLiteTileProvider</code>): it skips a full zstd-decompress + CSR-merge (the single biggest cost in the 139–647s planning times that were reported) whenever a later leg/retry re-requests the same tile set. A low hit rate on a route with many waypoints/corridor-widening retries usually means the budget is too small for that mission's footprint, not that the cache isn't working.</p>
  <div id="health-stats" class="stat-grid"><span class="note">loading…</span></div>
  <div class="stat-sub" id="health-updated"></div>
</div>

<div class="section">
  <h2>Mode 1 (normal / default for this dashboard): frontend ⇄ backend directly</h2>
  <p>This is the mode every other page in this debug dashboard assumes (<code>VITE_TELEMETRY_ENGINE=backend</code> in <code>Code/frontend/.env.local</code>). There is <span class="warn">no reverse-proxy process</span> between the frontend and backend — the browser talks straight to <code>http://127.0.0.1:8000</code>.</p>
  <div class="flow-row">
    <div class="box">
      <div class="box-title">Frontend</div>
      <div class="box-port">:5173 (Vite dev server)</div>
      <div class="box-desc">React + Cesium UI. <code>Code/frontend/src</code>. Runs <code>npm run dev</code>.</div>
    </div>
    <div class="arrow">⇄<div class="arrow-label">direct HTTP fetch<br>+ WebSocket</div></div>
    <div class="box">
      <div class="box-title">Backend (kinematik)</div>
      <div class="box-port">:8000 (FastAPI / uvicorn)</div>
      <div class="box-desc"><code>Code/backend/kinematik</code>. <code>/plan</code>, <code>/ws/telemetry/{id}</code>, <code>/timeline/*</code>, <code>/debug/*</code>. Runs the 50Hz swarm physics simulation per mission.</div>
    </div>
  </div>
  <p><strong>Where "proxy" fits in:</strong> <code>Code/proxy/backendAdapter</code> (imported in frontend code as <code>@proxy/...</code>, an alias defined in <code>Code/frontend/vite.config.js</code>) is plain JS source living <em>inside the frontend's own build</em> — <code>backendMissionClient.js</code>, <code>MavlinkStreamParser.js</code>, etc. It is not a server, has no port, and forwards nothing over the network itself; it's just where the "call the backend and decode what comes back" code lives, so the rest of the frontend doesn't import raw <code>fetch</code>/<code>WebSocket</code> calls directly. <strong>There is nothing to start for it</strong> — it runs as part of the Vite dev server / production bundle.</p>
</div>

<div class="section">
  <h2>Mode 2 (separate, optional, mutually exclusive): frontend ⇄ gateway ⇄ real hardware</h2>
  <p>Only active when <code>VITE_TELEMETRY_ENGINE</code> is <strong>not</strong> <code>backend</code> in <code>Code/frontend/.env.local</code> (see <code>how_to_run.md</code> §9). In this mode the kinematik backend above isn't involved in flight telemetry at all — real MAVLink bytes flow instead.</p>
  <div class="flow-row">
    <div class="box dim">
      <div class="box-title">Frontend</div>
      <div class="box-port">:5173</div>
      <div class="box-desc">Same UI, different telemetry hook (<code>useTelemetrySocket.js</code> instead of <code>useBackendTelemetryEngine.js</code>).</div>
    </div>
    <div class="arrow">⇄<div class="arrow-label">WebSocket</div></div>
    <div class="box dim">
      <div class="box-title">Gateway</div>
      <div class="box-port">:8765 (WS + HTTP <code>/health</code>)</div>
      <div class="box-desc"><code>Code/gateway</code>. A byte-level MAVLink relay — never parses payloads, just fans frames in/out. <code>hub.py</code>/<code>registry.py</code>/<code>vehicle.py</code>.</div>
    </div>
    <div class="arrow">⇄<div class="arrow-label">serial / TCP / UDP<br>(<code>GATEWAY_VEHICLES</code>)</div></div>
    <div class="box dim">
      <div class="box-title">Real vehicle / SITL / fake_vehicle.py</div>
      <div class="box-port">e.g. UDP :14550</div>
      <div class="box-desc">Actual hardware, a SITL instance, or <code>Code/gateway/fake_vehicle.py</code> for testing the gateway without hardware.</div>
    </div>
  </div>
  <p class="note">Config: <code>Code/gateway/.env</code> (<code>GATEWAY_WS_PORT</code>, <code>GATEWAY_VEHICLES</code>). Full protocol detail: <code>Code/gateway/README.md</code>.</p>
</div>

<div class="section">
  <h2>Ports at a glance</h2>
  <table class="dt">
    <thead><tr><th>Process</th><th>Port</th><th>Protocol</th><th>Always running?</th></tr></thead>
    <tbody>
      <tr><td>Frontend (Vite)</td><td>5173</td><td>HTTP</td><td>Yes, for any UI use</td></tr>
      <tr><td>Backend (kinematik)</td><td>8000</td><td>HTTP + WebSocket</td><td>Yes, for Mode 1 (this dashboard's mode)</td></tr>
      <tr><td>Gateway</td><td>8765</td><td>WebSocket + HTTP <code>/health</code></td><td>No — Mode 2 only, started manually (<code>dev.ps1 -Gateway</code>)</td></tr>
      <tr><td>Fake vehicle</td><td>14550</td><td>UDP (MAVLink v2)</td><td>No — Mode 2 testing only, pairs with the gateway</td></tr>
    </tbody>
  </table>
</div>

<div class="section">
  <h2>A mission dispatch, step by step (Mode 1 — what this dashboard actually watches)</h2>
  <ol class="steps">
    <li>Operator selects aircraft on the map and issues a command (e.g. "Go to Point") — frontend's <code>dispatchToBackend()</code> (<code>useBackendTelemetryEngine.js</code>) builds a mission payload.</li>
    <li>Frontend <code>POST /plan</code> (via <code>@proxy/backendAdapter/backendMissionClient.js</code>, a direct <code>fetch</code> — no intermediary) → backend assigns a <code>mission_id</code>, records the raw request (<code>state.mission_requests</code>, visible on this dashboard's mission list and the Send-Test-Mission panel), and starts planning in the background (<code>mission_tasks.py#plan_mission_task</code>).</li>
    <li>Backend plans the route (A*/energy-aware pathing, avoiding restricted zones), builds a <code>SwarmEngine</code>, and moves the mission to <code>READY</code> (or <code>FAILED</code>/<code>REJECTED</code> — see this page's status badges).</li>
    <li>Frontend polls <code>GET /plan/status/{mission_id}</code> until <code>READY</code>, then opens <code>ws://127.0.0.1:8000/ws/telemetry/{mission_id}</code>.</li>
    <li>Backend's per-mission physics loop runs at 50Hz (<code>physics.py</code>), encoding MAVLink-style frames every tick (<code>mavlink_codec.py#encode_swarm_mavlink_batch</code>) and pushing them down the WebSocket.</li>
    <li>Frontend's <code>MavlinkStreamParser.js</code> (<code>@proxy/backendAdapter</code>) decodes each batch back into per-aircraft telemetry rows, which <code>useBackendTelemetryEngine.js</code> merges into the live aircraft list the map renders.</li>
    <li>On mission end (RTB complete, cancelled, or the WS closes), the backend's orphan-cleanup (<code>simulation.py#cleanup_orphaned_missions</code>) reclaims the <code>SwarmEngine</code> once no client is attached (<code>state.mission_ws_clients</code> reaches 0) — this is exactly the mechanism the earlier OOM fix (zombie-mission leak) depends on.</li>
  </ol>
  <p class="note">Every step above is independently inspectable on this dashboard: raw request → mission card / <a href="/debug/missions" class="nav-link" style="padding:0;border:none;">mission list</a>; planning result → mission detail page's raw JSON + map; live WS frames → mission detail page's Packet Inspector; physics tick → mission detail page's Physics table; derived risk/alarms → mission detail page's Alarms &amp; Derived Metrics.</p>
</div>

<script>
async function pingLocal(url, elId) {
  const el = document.getElementById(elId);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (res.ok) { el.textContent = "reachable"; el.className = "status-pill status-up"; }
    else { el.textContent = `HTTP ${res.status}`; el.className = "status-pill status-down"; }
  } catch (e) {
    el.textContent = "unreachable"; el.className = "status-pill status-down";
  }
}
pingLocal("/health", "status-backend");
pingLocal("http://127.0.0.1:8765/health", "status-gateway");

// Copy-to-clipboard: text travels through a data-copy="..." attribute (see
// escapeHtmlAttr) rather than a closure, since this HTML is built as plain
// strings and the buttons themselves are inserted via innerHTML.
async function copyToClipboard(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch (e2) { /* ignore */ }
    document.body.removeChild(ta);
  }
  if (btn) {
    const prev = btn.textContent;
    btn.classList.add("copied"); btn.textContent = "✓ Copied";
    setTimeout(() => { btn.classList.remove("copied"); btn.textContent = prev; }, 1200);
  }
}
function escapeHtmlAttr(text) {
  return String(text).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function copyBtnHtml(text, label, extraClass) {
  return `<button type="button" class="copy-btn ${extraClass || ""}" data-copy="${escapeHtmlAttr(text)}" onclick="event.stopPropagation();copyToClipboard(this.dataset.copy,this)" title="Copy to clipboard">📋 ${label}</button>`;
}

function pct(n, d) { return d > 0 ? `${Math.round((n / d) * 100)}%` : "n/a"; }
function fmtBytes(n) {
  if (n == null) return "n/a";
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
function statBox(label, value, cls) {
  return `<div class="stat-box"><div class="stat-label">${label}</div><div class="stat-value ${cls || ""}">${value}</div></div>`;
}

async function loadHealthDetail() {
  let health;
  try {
    health = await (await fetch("/health", { signal: AbortSignal.timeout(3000) })).json();
  } catch (e) {
    document.getElementById("health-stats").innerHTML = `<span class="note warn">/health unreachable — is the backend running?</span>`;
    return;
  }
  document.getElementById("health-copy").innerHTML = copyBtnHtml(JSON.stringify(health, null, 2), "Copy /health JSON");
  const rc = health.route_core || {};
  const cache = rc.cache;
  const boxes = [
    statBox("Backend status", health.status === "ok" ? "ok" : health.status, health.status === "ok" ? "ok" : "bad"),
    statBox("Active missions", health.active_missions ?? "n/a"),
    statBox("Route packets buffered", health.route_packets ?? "n/a"),
    statBox("DEM directory", rc.dem_dir_exists ? "found" : "missing", rc.dem_dir_exists ? "ok" : "bad"),
    statBox("Tile store", rc.store_exists ? "found" : "missing", rc.store_exists ? "ok" : "bad"),
  ];
  if (cache) {
    const tb = cache.tile_blob_cache, gc = cache.assembled_graph_cache;
    boxes.push(
      statBox("Tile-blob cache hit rate", pct(tb.hits_total, tb.hits_total + tb.misses_total),
        tb.hits_total + tb.misses_total === 0 ? "" : (tb.hits_total >= tb.misses_total ? "ok" : "warn")),
      statBox("Tile-blob cache size", `${fmtBytes(tb.cached_bytes)} / ${fmtBytes(tb.budget_bytes)}`),
      statBox("Tile-blob evictions", tb.evictions_total),
      statBox("Assembled-graph cache hit rate", pct(gc.hits_total, gc.hits_total + gc.misses_total),
        gc.hits_total + gc.misses_total === 0 ? "" : (gc.hits_total >= gc.misses_total ? "ok" : "warn")),
      statBox("Assembled-graph cache size", `${fmtBytes(gc.cached_bytes)} / ${fmtBytes(gc.budget_bytes)}`),
      statBox("Assembled-graph evictions", gc.evictions_total),
    );
  } else {
    boxes.push(statBox("Route cache", "no snapshot yet — no mission has completed in this backend process, or the active profile uses the ResidentTileProvider mmap path (no LRU cache to report)", "warn"));
  }
  document.getElementById("health-stats").innerHTML = boxes.join("");
  document.getElementById("health-updated").textContent = `Last updated ${new Date().toLocaleTimeString()} — refreshes every 5s.`;
}
loadHealthDetail();
setInterval(loadHealthDetail, 5000);
</script>
</body></html>"""
