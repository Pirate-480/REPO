// engine/clustering.js
// Ekran-uzayı ızgara tabanlı kümeleme — O(n²) çift-karşılaştırma DEĞİL, O(n)
// grid bucketing. AircraftLayer.jsx uzaklaşınca/yoğun bölgelerde çakışan
// billboard'ları tek bir "N adet HA" etiketiyle değiştirmek için kullanır.

// points: [{ id, x, y, ... }] — ekran pikseli koordinatları
// Dönüş: bucket'lar dizisi, her biri aynı hücreye düşen point'lerin dizisi.
export function groupByScreenGrid(points, cellSizePx) {
  const grid = new Map();
  for (const p of points) {
    const key = `${Math.floor(p.x / cellSizePx)},${Math.floor(p.y / cellSizePx)}`;
    let bucket = grid.get(key);
    if (!bucket) { bucket = []; grid.set(key, bucket); }
    bucket.push(p);
  }
  return [...grid.values()];
}
