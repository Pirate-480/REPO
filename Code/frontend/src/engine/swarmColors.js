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

// 68%/56% (the old values) read as candy-bright "team colors" — the kind of
// fully-saturated rainbow-per-faction scheme a strategy game uses. Real
// instrument/tactical displays reserve high saturation exclusively for
// things that need attention (--c-danger/--c-warning/--c-success below are
// all considerably more vivid than this) and use only muted, desaturated
// hues for plain categorical identity — so a swarm's color reads as "this
// is Alpha" rather than competing with an actual alarm for visual weight.
// Concretely: at the old 68% saturation, swarm id 1 (hue 137.5°) was nearly
// indistinguishable in hue from --c-success (#4ade80, hue ~142°), and swarm
// id 8 (hue ~20°) sat right between --c-danger (~4°) and --c-warning (~40°)
// — a swarm's own identity color could be misread as a status alarm.
// Dropping saturation (and lightness slightly, for more visual weight/less
// pastel) keeps every swarm clearly distinguishable from every OTHER swarm
// (golden-angle hue spacing is unchanged) while keeping all of them clearly
// LESS vivid than any real alert, so the alert palette stays unambiguous.
const SWARM_SATURATION = 38;
const SWARM_LIGHTNESS = 50;

export function getSwarmColor(swarmId) {
  if (swarmId == null) return NEUTRAL_COLOR;
  if (colorCache.has(swarmId)) return colorCache.get(swarmId);
  const hue = (numericSeed(swarmId) * GOLDEN_ANGLE) % 360;
  const color = `hsl(${hue.toFixed(1)}, ${SWARM_SATURATION}%, ${SWARM_LIGHTNESS}%)`;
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
