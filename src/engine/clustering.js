// engine/clustering.js
// Ekran-uzayı ızgara tabanlı kümeleme — O(n²) çift-karşılaştırma DEĞİL, O(n)
// grid bucketing. AircraftLayer.jsx uzaklaşınca/yoğun bölgelerde çakışan
// billboard'ları tek bir "N adet HA" etiketiyle değiştirmek için kullanır.

// points: [{ id, x, y, ... }] — ekran pikseli koordinatları
// options.stickyKeyById: Map<id, [cellX,cellY]> — VERİLİRSE (AircraftLayer.jsx
// kalıcı bir ref'i geçer), bir noktanın bir önceki turda atandığı hücre,
// noktanın o hücrenin (options.marginPx kadar GENİŞLETİLMİŞ) sınırları
// içinde kalması sürdükçe TERCİH EDİLİR — sert floor()-tabanlı bucketing'in
// tek başına yaptığı gibi, hücre sınırına yakın duran bir nokta EN UFAK bir
// piksel sapmasında (kamera/render kaynaklı, uçağın kendisi hareket etmese
// bile) farklı bir bucket'a atlayıp o bucket'ın (dolayısıyla küme rozetinin
// konumu için ortalanan) üyeliğini değiştirmiyor — "kümelenen uçaklar
// titriyor" (uçaklar durgunken bile küme rozetinin konumunun oynaması) bu
// yüzden oluşuyordu. Map çağıran tarafta MUTATE edilir (her nokta için o
// turda KULLANILAN — sticky veya taze — hücre bir sonraki tur için yazılır).
// Dönüş: bucket'lar dizisi, her biri aynı hücreye düşen point'lerin dizisi.
export function groupByScreenGrid(points, cellSizePx, options = {}) {
  const { stickyKeyById, marginPx = 0 } = options;
  const grid = new Map();
  for (const p of points) {
    let cx = Math.floor(p.x / cellSizePx);
    let cy = Math.floor(p.y / cellSizePx);

    if (stickyKeyById) {
      const prev = stickyKeyById.get(p.id);
      if (prev) {
        const [pcx, pcy] = prev;
        const withinOldCellX = p.x >= pcx * cellSizePx - marginPx && p.x < (pcx + 1) * cellSizePx + marginPx;
        const withinOldCellY = p.y >= pcy * cellSizePx - marginPx && p.y < (pcy + 1) * cellSizePx + marginPx;
        if (withinOldCellX && withinOldCellY) { cx = pcx; cy = pcy; }
      }
      stickyKeyById.set(p.id, [cx, cy]);
    }

    const key = `${cx},${cy}`;
    let bucket = grid.get(key);
    if (!bucket) { bucket = []; grid.set(key, bucket); }
    bucket.push(p);
  }
  return [...grid.values()];
}
