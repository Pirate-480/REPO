// engine/geometry.js
// Yasak bölge (çokgen) geometrisi ve serbest çizim rota sadeleştirmesi —
// React/Leaflet'ten bağımsız saf fonksiyonlar. Koordinatlar [lat, lng] çiftleri.

const EARTH_RADIUS_M = 6371000;
function toRad(d) { return (d * Math.PI) / 180; }

// Haversine — iki [lat,lng] noktası arası gerçek dünya mesafesi (metre).
// Cetvel ölçümleri için — geoDist'in derece-Öklid mesafesinden farklı olarak
// gerçek metre birimi döndürür.
export function haversineMeters(a, b) {
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const la1 = toRad(a[0]), la2 = toRad(b[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Ardışık noktalar arası haversine toplamı (çizgisel ölçüm — metre).
export function polylineLengthMeters(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineMeters(points[i - 1], points[i]);
  return total;
}

// Çokgen alanı (m²) — enlem/boylamı yerel bir düzleme (metre) izdüşürüp shoelace
// formülüyle hesaplar. Bölgesel ölçekte (birkaç km) yeterli hassasiyette.
export function polygonAreaM2(points) {
  if (points.length < 3) return 0;
  const lat0 = toRad(points[0][0]);
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos(lat0);
  const xy = points.map(([lat, lng]) => [lng * mPerDegLng, lat * mPerDegLat]);
  let sum = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i];
    const [x2, y2] = xy[(i + 1) % xy.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

// Dairesel ölçüm alanı (m²) — merkez [lat,lng] ve yarıçap (metre).
export function circleAreaM2(radiusMeters) {
  return Math.PI * radiusMeters * radiusMeters;
}

// Noktaların aritmetik ortalaması — etiket/ikon çapa noktası için yeterli
// (küçük bölgesel ölçekte gerçek "centroid" ile pratik fark yaratmaz).
export function centroid(points) {
  const n = points.length;
  return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
}

// Bir merkez noktadan verilen açıda (derece, kuzeyden saat yönünde) ve
// mesafede (metre) hedef nokta — küresel "destination point" formülü.
export function destinationPoint([lat, lng], bearingDeg, distanceMeters) {
  const delta = distanceMeters / EARTH_RADIUS_M;
  const theta = toRad(bearingDeg);
  const phi1 = toRad(lat), lambda1 = toRad(lng);
  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta)
  );
  const lambda2 = lambda1 + Math.atan2(
    Math.sin(theta) * Math.sin(delta) * Math.cos(phi1),
    Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2)
  );
  const lngDeg = (((lambda2 * 180) / Math.PI) + 540) % 360 - 180; // -180..180 aralığına sar
  return [(phi2 * 180) / Math.PI, lngDeg];
}

// Merkez + yarıçaptan (metre) çokgen yaklaşıklığı — orta çift-tık menüsünün
// "Alan" seçeneği tek noktadan dairesel bir yasak bölge tanımlar; mevcut
// zone veri modeli/render/kaçınma mantığı zaten çokgen tabanlı olduğundan
// hiçbiri değişmeden yeniden kullanılabiliyor.
export function circlePolygon(center, radiusMeters, sides = 28) {
  const points = [];
  for (let i = 0; i < sides; i++) points.push(destinationPoint(center, (360 * i) / sides, radiusMeters));
  return points;
}

// Merkez + yarı-genişlik/yarı-yükseklik (metre, D-B/K-G) çevresinde eksene
// hizalı bir dikdörtgen köşeleri — orta çift-tık menüsünün "Alan Tanımla"
// akışındaki Dikdörtgen seçeneği için (bkz. ContextActionMenu.jsx). circlePolygon
// ile aynı yaklaşıklık düzeyinde: köşegen mesafe + köşeye olan açı hesaplanıp
// destinationPoint ile dört köşe tek tek üretilir. Dönüş NE→SE→SW→NW sırasıyla
// kapalı bir çokgen köşe listesi (zone veri modeliyle — polygonAreaM2/render —
// birebir uyumlu, circlePolygon'un ürettiği formatın aynısı).
export function rectanglePolygon(center, halfWidthM, halfHeightM) {
  const diag = Math.sqrt(halfWidthM * halfWidthM + halfHeightM * halfHeightM);
  const cornerBearing = (Math.atan2(halfWidthM, halfHeightM) * 180) / Math.PI; // kuzeyden NE köşesine açı
  return [
    destinationPoint(center, cornerBearing, diag),       // KD (NE)
    destinationPoint(center, 180 - cornerBearing, diag),  // GD (SE)
    destinationPoint(center, 180 + cornerBearing, diag),  // GB (SW)
    destinationPoint(center, 360 - cornerBearing, diag),  // KB (NW)
  ];
}
