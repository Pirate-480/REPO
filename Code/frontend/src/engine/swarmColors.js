// engine/swarmColors.js
// Sürü rengi statik bir listeye değil, swarmId'den türeyen bir fonksiyona bağlı —
// kaç sürü olursa olsun (5 de olsa 50 de) çakışmayan, deterministik bir renk üretir.
// Altın açı (137.508°) ile HSL hue'yu dağıtmak, ardışık swarmId'lerin (1,2,3...)
// birbirine yakın/karışık tonlara düşmesini engeller.

const GOLDEN_ANGLE = 137.508;
const colorCache = new Map();
// Swarm identifiers may grow throughout an operational session. Rather than
// allowing the cache to grow without a bound during long sessions,
// kalıcı bellek sızıntısı), en eski girişi silen basit bir FIFO ile üst sınır
// konur. Map'in ekleme sırasını koruması (JS spec garantisi) sayesinde
// "en eski" == ilk anahtar.
const MAX_CACHE_SIZE = 500;

// Hiçbir sürüye atanmamış (swarmId=null/undefined) uçaklar için sabit nötr
// renk — null aritmetikte 0'a düşüp yanlışlıkla hue=0 (kırmızı) üretmesin diye
// ayrı ele alınır. Koyu zemin (#080b10) üzerinde eski gri (#9aa7b5) neredeyse
// seçilemiyordu ("fark edilemiyor" şikayeti) — canlı, doygun bir mor/menekşe
// tercih edildi: mevcut semantik renklerin (seçili=cyan, RTB=turuncu,
// tehlike=kırmızı, başarı=yeşil) hiçbirine yakın değil, bu yüzden nötr
// durumla aktif bir sürü/uyarı karıştırılmaz, ama artık kolayca göze çarpar.
const NEUTRAL_COLOR = "#64b5ff";

// Every REAL telemetry-sourced swarmId (ac.swarmId, a MAVLink-swarm-
// membership integer) is numeric, but MissionRouteLayer.jsx's synchronized-
// session projection (MapWindow.jsx#projectSynchronizedMissionRoutes) keys
// routes by the mission's own STRING id instead (no numeric swarm concept
// exists in that shared-state shape) — `swarmId * GOLDEN_ANGLE` on a string
// silently coerces to NaN, producing an invalid "hsl(NaN, ...)" CSS string.
// Cesium.Color.fromCssColorString doesn't throw on that, it just returns
// undefined — so the ACTUAL crash surfaced one step downstream, at every
// caller's own `.withAlpha(...)` on that undefined result (confirmed live:
// MissionRouteLayer.jsx's applyFrame, TypeError reading 'withAlpha', only
// once a real synchronized session had active missions to color). Same
// string-hash fallback already used for this exact reason in
// AircraftLayer.jsx#updateSlot — any non-finite-number id resolves to a
// stable numeric seed first, so this function is safe for BOTH real numeric
// swarm ids and arbitrary string keys.
function numericSeed(id) {
  if (Number.isFinite(id)) return id;
  const text = String(id ?? "");
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = ((hash * 31) + text.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

export function getSwarmColor(swarmId) {
  if (swarmId == null) return NEUTRAL_COLOR;
  if (colorCache.has(swarmId)) return colorCache.get(swarmId);
  const hue = (numericSeed(swarmId) * GOLDEN_ANGLE) % 360;
  const color = `hsl(${hue.toFixed(1)}, 68%, 56%)`;
  if (colorCache.size >= MAX_CACHE_SIZE) {
    colorCache.delete(colorCache.keys().next().value);
  }
  colorCache.set(swarmId, color);
  return color;
}

// Sadece testler için: cache'in gerçekten bir üst sınırı aştığında büyümeyi
// durdurduğunu (FIFO eviction) doğrulamak üzere iç boyutu dışa açar — renk
// hesaplaması deterministik olduğundan bu, dışarıdan kara-kutu olarak
// gözlemlenebilecek TEK sinyaldir.
export function _debugCacheSize() {
  return colorCache.size;
}
