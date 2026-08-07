// engine/iconCache.js
// Cesium billboard görselleri — durum başına (idle/selected/rtb/alarm) TEK
// canvas üretilir ve Billboard.setImage(key, canvas) ile sabit bir string
// anahtar altında kayıtlı tutulur. Heading artık ayrı ikon değil, billboard'un
// kendi `rotation` özelliğiyle (ucuz, GPU tarafında) uygulanır — 288'lik
// heading-bucket önbelleği (eski Leaflet divIcon yaklaşımı) burada gereksiz.

const ICON_SIZE = 34;
const AIRCRAFT_SUPERSAMPLE = 3;
const CENTER = ICON_SIZE / 2;

// The idle canvas stays white so AircraftLayer can apply the stable own-unit
// blue as a clean multiplicative tint. Selected and RTB states carry their
// own colors and focus rings.
const STATE_COLORS = {
  idle:     { fill: "#ffffff", ring: null, dashed: false, ringWidth: 0 },
  selected: { fill: "#ffd166", ring: "rgba(255,209,102,0.92)", dashed: true, ringWidth: 1.5 },
  rtb:      { fill: "#f5a623", ring: "rgba(245,166,35,0.88)", dashed: true, ringWidth: 1.5 },
};

// Narrow own-air track. It is nose-up at heading 0 and billboard.rotation
// applies the actual heading (see AircraftLayer.jsx).
function drawAircraftIcon(ctx, color) {
  const nose = [17, 4.5];
  const rightWing = [25.5, 27];
  const tail = [17, 22];
  const leftWing = [8.5, 27];

  // The dark keyline keeps the directional track readable over both bright
  // satellite imagery and dark basemaps without a decorative glow.
  ctx.beginPath();
  ctx.moveTo(...nose);
  ctx.lineTo(...rightWing);
  ctx.lineTo(...tail);
  ctx.lineTo(...leftWing);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.96;
  ctx.fill();
  ctx.strokeStyle = "rgba(2,7,11,0.96)";
  ctx.lineWidth = 1.8;
  ctx.stroke();

  ctx.globalAlpha = 0.78;
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = 0.75;
  ctx.beginPath();
  ctx.moveTo(...nose);
  ctx.lineTo(...tail);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function buildAircraftCanvas(stateKey) {
  const { fill, ring, dashed, ringWidth } = STATE_COLORS[stateKey];
  const canvas = document.createElement("canvas");
  canvas.width = ICON_SIZE * AIRCRAFT_SUPERSAMPLE;
  canvas.height = ICON_SIZE * AIRCRAFT_SUPERSAMPLE;
  const ctx = canvas.getContext("2d");
  ctx.scale(AIRCRAFT_SUPERSAMPLE, AIRCRAFT_SUPERSAMPLE);

  // Heading 0 (kuzey/yukarı) referans yönünde çizilir — dönüş billboard.rotation'a bırakılır.
  drawAircraftIcon(ctx, fill);

  if (ring) {
    ctx.beginPath();
    ctx.arc(CENTER, CENTER, 13, 0, Math.PI * 2);
    ctx.strokeStyle = ring;
    ctx.lineWidth = ringWidth;
    ctx.setLineDash(dashed ? [3, 2.5] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.beginPath();
  ctx.arc(CENTER, CENTER, 1.4, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(2,7,11,.95)";
  ctx.globalAlpha = 1;
  ctx.fill();
  ctx.globalAlpha = 1;

  return canvas;
}

// Modül yüklenirken bir kere üretilir — 4 canvas, 288 değil.
const AIRCRAFT_ICONS = {
  idle:     buildAircraftCanvas("idle"),
  selected: buildAircraftCanvas("selected"),
  rtb:      buildAircraftCanvas("rtb"),
};

// Not: alarm (geofence/çarpışma) durumu artık uçağın rengini/ikonunu
// KIRMIZIYA çevirmiyor — bu sinyal Alarm sekmesi/istatistik kartından takip
// edilir, harita üzerindeki uçak ikonu sadece seçim/RTB durumunu gösterir.
export function getAircraftStateKey(selected, rtb) {
  if (rtb) return "rtb";
  if (selected) return "selected";
  return "idle";
}

// AircraftLayer, her billboard için ilk kurulumda bu haritadan canvas'ı alıp
// billboard.setImage(key, canvas) çağırır — sonraki her güncelleme sadece
// string anahtarı değiştirir, atlas yeniden yüklenmez.
export const AIRCRAFT_ICON_CANVASES = AIRCRAFT_ICONS;

// ── Airport markers (AirportLayer.jsx) ──────────────────────────────────
// Classic aeronautical-chart blue, distinct from every tool/status color
// already in use (route/select cyan, zone/danger red, target gold, ruler
// amber) so airport reference data never reads as an active tool or alert.
// Selection reuses the same gold as aircraft/measurement selection states —
// one consistent "this is the thing I clicked" color across the whole app.
const AIRPORT_COLOR = "#5b9bd5";
const AIRPORT_SELECTED_RING = "#ffd700";
const airportIconCanvasCache = new Map();

// Each type gets a genuinely different SILHOUETTE, not just a resized copy of
// the same shape — the reference marker catalogue's own guiding rule ("every
// marker needs a different silhouette before it needs a different color").
// Large/medium airports: a compass/runway-cross badge (bigger = more
// prominent), matching conventional VFR sectional chart symbology. Small
// airports ("fields"): a plain minimal dot — deliberately the simplest mark,
// since a small unpaved strip doesn't warrant the same visual weight as a
// hub. Heliports: a ROUNDED SQUARE pad (not round), the one shape in this
// set that reads as "not a fixed-wing field" even with color stripped out.
//
// Drawn at 4x supersampling (logical size stays the same, e.g. 22px, but the
// canvas is rendered at 88x88 and scaled down) so edges stay crisp instead of
// visibly pixelated once Cesium scales the billboard up on close zoom — the
// same fixed-pixel-size-on-screen behavior as before (no scaleByDistance),
// just sourced from a higher-resolution texture.
const SUPERSAMPLE = 4;

function buildAirportCanvas(type, selected) {
  const size = 22;
  const c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = size * SUPERSAMPLE; canvas.height = size * SUPERSAMPLE;
  const ctx = canvas.getContext("2d");
  ctx.scale(SUPERSAMPLE, SUPERSAMPLE);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = AIRPORT_COLOR;
  ctx.fillStyle = AIRPORT_COLOR;

  const drawSelectionRing = (radius) => {
    if (!selected) return;
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = AIRPORT_SELECTED_RING;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([2.2, 2]);
    ctx.beginPath(); ctx.arc(c, c, radius + 3, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = AIRPORT_COLOR;
  };

  if (type === "heliport") {
    const half = 7.5, r = 2.5; // rounded-square pad, half-extent + corner radius
    ctx.globalAlpha = 0.16;
    ctx.beginPath();
    ctx.roundRect(c - half, c - half, half * 2, half * 2, r);
    ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(c - half, c - half, half * 2, half * 2, r);
    ctx.stroke();
    ctx.font = "700 10px sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("H", c, c + 0.5);
    ctx.globalAlpha = 1;
    drawSelectionRing(half);
    return canvas;
  }

  if (type === "small_airport") {
    ctx.globalAlpha = 0.95;
    ctx.beginPath(); ctx.arc(c, c, 2.4, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(c, c, 4.5, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1;
    drawSelectionRing(4.5);
    return canvas;
  }

  // large_airport / medium_airport — compass/runway-cross badge, bigger and
  // bolder for large fields so the hierarchy reads at a glance.
  const radius = type === "large_airport" ? 9 : 7;
  const lineW = type === "large_airport" ? 1.9 : 1.3;
  ctx.globalAlpha = 0.14;
  ctx.beginPath(); ctx.arc(c, c, radius, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 0.92;
  ctx.lineWidth = lineW;
  ctx.beginPath(); ctx.arc(c, c, radius, 0, Math.PI * 2); ctx.stroke();
  const arm = radius * 0.62;
  ctx.beginPath(); ctx.moveTo(c - arm, c); ctx.lineTo(c + arm, c); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(c, c - arm); ctx.lineTo(c, c + arm); ctx.stroke();
  ctx.globalAlpha = 1;
  drawSelectionRing(radius);
  return canvas;
}

export function getAirportIconCanvas(type, selected = false) {
  const key = `${type}:${selected ? "sel" : "idle"}`;
  let canvas = airportIconCanvasCache.get(key);
  if (!canvas) {
    canvas = buildAirportCanvas(type, selected);
    airportIconCanvasCache.set(key, canvas);
  }
  return canvas;
}

const targetIconCanvasCache = new Map();
export function getTargetIconCanvas(color = "#f5a623") {
  const key = String(color || "#f5a623").toLowerCase();
  if (targetIconCanvasCache.has(key)) return targetIconCanvasCache.get(key);
  const size = 32;
  const c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext("2d");

  ctx.strokeStyle = key;
  ctx.globalAlpha = 0.95;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(c, c, 8.5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 0.92;
  ctx.fillStyle = key;
  ctx.beginPath();
  ctx.arc(c, c, 2.4, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 1.4;
  const seg = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
  seg(16, 2.5, 16, 8); seg(16, 24, 16, 29.5); seg(2.5, 16, 8, 16); seg(24, 16, 29.5, 16);
  ctx.globalAlpha = 1;

  targetIconCanvasCache.set(key, canvas);
  return canvas;
}

// ── GCS (Ground Control Station) markers (GcsLayer.jsx) ─────────────────
// A distinct silhouette (station pad + antenna mast + signal arcs) so a GCS
// never reads as a target/airport/marker at a glance, independent of color.
// State is communicated by BOTH color and a shape/badge overlay (never color
// alone, per the "do not rely only on color" requirement): DISCONNECTED gets
// a diagonal no-link slash, WARNING/CRITICAL get a small "!" badge, and
// backup (vs. primary) GCS uses a hollow/outline body instead of filled.
const GCS_STATE_COLORS = {
  ACTIVE: "#4ADE80",
  INACTIVE: "#8B98A3",
  DISCONNECTED: "#FF3B30",
  WARNING: "#E8A830",
  CRITICAL: "#FF3B30",
};
const GCS_SELECTED_RING = "#ffd166";
const gcsIconCanvasCache = new Map();

function buildGcsCanvas(state, { selected = false, backup = false } = {}) {
  const size = 30;
  const c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = size * SUPERSAMPLE;
  canvas.height = size * SUPERSAMPLE;
  const ctx = canvas.getContext("2d");
  ctx.scale(SUPERSAMPLE, SUPERSAMPLE);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const color = GCS_STATE_COLORS[state] || GCS_STATE_COLORS.INACTIVE;
  const baseHalf = 6;
  const baseY = c + 8;

  if (backup) {
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.rect(c - baseHalf, baseY - baseHalf, baseHalf * 2, baseHalf * 2);
    ctx.stroke();
  } else {
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.rect(c - baseHalf, baseY - baseHalf, baseHalf * 2, baseHalf * 2);
    ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = "rgba(2,7,11,0.85)";
    ctx.stroke();
  }

  ctx.globalAlpha = 0.95;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(c, baseY - baseHalf);
  ctx.lineTo(c, 4);
  ctx.stroke();

  ctx.beginPath(); ctx.arc(c, 4, 4, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
  ctx.beginPath(); ctx.arc(c, 4, 7, Math.PI * 1.2, Math.PI * 1.8); ctx.stroke();

  if (state === "DISCONNECTED") {
    ctx.globalAlpha = 0.95;
    ctx.strokeStyle = "#FF3B30";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(c - 10, baseY + 8);
    ctx.lineTo(c + 10, 2);
    ctx.stroke();
  } else if (state === "WARNING" || state === "CRITICAL") {
    const bx = c + 8, by = 6;
    ctx.globalAlpha = 1;
    ctx.fillStyle = state === "CRITICAL" ? "#FF3B30" : "#E8A830";
    ctx.beginPath();
    ctx.moveTo(bx, by - 4);
    ctx.lineTo(bx + 4, by + 3);
    ctx.lineTo(bx - 4, by + 3);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#0b0f14";
    ctx.font = "700 6px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", bx, by + 1);
  }

  if (selected) {
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = GCS_SELECTED_RING;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([2.4, 2]);
    ctx.beginPath();
    ctx.arc(c, c + 2, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
  return canvas;
}

// state: "ACTIVE" | "INACTIVE" | "DISCONNECTED" | "WARNING" | "CRITICAL"
export function getGcsIconCanvas(state = "ACTIVE", options = {}) {
  const key = `${state}:${options.selected ? "sel" : "idle"}:${options.backup ? "bak" : "pri"}`;
  let canvas = gcsIconCanvasCache.get(key);
  if (!canvas) {
    canvas = buildGcsCanvas(state, options);
    gcsIconCanvasCache.set(key, canvas);
  }
  return canvas;
}

// ── Aircraft cluster icon (AircraftLayer.jsx) ───────────────────────────
// Same plane silhouette as a real aircraft (drawAircraftIcon) — NOT a
// circular/spherical shape (operator feedback: a ball icon read as an
// unfamiliar, out-of-place marker on a map otherwise full of plane
// silhouettes) — filled with a distinct cyan so it's never mistaken for a
// single idle aircraft (idle is white). The member COUNT is deliberately
// NOT baked into this canvas — a small number stroked onto a busy plane
// silhouette (mostly dark keyline, little fill area) proved illegible
// ("sayılar belli olmuyor"). AircraftLayer.jsx instead renders the count as
// a separate small round white bubble (getClusterCountBubbleCanvas below,
// NOT a rectangular Label background — "dıştaki beyazlık kare değil yuvarlak
// olsun") offset to the icon's corner — see its own CLUSTER_BADGE_OFFSET.
// Selected uses the SAME gold already used for every other "this is
// selected" state in this file (STATE_COLORS.selected/AIRPORT_SELECTED_RING/
// GCS_SELECTED_RING) — one consistent selection color across every marker
// type, not a new accent.
const CLUSTER_ICON_FILL = "#35d6e8";
const CLUSTER_ICON_SELECTED = "#ffd166";

function buildClusterIconCanvas(selected) {
  const canvas = document.createElement("canvas");
  canvas.width = ICON_SIZE * AIRCRAFT_SUPERSAMPLE;
  canvas.height = ICON_SIZE * AIRCRAFT_SUPERSAMPLE;
  const ctx = canvas.getContext("2d");
  ctx.scale(AIRCRAFT_SUPERSAMPLE, AIRCRAFT_SUPERSAMPLE);
  drawAircraftIcon(ctx, selected ? CLUSTER_ICON_SELECTED : CLUSTER_ICON_FILL);
  return canvas;
}

// Built once at module load — only 2 variants (idle/selected), same
// precedent as AIRCRAFT_ICON_CANVASES just above.
const CLUSTER_ICON_CANVASES = {
  idle: buildClusterIconCanvas(false),
  selected: buildClusterIconCanvas(true),
};

export function getClusterIconCanvas(selected = false) {
  return selected ? CLUSTER_ICON_CANVASES.selected : CLUSTER_ICON_CANVASES.idle;
}

// Small ROUND white bubble carrying the member count, rendered as its own
// billboard (not a Cesium Label — a Label's showBackground box is always a
// rectangle, never a circle) offset over the cluster icon's corner. Bold
// black text on white gives the maximum possible contrast, independent of
// whatever's under it on the map. Cached by count (small, bounded cardinality
// in practice) — same precedent as getAirportIconCanvas/getGcsIconCanvas.
const CLUSTER_COUNT_BUBBLE_SIZE = 20;
const clusterCountBubbleCanvasCache = new Map();

function buildClusterCountBubbleCanvas(count) {
  const size = CLUSTER_COUNT_BUBBLE_SIZE;
  const c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = size * SUPERSAMPLE;
  canvas.height = size * SUPERSAMPLE;
  const ctx = canvas.getContext("2d");
  ctx.scale(SUPERSAMPLE, SUPERSAMPLE);

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(c, c, c - 1.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = "rgba(2,7,11,0.65)";
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#0b0f14";
  ctx.font = "800 11px sans-serif";
  ctx.fillText(String(count), c, c + 0.5);

  return canvas;
}

export function getClusterCountBubbleCanvas(count) {
  let canvas = clusterCountBubbleCanvasCache.get(count);
  if (!canvas) {
    canvas = buildClusterCountBubbleCanvas(count);
    clusterCountBubbleCanvasCache.set(count, canvas);
  }
  return canvas;
}

let markerIconCanvas = null;
export function getMarkerIconCanvas() {
  if (markerIconCanvas) return markerIconCanvas;
  const size = 24;
  const canvas = document.createElement("canvas");
  canvas.width = size * SUPERSAMPLE;
  canvas.height = size * SUPERSAMPLE;
  const ctx = canvas.getContext("2d");
  ctx.scale(SUPERSAMPLE, SUPERSAMPLE);
  ctx.translate(size / 2, size / 2);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = "rgba(232,168,48,.16)";
  ctx.strokeStyle = "#e8a830";
  ctx.lineWidth = 1.4;
  ctx.fillRect(-5, -5, 10, 10);
  ctx.strokeRect(-5, -5, 10, 10);
  ctx.rotate(-Math.PI / 4);
  ctx.fillStyle = "#e8a830";
  ctx.beginPath();
  ctx.arc(0, 0, 1.5, 0, Math.PI * 2);
  ctx.fill();
  markerIconCanvas = canvas;
  return canvas;
}
