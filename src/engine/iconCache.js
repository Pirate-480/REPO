// engine/iconCache.js
// Cesium billboard görselleri — durum başına (idle/selected/rtb/alarm) TEK
// canvas üretilir ve Billboard.setImage(key, canvas) ile sabit bir string
// anahtar altında kayıtlı tutulur. Heading artık ayrı ikon değil, billboard'un
// kendi `rotation` özelliğiyle (ucuz, GPU tarafında) uygulanır — 288'lik
// heading-bucket önbelleği (eski Leaflet divIcon yaklaşımı) burada gereksiz.

const ICON_SIZE = 34;
const CENTER = ICON_SIZE / 2;

// "idle" beyaz tabanla çizilir — AircraftLayer bunu billboard.color ile sürü
// rengine boyar (çarpımsal tint). Gri bir tabanı tonlamak donuk/kirli bir
// sonuç verirdi; beyaz taban tint'i temiz/doygun tutar.
const STATE_COLORS = {
  idle:     { fill: "#ffffff", ring: "rgba(255,255,255,0.35)", dashed: false, ringWidth: 1 },
  selected: { fill: "#00c2ff", ring: "rgba(0,194,255,0.55)",   dashed: false, ringWidth: 1.8 },
  rtb:      { fill: "#f5a623", ring: "rgba(245,166,35,0.45)",  dashed: true,  ringWidth: 1.8 },
};

function drawAircraftIcon(ctx, color) {
  ctx.globalAlpha = 0.95;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(17, 3); ctx.lineTo(22, 27); ctx.lineTo(17, 22); ctx.lineTo(12, 27);
  ctx.closePath(); ctx.fill();

  ctx.globalAlpha = 0.65;
  ctx.beginPath();
  ctx.moveTo(17, 14); ctx.lineTo(30, 22); ctx.lineTo(17, 19); ctx.lineTo(4, 22);
  ctx.closePath(); ctx.fill();

  ctx.globalAlpha = 0.5;
  ctx.beginPath();
  ctx.moveTo(17, 21); ctx.lineTo(21, 29); ctx.lineTo(17, 27); ctx.lineTo(13, 29);
  ctx.closePath(); ctx.fill();
  ctx.globalAlpha = 1;
}

function buildAircraftCanvas(stateKey) {
  const { fill, ring, dashed, ringWidth } = STATE_COLORS[stateKey];
  const canvas = document.createElement("canvas");
  canvas.width = ICON_SIZE; canvas.height = ICON_SIZE;
  const ctx = canvas.getContext("2d");

  // Heading 0 (kuzey/yukarı) referans yönünde çizilir — dönüş billboard.rotation'a bırakılır.
  drawAircraftIcon(ctx, fill);

  ctx.beginPath();
  ctx.arc(CENTER, CENTER, 9.5, 0, Math.PI * 2);
  ctx.strokeStyle = ring;
  ctx.lineWidth = ringWidth;
  ctx.setLineDash(dashed ? [4, 3] : []);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  ctx.arc(CENTER, CENTER, 2.8, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.globalAlpha = 0.9;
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
export const AIRCRAFT_ICON_ANCHOR = { x: CENTER, y: CENTER };

let targetIconCanvas = null;
export function getTargetIconCanvas() {
  if (targetIconCanvas) return targetIconCanvas;
  const size = 32;
  const c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext("2d");

  ctx.strokeStyle = "#f5a623";
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = 1.2;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.arc(c, c, 12, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.globalAlpha = 0.9;
  ctx.fillStyle = "#f5a623";
  ctx.beginPath();
  ctx.arc(c, c, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.6;
  ctx.lineWidth = 1.2;
  const seg = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
  seg(16, 2, 16, 10); seg(16, 22, 16, 30); seg(2, 16, 10, 16); seg(22, 16, 30, 16);
  ctx.globalAlpha = 1;

  targetIconCanvas = canvas;
  return canvas;
}

export const TARGET_ICON_ANCHOR = { x: 16, y: 16 };
