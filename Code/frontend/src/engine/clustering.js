// engine/clustering.js
// Ekran-uzayı MESAFE tabanlı kümeleme (ızgara sadece komşu aramayı
// hızlandırmak için kullanılır, kümelenme kararını vermez) — O(n log n)
// değil ama pratikte O(n)'e yakın: her nokta sadece kendi hücresi + 8
// komşu hücredeki noktalarla karşılaştırılır. AircraftLayer.jsx
// uzaklaşınca/yoğun bölgelerde çakışan billboard'ları tek bir "N adet HA"
// etiketiyle değiştirmek için kullanır.
//
// ÖNCEDEN saf floor()-tabanlı ızgara bucketing'ti: iki noktanın aynı
// kümeye girip girmeyeceği, EKRANIN MUTLAK (0,0) noktasına sabitlenmiş
// hücre sınırlarına göre belirleniyordu — iki uçağın BİRBİRİNE olan piksel
// mesafesi hiç değişmese bile, kamera kaydırıldığında (pan) sabit ızgara
// altlarında kaydığı için kümelenme durumu değişebiliyordu ("ne zaman
// kümelenip ne zaman kümelenmediği belli değil, sistem tutarsız"
// şikayeti). Bunu düzeltmek için önceden "sticky" bir hücre-hatırlama
// mekanizması eklenmişti, ama bu sadece TEK bir noktanın kendi eski
// hücresinde kalma eğilimini yumuşatıyordu — asıl kaynak (ızgaranın
// noktalara değil ekrana sabit olması) çözülmüyordu.
//
// Şimdiki yöntem: iki nokta ancak GERÇEK piksel mesafeleri cellSizePx'i
// aşmıyorsa aynı kümeye girer (zincirleme geçişli: A-B ve B-C kümelenirse
// A-C mesafesi eşiği aşsa bile üçü tek küme olur — standart marker-
// clustering davranışı). Bu, kameranın pan/zoom'una göre DEĞİŞMEZ: iki
// noktanın birbirine göre konumu aynı kaldığı sürece kümelenme kararı da
// aynı kalır. Bu artık "sticky" hücre hatırlamaya ihtiyaç duymuyor —
// AircraftLayer.jsx'in kendi çağrısı da buna göre sadeleşti.

// points: [{ id, x, y, ... }] — ekran pikseli koordinatları
// maxDiameterPx: bir kümenin ekran-uzayı bounding-box köşegeni bu değeri
// aşacaksa birleşme reddedilir (bkz. aşağıdaki union() yorumu) — varsayılan
// 2×cellSizePx.
// Dönüş: bucket'lar dizisi, her biri aynı kümeye giren point'lerin dizisi.
export function groupByScreenGrid(points, cellSizePx, maxDiameterPx = cellSizePx * 2) {
  if (points.length === 0) return [];

  // Hızlı komşu araması için ızgara — SADECE arama alanını daraltmak için,
  // kümelenme kararının kendisi aşağıdaki gerçek mesafe testiyle veriliyor.
  const cellKey = (cx, cy) => `${cx},${cy}`;
  const grid = new Map();
  points.forEach((p, index) => {
    const cx = Math.floor(p.x / cellSizePx);
    const cy = Math.floor(p.y / cellSizePx);
    const key = cellKey(cx, cy);
    let bucket = grid.get(key);
    if (!bucket) { bucket = []; grid.set(key, bucket); }
    bucket.push(index);
  });

  // Union-Find (disjoint set) — path compression ile, iki nokta gerçek
  // mesafe eşiğinin altındaysa aynı kümeye (aynı kök) bağlanır.
  const parent = points.map((_, index) => index);
  function find(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  // Kök başına ekran-uzayı bounding box — zincirleme geçişli birleşme
  // (A-B, B-C yakınsa üçü tek küme olur) standart marker-clustering
  // davranışı olarak KASITLI korunuyor, ama sınırsız bırakılırsa uzun bir
  // düz hat halinde dizilmiş uçaklar (her biri komşusuna cellSizePx içinde)
  // tek, keyfi büyüklükte bir rozete dönüşür ("A-B-C zinciri devasa tek
  // kümeye dönüşmemeli" — bkz. AircraftLayer.jsx'in kullanım yorumu). Her
  // union() adayı, birleşmiş kutunun köşegeni maxDiameterPx'i aşarsa
  // reddedilir — nokta kendi (tek üyeli veya daha küçük) kümesinde kalır.
  const boxes = points.map(p => ({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y }));
  function boxDiameter(box) {
    return Math.hypot(box.maxX - box.minX, box.maxY - box.minY);
  }
  function union(a, b) {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    const boxA = boxes[rootA];
    const boxB = boxes[rootB];
    const merged = {
      minX: Math.min(boxA.minX, boxB.minX), maxX: Math.max(boxA.maxX, boxB.maxX),
      minY: Math.min(boxA.minY, boxB.minY), maxY: Math.max(boxA.maxY, boxB.maxY),
    };
    if (boxDiameter(merged) > maxDiameterPx) return;
    parent[rootA] = rootB;
    boxes[rootB] = merged;
  }

  const radiusSq = cellSizePx * cellSizePx;
  points.forEach((p, index) => {
    const cx = Math.floor(p.x / cellSizePx);
    const cy = Math.floor(p.y / cellSizePx);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = grid.get(cellKey(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const otherIndex of bucket) {
          if (otherIndex <= index) continue; // her çifti bir kez değerlendir
          const other = points[otherIndex];
          const ddx = p.x - other.x;
          const ddy = p.y - other.y;
          if (ddx * ddx + ddy * ddy <= radiusSq) union(index, otherIndex);
        }
      }
    }
  });

  const groups = new Map();
  points.forEach((p, index) => {
    const root = find(index);
    let group = groups.get(root);
    if (!group) { group = []; groups.set(root, group); }
    group.push(p);
  });
  return [...groups.values()];
}
