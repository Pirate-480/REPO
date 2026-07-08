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

// Ray-casting: nokta çokgenin içinde mi? Degenerate (<3 nokta) bir "çokgen"
// hiçbir alanı kapatmaz — polygonAreaM2'deki aynı erken-çıkışla tutarlı olarak
// burada da açıkça `false` döner (asla yanlışlıkla "içeride" saymaz).
export function pointInPolygon(point, polygon) {
  if (!polygon || polygon.length < 3) return false;
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects = (yi > py) !== (yj > py) &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(p1, p2, p3, p4) {
  const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
         ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

// Bir doğru parçası çokgenin herhangi bir kenarını kesiyor mu (ya da uçlarından biri içeride mi)?
// Degenerate (<3 nokta) bir çokgen hiçbir kenar/alan tanımlamaz — pointInPolygon
// ile aynı guard, tutarlılık için burada da erken `false` döner.
export function segmentIntersectsPolygon(p1, p2, polygon) {
  if (!polygon || polygon.length < 3) return false;
  if (pointInPolygon(p1, polygon) || pointInPolygon(p2, polygon)) return true;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (segmentsIntersect(p1, p2, a, b)) return true;
  }
  return false;
}

function dist(a, b) {
  const dl = a[0] - b[0], dn = a[1] - b[1];
  return Math.sqrt(dl * dl + dn * dn);
}

function isSamePoint(a, b, eps = 1e-9) {
  return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;
}

// Çokgenin (marjinla dışa ofsetlenmiş) bounding box köşeleri — rankedDetourCandidates'ın
// aday listesi için tek yerden üretilir.
function boundingBoxCorners(polygon) {
  const lats = polygon.map(p => p[0]), lngs = polygon.map(p => p[1]);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  // Küçük bölgelerde yüzde payı görünmez kalacak kadar küçülebilir — mutlak
  // bir alt sınır (derece) zorlanır, böylece güvenlik payı her zaman anlamlı kalır.
  const MIN_MARGIN = 0.0006;
  const marginLat = Math.max((maxLat - minLat) * 0.15, MIN_MARGIN);
  const marginLng = Math.max((maxLng - minLng) * 0.15, MIN_MARGIN);

  return [
    [minLat - marginLat, minLng - marginLng],
    [minLat - marginLat, maxLng + marginLng],
    [maxLat + marginLat, minLng - marginLng],
    [maxLat + marginLat, maxLng + marginLng],
  ];
}

// Çokgenin bounding box köşelerini, start/end açısından TERCİH SIRASINA göre
// (en iyiden en kötüye) sıralı bir liste olarak döner — routeAroundZones bu
// listeyi baştan sona DENER (geriye izleme/backtracking), tek bir "en iyi"
// köşeyi seçip o çözüme götürmezse pes eden bir tasarımın aksine.
//
// ÖNEMLİ (bkz. bu modülün eski hâlinin bug'ı): routeAroundZones recursion'un
// ikinci seviyesinde bu fonksiyonu start VEYA end olarak ÖNCEKİ seviyede
// seçilmiş köşenin KENDİSİYLE çağırabilir — "en yakın köşe" saf mesafeyle
// seçilirse köşe kendine mesafe 0 olduğundan yine KENDİSİNİ seçer, hiç
// ilerleme kaydedilmez ve bütçe tükenene kadar bu tekrarlanır. Düzeltme:
// (1) start/end'e eşit köşeler aday dışı bırakılır — kendine referans
// yapısal olarak imkânsız hâle gelir; (2) adaylar üç kademede sıralanır:
// önce HER İKİ bacağı da (start→köşe VE köşe→end) zone'u kesmeyenler, sonra
// sadece start→köşe bacağı temiz olanlar (dıştaki recursion bu bacağı hemen
// kapatır), sonra kalanlar — her kademe kendi içinde toplam mesafeye göre.
// Tek bir simetrik köşe çifti arasında salınıp asla ilerlemeyen bir durumda
// bile (iki aday sürekli birbirini "en iyi" seçip dursa da) routeAroundZones
// bu SIRALI listedeki bir sonraki adaya geçtiğinden nihayetinde ya bir çözüm
// bulunur ya da gerçekten tüm adaylar tükenir.
function rankedDetourCandidates(start, end, polygon) {
  const allCorners = boundingBoxCorners(polygon);
  const corners = allCorners.filter(c => !isSamePoint(c, start) && !isSamePoint(c, end));
  const candidates = corners.length ? corners : allCorners; // uç durum: hepsi start/end'e eşitse (pratikte olmaz) eski adaylara düş

  const byTotalDist = (list) => [...list].sort((a, b) =>
    (dist(start, a) + dist(a, end)) - (dist(start, b) + dist(b, end))
  );

  const fullyClear   = candidates.filter(c => !segmentIntersectsPolygon(start, c, polygon) && !segmentIntersectsPolygon(c, end, polygon));
  const startLegOnly = candidates.filter(c => !fullyClear.includes(c) && !segmentIntersectsPolygon(start, c, polygon));
  const rest         = candidates.filter(c => !fullyClear.includes(c) && !startLegOnly.includes(c));

  return [...byTotalDist(fullyClear), ...byTotalDist(startLegOnly), ...byTotalDist(rest)];
}

// start→end bacağını tüm bölgelere karşı kontrol eder, kesişme varsa etrafından
// dolanacak ara nokta(lar) ekler. Dönüş: [ ...detourWaypoints, end ] BAŞARILI ise,
// maxDetours sınırına rağmen hiçbir aday köşeyle geçerli bir rota kurulamazsa
// `null` (çağıran taraf bunu "rota planlanamadı" olarak ele almalı — sessizce
// bölgeyi kesen bir rota asla döndürülmez).
// ÖNEMLİ: hem start→detour hem detour→end bacaklarını AYRI AYRI tekrar kontrol
// eder — sadece ikincisini kontrol etmek, uçağın kaçınma noktasına GİDERKEN
// bölgenin kenarından geçebilmesine yol açan bir açık kapı bırakıyordu.
export function routeAroundZones(start, end, zones, maxDetours = 2) {
  if (!zones || zones.length === 0) return [end];

  const blocking = zones.find(z => segmentIntersectsPolygon(start, end, z.coordinates));
  if (!blocking) return [end];
  if (maxDetours <= 0) return null; // kaçınma bütçesi tükendi — geçerli bir rota kurulamadı

  // Adayları sırayla dene (geriye izleme) — biri çözüme götürmezse bir sonrakine geç.
  for (const detour of rankedDetourCandidates(start, end, blocking.coordinates)) {
    const toDetour = routeAroundZones(start, detour, zones, maxDetours - 1); // her zaman `detour` ile biter
    if (!toDetour) continue;
    const fromDetour = routeAroundZones(detour, end, zones, maxDetours - 1); // her zaman `end` ile biter
    if (!fromDetour) continue;
    return [...toDetour.slice(0, -1), detour, ...fromDetour];
  }
  return null; // hiçbir aday köşe bu bütçeyle bir çözüme götürmedi
}

// Tek hedefli ([end]) veya çok noktalı ([wp1,wp2,...]) bir rotanın HER bacağını
// yasak bölgelere karşı kontrol edip gerekli kaçınma noktalarıyla genişletir.
// Dönüş: başarılıysa düz bir waypoint listesi (varsa detour noktaları dahil,
// orijinal noktaların hepsi sırayla içinde); herhangi bir bacak için geçerli bir
// kaçınma rotası bulunamazsa `null` (çağıran taraf bunu "rota planlanamadı"
// olarak ele almalı — sessizce bölgeyi kesen bir rota asla döndürülmez).
export function buildAvoidingRoute(start, points, zones) {
  const result = [];
  let from = start;
  for (const to of points) {
    const leg = routeAroundZones(from, to, zones);
    if (!leg) return null;
    result.push(...leg);
    from = to;
  }
  return result;
}
