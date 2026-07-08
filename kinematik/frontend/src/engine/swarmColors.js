// engine/swarmColors.js
// Sürü rengi statik bir listeye değil, swarmId'den türeyen bir fonksiyona bağlı —
// kaç sürü olursa olsun (5 de olsa 50 de) çakışmayan, deterministik bir renk üretir.
// Altın açı (137.508°) ile HSL hue'yu dağıtmak, ardışık swarmId'lerin (1,2,3...)
// birbirine yakın/karışık tonlara düşmesini engeller.

const GOLDEN_ANGLE = 137.508;
const colorCache = new Map();

// Hiçbir sürüye atanmamış (swarmId=null/undefined) uçaklar için sabit nötr
// renk — null aritmetikte 0'a düşüp yanlışlıkla hue=0 (kırmızı) üretmesin diye
// ayrı ele alınır.
const NEUTRAL_COLOR = "#9aa7b5";

export function getSwarmColor(swarmId) {
  if (swarmId == null) return NEUTRAL_COLOR;
  if (colorCache.has(swarmId)) return colorCache.get(swarmId);
  const numericId = Number.isFinite(Number(swarmId))
    ? Number(swarmId)
    : Math.abs(String(swarmId).split("").reduce((sum, ch) => sum + ch.charCodeAt(0), 0));
  const hue = (numericId * GOLDEN_ANGLE) % 360;
  const color = `hsl(${hue.toFixed(1)}, 68%, 56%)`;
  colorCache.set(swarmId, color);
  return color;
}
