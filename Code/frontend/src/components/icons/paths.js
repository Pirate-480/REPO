// components/icons/paths.js
// Tactical HUD ikon seti — tasarım sistemindeki (Design/design-system.html)
// stroke-tabanlı, currentColor'a bağlı çizgi-ikon dilini takip eder. Her giriş
// birincil (araç çubuğu/eylem butonu) emoji glyph'lerin yerini alan basit
// geometrik primitiflerden oluşur — Icon.jsx bunları jenerik olarak render eder.
// Kapsam KASITLI olarak sınırlı: gezinme okları (◀▶▾▸) ve cümle içi "→"
// ayraçları burada YOK — bunlar birer "araç ikonu" değil, tipografik kontrol.
// ZoneDetailsPanel'in bölge ikon paleti (ZONE_ICONS) ARTIK burada — daha
// önce platform emoji'siydi (docs/IMPLEMENTATION_PROGRESS_AUDIT.md #29'un
// işaretlediği tutarsızlık: harita içeriği veri seçimi olsa da, aynı
// "tactical HUD" çizgi-ikon dilini takip etmesi gerekiyordu).
export const ICON_PATHS = {
  // ── Ana araç rayı ──
  select: { filled: true, shapes: [
    { t: "path", d: "M5 3 L5 19.4 L9.2 15.6 L12 21 L14.7 19.6 L11.9 14.2 L18 14 Z" },
  ]},
  ruler: { shapes: [
    { t: "rect", x: 2, y: 9, width: 20, height: 6, rx: 1 },
    { t: "line", x1: 6, y1: 9, x2: 6, y2: 12 },
    { t: "line", x1: 10, y1: 9, x2: 10, y2: 13 },
    { t: "line", x1: 14, y1: 9, x2: 14, y2: 12 },
    { t: "line", x1: 18, y1: 9, x2: 18, y2: 13 },
  ]},
  target: { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 9 },
    { t: "circle", cx: 12, cy: 12, r: 5 },
    { t: "circle", cx: 12, cy: 12, r: 1.4, fill: true },
  ]},
  draw: { filled: true, shapes: [
    { t: "path", d: "M4 20 L4 16.2 L15.8 4.4 L19.6 8.2 L7.8 20 Z" },
    { t: "line", x1: 13.4, y1: 6.8, x2: 17.2, y2: 10.6, fill: false },
  ]},
  expand: { shapes: [
    { t: "polyline", points: "9,4 4,4 4,9" },
    { t: "polyline", points: "15,4 20,4 20,9" },
    { t: "polyline", points: "4,15 4,20 9,20" },
    { t: "polyline", points: "20,15 20,20 15,20" },
  ]},
  more: { filled: true, shapes: [
    { t: "circle", cx: 5, cy: 12, r: 1.8 },
    { t: "circle", cx: 12, cy: 12, r: 1.8 },
    { t: "circle", cx: 19, cy: 12, r: 1.8 },
  ]},
  list: { shapes: [
    { t: "line", x1: 9, y1: 6, x2: 21, y2: 6 },
    { t: "line", x1: 9, y1: 12, x2: 21, y2: 12 },
    { t: "line", x1: 9, y1: 18, x2: 21, y2: 18 },
    { t: "circle", cx: 4, cy: 6, r: 1.3, fill: true },
    { t: "circle", cx: 4, cy: 12, r: 1.3, fill: true },
    { t: "circle", cx: 4, cy: 18, r: 1.3, fill: true },
  ]},
  layers: { shapes: [
    { t: "path", d: "M12 3.5 L21 8.2 L12 12.8 L3 8.2 Z" },
    { t: "path", d: "M5.5 11.1 L12 14.5 L18.5 11.1" },
    { t: "path", d: "M5.5 14.8 L12 18.2 L18.5 14.8" },
  ]},
  settings: { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 3 },
    { t: "path", d: "M12 3.5 L13.4 3.5 L14 6 L16.3 7 L18.5 5.6 L19.9 7 L18.5 9.2 L19.5 11.5 L22 12 L22 13.4 L19.5 14 L18.5 16.3 L19.9 18.5 L18.5 19.9 L16.3 18.5 L14 19.5 L13.4 22 L12 22 L11.5 19.5 L9.2 18.5 L7 19.9 L5.6 18.5 L7 16.3 L6 14 L3.5 13.4 L3.5 12 L6 11.5 L7 9.2 L5.6 7 L7 5.6 L9.2 7 L11.5 6 Z", fill: false },
  ]},
  pin: { filled: true, shapes: [
    { t: "path", d: "M13 3 L18.5 8.5 L15.8 11.2 L16.6 14 L14 14.8 L12 21 L10.4 14.8 L7.2 15.4 L8.6 12 L6 9.4 Z" },
  ]},
  "pin-off": { shapes: [
    { t: "path", d: "M13 3 L18.5 8.5 L15.8 11.2 L16.6 14 L14 14.8 L12 21 L10.4 14.8 L7.2 15.4 L8.6 12 L6 9.4 Z" },
  ]},
  move: { shapes: [
    { t: "polyline", points: "12,3 9,6.5 15,6.5" },
    { t: "polyline", points: "12,21 9,17.5 15,17.5" },
    { t: "polyline", points: "3,12 6.5,9 6.5,15" },
    { t: "polyline", points: "21,12 17.5,9 17.5,15" },
    { t: "line", x1: 12, y1: 4.5, x2: 12, y2: 19.5 },
    { t: "line", x1: 4.5, y1: 12, x2: 19.5, y2: 12 },
  ]},
  route: { shapes: [
    { t: "polyline", points: "3,19 9,9 15,15 21,5" },
    { t: "circle", cx: 3, cy: 19, r: 1.5, fill: true },
    { t: "circle", cx: 9, cy: 9, r: 1.5, fill: true },
    { t: "circle", cx: 15, cy: 15, r: 1.5, fill: true },
    { t: "circle", cx: 21, cy: 5, r: 1.5, fill: true },
  ]},
  expander: { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 9 },
    { t: "line", x1: 12, y1: 12, x2: 12, y2: 7 },
    { t: "line", x1: 12, y1: 12, x2: 15.2, y2: 13.6 },
  ]},
  orbit: { shapes: [
    { t: "ellipse", cx: 12, cy: 12, rx: 9, ry: 5.5 },
    { t: "circle", cx: 19.5, cy: 9.2, r: 1.6, fill: true },
    { t: "circle", cx: 12, cy: 12, r: 1.4 },
  ]},
  play: { filled: true, shapes: [
    { t:"path", d:"M8 5l11 7-11 7z" },
  ]},
  pause: { filled: true, shapes: [
    { t:"rect", x:7, y:5, width:3, height:14, rx:1 },
    { t:"rect", x:14, y:5, width:3, height:14, rx:1 },
  ]},

  // ── Cetvel alt-modları ──
  "measure-linear": { shapes: [
    { t: "line", x1: 4, y1: 18, x2: 20, y2: 6 },
    { t: "circle", cx: 4, cy: 18, r: 1.6, fill: true },
    { t: "circle", cx: 20, cy: 6, r: 1.6, fill: true },
  ]},
  "measure-area": { shapes: [
    { t: "path", d: "M4 8 L14 4 L20 10 L17 19 L6 18 Z" },
  ]},
  "measure-circle": { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 8 },
    { t: "line", x1: 12, y1: 12, x2: 18, y2: 12 },
  ]},

  // ── Çiz alt-modları / şekil seçici (orta-tık alan tanımlama) ──
  "rect-shape": { shapes: [
    { t: "rect", x: 4, y: 6, width: 16, height: 12, rx: 1 },
  ]},
  "circle-shape": { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 9 },
  ]},
  "poly-shape": { shapes: [
    { t: "path", d: "M12 3 L21 9.2 L17.8 20 L6.2 20 L3 9.2 Z" },
  ]},

  // ── Sol panel ikincil satır ──
  checkall: { shapes: [
    { t: "rect", x: 4, y: 4, width: 16, height: 16, rx: 2 },
    { t: "polyline", points: "7.5,12 10.3,15 17,8" },
  ]},
  warning: { shapes: [
    { t: "path", d: "M12 3.2 L21.2 19.5 L2.8 19.5 Z" },
    { t: "line", x1: 12, y1: 9.2, x2: 12, y2: 13.6 },
    { t: "circle", cx: 12, cy: 16.4, r: 0.9, fill: true },
  ]},
  "battery-low": { shapes: [
    { t: "rect", x: 3, y: 8, width: 16, height: 8, rx: 1.5 },
    { t: "rect", x: 19.5, y: 10.4, width: 1.8, height: 3.2, fill: true },
    { t: "rect", x: 5, y: 10, width: 3, height: 4, fill: true },
  ]},
  save: { shapes: [
    { t: "rect", x: 4, y: 4, width: 16, height: 16, rx: 1.2 },
    { t: "rect", x: 8, y: 4, width: 6, height: 5 },
    { t: "rect", x: 7, y: 13.5, width: 10, height: 5.5 },
  ]},
  load: { shapes: [
    { t: "path", d: "M3 7.5 L9 7.5 L11 9.5 L21 9.5 L21 18 L3 18 Z" },
  ]},
  hash: { shapes: [
    { t: "line", x1: 9, y1: 4, x2: 7, y2: 20 },
    { t: "line", x1: 15.5, y1: 4, x2: 13.5, y2: 20 },
    { t: "line", x1: 4, y1: 9.3, x2: 20, y2: 9.3 },
    { t: "line", x1: 3.3, y1: 15, x2: 19.3, y2: 15 },
  ]},
  chart: { shapes: [
    { t: "rect", x: 5, y: 12, width: 3, height: 8, fill: true },
    { t: "rect", x: 10.5, y: 7, width: 3, height: 13, fill: true },
    { t: "rect", x: 16, y: 3, width: 3, height: 17, fill: true },
  ]},
  blackbox: { shapes: [
    { t: "rect", x: 4, y: 7, width: 16, height: 12, rx: 1 },
    { t: "circle", cx: 12, cy: 5.4, r: 1.4 },
    { t: "line", x1: 4, y1: 12, x2: 20, y2: 12 },
  ]},

  // ── Orta çift-tık menüsü ──
  "pin-goto": { filled: true, shapes: [
    { t: "path", d: "M12 2 L19.4 21 L12 16.8 L4.6 21 Z" },
  ]},
  "marker-pin": { shapes: [
    { t: "path", d: "M12 21 C12 21 5.2 13.6 5.2 9 A6.8 6.8 0 0 1 18.8 9 C18.8 13.6 12 21 12 21 Z" },
    { t: "circle", cx: 12, cy: 9, r: 2.1 },
  ]},

  // ── Komut çubuğu / sürü eylemleri ──
  plus: { shapes: [
    { t: "line", x1: 12, y1: 5, x2: 12, y2: 19 },
    { t: "line", x1: 5, y1: 12, x2: 19, y2: 12 },
  ]},
  "chevron-up": { shapes: [
    { t: "polyline", points: "6.6,15 12,9.6 17.4,15" },
  ]},
  "chevron-down": { shapes: [
    { t: "polyline", points: "6.6,9 12,14.4 17.4,9" },
  ]},
  "hexagon-outline": { shapes: [
    { t: "path", d: "M12 3 L20 7.5 L20 16.5 L12 21 L4 16.5 L4 7.5 Z" },
  ]},
  dive: { shapes: [
    { t: "line", x1: 12, y1: 4, x2: 12, y2: 15.5 },
    { t: "polyline", points: "6.6,11 12,16.4 17.4,11" },
  ]},
  rtb: { shapes: [
    { t: "path", d: "M4.5 11.5 A7.5 7.5 0 1 1 11.5 20" },
    { t: "polyline", points: "8.3,17 11.5,20 8.7,23" },
  ]},
  close: { shapes: [
    { t: "line", x1: 6, y1: 6, x2: 18, y2: 18 },
    { t: "line", x1: 18, y1: 6, x2: 6, y2: 18 },
  ]},
  trash: { shapes: [
    { t: "line", x1: 4, y1: 7, x2: 20, y2: 7 },
    { t: "line", x1: 9.5, y1: 3.3, x2: 14.5, y2: 3.3 },
    { t: "rect", x: 6, y: 7, width: 12, height: 13.5, rx: 1 },
    { t: "line", x1: 10, y1: 11, x2: 10, y2: 17 },
    { t: "line", x1: 14, y1: 11, x2: 14, y2: 17 },
  ]},
  camera: { shapes: [
    { t: "rect", x: 3, y: 7.5, width: 18, height: 12, rx: 2 },
    { t: "rect", x: 9, y: 4.2, width: 6, height: 3.3, rx: 1 },
    { t: "circle", cx: 12, cy: 13.5, r: 3.6 },
  ]},
  swap: { shapes: [
    { t: "line", x1: 4, y1: 8.2, x2: 16.5, y2: 8.2 },
    { t: "polyline", points: "13,5 16.5,8.2 13,11.4" },
    { t: "line", x1: 20, y1: 15.8, x2: 7.5, y2: 15.8 },
    { t: "polyline", points: "11,12.6 7.5,15.8 11,19" },
  ]},
  locate: { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 3 },
    { t: "line", x1: 12, y1: 2, x2: 12, y2: 6 },
    { t: "line", x1: 12, y1: 18, x2: 12, y2: 22 },
    { t: "line", x1: 2, y1: 12, x2: 6, y2: 12 },
    { t: "line", x1: 18, y1: 12, x2: 22, y2: 12 },
  ]},
  lock: { shapes: [
    { t: "rect", x: 5, y: 11, width: 14, height: 10, rx: 2 },
    { t: "path", d: "M8 11 V7 a4 4 0 0 1 8 0 V11", fill: false },
  ]},
  "lock-open": { shapes: [
    { t: "rect", x: 5, y: 11, width: 14, height: 10, rx: 2 },
    { t: "path", d: "M8 11 V7 a4 4 0 0 1 7.5 -2.5", fill: false },
  ]},
  check: { shapes: [
    { t: "polyline", points: "5,13 9.5,17.5 19,6" },
  ]},
  "plane-send": { shapes: [
    { t: "path", d: "M3 11.3 L21 3.2 L13 21 L10.8 13.2 Z" },
    { t: "line", x1: 10.8, y1: 13.2, x2: 21, y2: 3.2 },
  ]},
  reverse: { shapes: [
    { t: "line", x1: 8, y1: 4.5, x2: 8, y2: 19.5 },
    { t: "polyline", points: "4.8,7.6 8,4.5 11.2,7.6" },
    { t: "line", x1: 16, y1: 19.5, x2: 16, y2: 4.5 },
    { t: "polyline", points: "12.8,16.4 16,19.5 19.2,16.4" },
  ]},
  search: { shapes: [
    { t: "circle", cx: 10.5, cy: 10.5, r: 6.5 },
    { t: "line", x1: 15.3, y1: 15.3, x2: 21, y2: 21 },
  ]},
  globe: { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 9 },
    { t: "ellipse", cx: 12, cy: 12, rx: 4, ry: 9 },
    { t: "line", x1: 3, y1: 12, x2: 21, y2: 12 },
    { t: "path", d: "M4.5 7 L19.5 7", fill: false },
    { t: "path", d: "M4.5 17 L19.5 17", fill: false },
  ]},

  // ── Zone type palette (ZoneDetailsPanel's ZONE_ICONS) ──
  "zone-restricted": { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 9 },
    { t: "line", x1: 5.6, y1: 5.6, x2: 18.4, y2: 18.4 },
  ]},
  "zone-staging": { shapes: [
    { t: "line", x1: 12, y1: 3, x2: 12, y2: 15 },
    { t: "polyline", points: "8,11 12,15 16,11" },
    { t: "rect", x: 4, y: 17.5, width: 16, height: 2.5, rx: 1, fill: true },
  ]},
  // "caution" reuses the existing `warning` icon above (identical shape) —
  // no zone-caution duplicate needed.
  "zone-hard-stop": { shapes: [
    { t: "path", d: "M8 3 L16 3 L21 8 L21 16 L16 21 L8 21 L3 16 L3 8 Z" },
  ]},
  "zone-hazard": { shapes: [
    { t: "circle", cx: 12, cy: 12, r: 2.2, fill: true },
    { t: "circle", cx: 12, cy: 6, r: 3.2 },
    { t: "circle", cx: 6.8, cy: 15, r: 3.2 },
    { t: "circle", cx: 17.2, cy: 15, r: 3.2 },
  ]},
  "zone-maritime": { shapes: [
    { t: "path", d: "M3 9 C5 6 7 6 9 9 C11 12 13 12 15 9 C17 6 19 6 21 9", fill: false },
    { t: "path", d: "M3 16 C5 13 7 13 9 16 C11 19 13 19 15 16 C17 13 19 13 21 16", fill: false },
  ]},
  "zone-industrial": { shapes: [
    { t: "rect", x: 3, y: 11, width: 18, height: 10 },
    { t: "rect", x: 6, y: 4, width: 3, height: 8 },
    { t: "rect", x: 14, y: 7, width: 3, height: 5 },
  ]},
};
