# kinematik/debug_dashboard.py
# /debug/missions'ın döndürdüğü gömülü HTML/JS paneli — main.py'nin
# eskiden içinde barındırdığı 220 satırlık string literal, saf mantık
# içermediği için buraya taşındı. routes.py bunu olduğu gibi döndürür.

DEBUG_DASHBOARD_HTML = """<!doctype html>
<html lang="tr"><head><meta charset="utf-8">
<title>Mission Paket İzleyici</title>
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
</style></head>
<body>
<h1>/plan paket izleyici — frontend'den gelen ham istekler (en yeni üstte, otomatik yenilenir)</h1>
<div class="pv">
  <h2>Paket İzleyici — WS ile gönderilen ham MAVLink alanları ve işlenmiş wire row</h2>
  <div class="pv-controls">
    <select id="pv-mission"><option value="">Mission seç…</option></select>
    <button id="pv-load">Yükle</button>
    <button id="pv-prev" disabled>&larr; Geri</button>
    <span class="pv-counter" id="pv-counter">—</span>
    <button id="pv-next" disabled>İleri &rarr;</button>
  </div>
  <div id="pv-body"><div id="empty">Henüz paket yüklenmedi…</div></div>
</div>
<div id="list"><div id="empty">Henüz mission yok…</div></div>
<script>
function statusClass(s) {
  if (!s) return "st-other";
  if (s.startsWith("FAILED") || s.startsWith("REJECTED")) return "st-FAILED";
  if (s === "READY" || s === "ACCEPTED") return "st-READY";
  return "st-other";
}

// Basit ekvidistant (enlem/boylam düz) projeksiyon — gerçek bir harita altlığı
// YOK (bu araç tamamen offline/bağımlılıksız), sadece göreli geometriyi
// (başlangıç/hedef/yasak bölge/hata noktaları) doğru ORANLARLA göstermek için
// yeterli — küçük alanlarda (birkaç km) bozulma ihmal edilebilir.
function renderMapSVG(m) {
  const pts = []; // {lat, lon, kind, label}
  if (m.start) pts.push({ lat: m.start.lat, lon: m.start.lon, kind: "start", label: "Başlangıç" });
  if (m.goal) pts.push({ lat: m.goal.lat, lon: m.goal.lon, kind: "goal", label: "Hedef" });
  (m.waypoints || []).forEach((wp, i) => pts.push({ lat: wp.lat, lon: wp.lon, kind: "wp", label: `Ara nokta ${i + 1}` }));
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
  const cosLat = Math.cos((latMin + latMax) / 2 * Math.PI / 180); // boylam sıkışmasını kabaca telafi eder
  const lonSpan = (lonMax - lonMin + 2 * padLon) * cosLat || 1;
  const latSpan = (latMax - latMin + 2 * padLat) || 1;
  const scale = Math.min(W / lonSpan, H / latSpan);
  const ox = (W - lonSpan * scale) / 2, oy = (H - latSpan * scale) / 2;
  const px = lon => ox + ((lon - (lonMin - padLon)) * cosLat) * scale;
  const py = lat => H - (oy + (lat - (latMin - padLat)) * scale); // lat yukarı = ekranda yukarı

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
      <span><i class="dot" style="background:#4ade80"></i>Başlangıç</span>
      <span><i class="dot" style="background:#f87171"></i>Hedef</span>
      ${zoneRings.length ? '<span><i class="dot" style="background:#ff3b55"></i>Yasak bölge</span>' : ""}
      ${failSegments.length ? '<span><i class="dot" style="background:#f59e0b"></i>Hata noktası (tırmanma/çarpışma)</span>' : ""}
    </div>
  </div>`;
}

function formatBytes(n) {
  if (n == null) return null;
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(2)} KB`;
}

// --- Paket İzleyici: seçilen mission'ın WS ile GERÇEKTEN gönderilen son N
// paketini (ham İHA alanları + işlenmiş wire row) Prev/Next ile adım adım
// gezmek için. /debug/missions/{mission_id}/packets'ten çeker, mevcut
// refresh() döngüsüne dokunmaz (bağımsız, kendi state'i var).
let pvPackets = [];
let pvIndex = 0;

function pvRenderCurrent() {
  const body = document.getElementById("pv-body");
  const counter = document.getElementById("pv-counter");
  const prevBtn = document.getElementById("pv-prev");
  const nextBtn = document.getElementById("pv-next");
  if (!pvPackets.length) {
    body.innerHTML = '<div id="empty">Bu mission için henüz yakalanmış paket yok…</div>';
    counter.textContent = "—";
    prevBtn.disabled = true; nextBtn.disabled = true;
    return;
  }
  prevBtn.disabled = pvIndex <= 0;
  nextBtn.disabled = pvIndex >= pvPackets.length - 1;
  const pkt = pvPackets[pvIndex];
  const t = new Date(pkt.t * 1000).toLocaleTimeString("tr-TR", { hour12: false });
  const sizeLabel = formatBytes(pkt.bytes);
  counter.textContent = `Paket ${pvIndex + 1} / ${pvPackets.length} — ${t}${sizeLabel ? " · " + sizeLabel : ""}`;
  body.innerHTML = pkt.aircraft.map(ac => `
    <div class="pv-ac">
      <div class="pv-ac-title">İHA #${ac.aircraftId}</div>
      <div class="pv-cols">
        <div>
          <h3>Ham MAVLink alanları</h3>
          <pre>${JSON.stringify(ac.raw, null, 2)}</pre>
        </div>
        <div>
          <h3>Wire row (işlenmiş)</h3>
          <pre>${JSON.stringify(ac.wireRow, null, 2)}</pre>
        </div>
      </div>
      <div class="pv-ac-bytes">Bu uçağın 3 frame'i (GLOBAL_POSITION_INT+SYS_STATUS+BATTERY_STATUS): ${ac.bytes == null ? "—" : formatBytes(ac.bytes) + ` (${ac.bytes} bayt)`}</div>
    </div>`).join("");
}

async function pvLoad() {
  const missionId = document.getElementById("pv-mission").value;
  if (!missionId) return;
  const res = await fetch(`/debug/missions/${missionId}/packets`);
  const data = await res.json();
  pvPackets = data.packets || [];
  pvIndex = pvPackets.length ? pvPackets.length - 1 : 0; // en yeni paketten başla
  pvRenderCurrent();
}

document.getElementById("pv-load").addEventListener("click", pvLoad);
document.getElementById("pv-prev").addEventListener("click", () => { if (pvIndex > 0) { pvIndex--; pvRenderCurrent(); } });
document.getElementById("pv-next").addEventListener("click", () => { if (pvIndex < pvPackets.length - 1) { pvIndex++; pvRenderCurrent(); } });

function pvSyncMissionOptions(missions) {
  const sel = document.getElementById("pv-mission");
  const current = sel.value;
  const ids = missions.map(m => m.mission_id);
  sel.innerHTML = '<option value="">Mission seç…</option>' + ids.map(id => `<option value="${id}">${id}</option>`).join("");
  if (ids.includes(current)) sel.value = current;
}

async function refresh() {
  const res = await fetch("/debug/missions/data");
  const data = await res.json();
  pvSyncMissionOptions(data.missions);
  const list = document.getElementById("list");
  if (!data.missions.length) { list.innerHTML = '<div id="empty">Henüz mission yok…</div>'; return; }
  const openIds = new Set([...list.querySelectorAll("details[open]")].map(d => d.dataset.id));
  list.innerHTML = data.missions.map(m => {
    const t = new Date(m.received_at * 1000).toLocaleTimeString("tr-TR", { hour12: false });
    const openAttr = openIds.has(m.mission_id) ? "open" : "";
    const reqSize = formatBytes(m.request_bytes);
    const routeSize = formatBytes(m.route_packet_bytes);
    // "yolu kaç saniyede bulup gönderdi" — POST /plan alınma anıyla mission'ın
    // READY/FAILED'e ulaştığı an arasındaki fark (bkz. routes.py#api_debug_missions_data).
    // Mission hâlâ planlanıyorsa (henüz terminal duruma ulaşmadıysa) "…" gösterilir.
    const durationLabel = m.planning_duration_seconds == null
      ? (m.status === "ACCEPTED" || m.status === "BUILDING_ENVIRONMENT" || m.status === "PLANNING_GLOBAL_PATH" ? "planlanıyor…" : null)
      : `${m.planning_duration_seconds.toFixed(2)}s`;
    return `<details class="mission" data-id="${m.mission_id}" ${openAttr}>
      <summary>
        <span class="id">${m.mission_id}</span>
        <span class="status ${statusClass(m.status)}">${m.status}</span>
        <span class="meta">${t} · N=${m.N} · ${m.formation} · wp=${m.waypoints.length}${m.restricted_areas ? " · yasak bölge=" + m.restricted_areas.length : ""}${m.orbit_center ? " · ÇEMBER r=" + m.orbit_radius_m + "m" : ""} · istek=${reqSize}${routeSize ? " · rota paketi=" + routeSize : ""}${durationLabel ? " · planlama süresi=" + durationLabel : ""}</span>
      </summary>
      ${renderMapSVG(m)}
      <pre>${JSON.stringify(m, null, 2).replace(/</g, "&lt;")}</pre>
    </details>`;
  }).join("");
}
refresh();
setInterval(refresh, 1500);
</script>
</body></html>"""
