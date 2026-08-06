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

export function getSwarmColor(swarmId) {
  if (swarmId == null) return NEUTRAL_COLOR;
  if (colorCache.has(swarmId)) return colorCache.get(swarmId);
  const hue = (swarmId * GOLDEN_ANGLE) % 360;
  // Aircraft icons now carry this same color (not just trails/routes — see
  // AircraftLayer.jsx), so it needs to read clearly as a small icon tint at
  // typical zoom, not just as a thicker trail line — bumped from 68%/56% to
  // a more saturated, slightly brighter value so adjacent swarms stay
  // visually distinct on both the dark map background and inside small UI
  // swatches (Roster panel, Timeline lane labels).
  const color = `hsl(${hue.toFixed(1)}, 85%, 58%)`;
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
