// engine/geometry.js
// Yasak bölge (çokgen) geometrisi ve serbest çizim rota sadeleştirmesi —
// React/Leaflet'ten bağımsız saf fonksiyonlar. Koordinatlar [lat, lng] çiftleri.

// Ray-casting: nokta çokgenin içinde mi?
export function pointInPolygon(point, polygon) {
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
export function segmentIntersectsPolygon(p1, p2, polygon) {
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

// Nokta - doğru parçası dik mesafesi (Douglas-Peucker için)
function perpendicularDist(point, lineStart, lineEnd) {
  const [x, y] = point, [x1, y1] = lineStart, [x2, y2] = lineEnd;
  const dx = x2 - x1, dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return dist(point, lineStart);
  const t = ((x - x1) * dx + (y - y1) * dy) / lenSq;
  const tc = Math.max(0, Math.min(1, t));
  return dist(point, [x1 + tc * dx, y1 + tc * dy]);
}

// Douglas-Peucker — serbest çizimden gelen yoğun nokta dizisini sadeleştirir
export function simplifyPath(points, epsilon) {
  if (points.length < 3) return points;
  let maxDist = 0, idx = 0;
  const [first, last] = [points[0], points[points.length - 1]];
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDist(points[i], first, last);
    if (d > maxDist) { maxDist = d; idx = i; }
  }
  if (maxDist > epsilon) {
    const left  = simplifyPath(points.slice(0, idx + 1), epsilon);
    const right = simplifyPath(points.slice(idx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

// Çokgenin bounding box köşelerinden start→köşe→end toplamı en kısa olanı,
// küçük bir güvenlik payıyla dışa ofsetlenmiş biçimde döndürür.
export function computeDetourWaypoint(start, end, polygon) {
  const lats = polygon.map(p => p[0]), lngs = polygon.map(p => p[1]);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  // Küçük bölgelerde yüzde payı görünmez kalacak kadar küçülebilir — mutlak
  // bir alt sınır (derece) zorlanır, böylece güvenlik payı her zaman anlamlı kalır.
  const MIN_MARGIN = 0.0006;
  const marginLat = Math.max((maxLat - minLat) * 0.15, MIN_MARGIN);
  const marginLng = Math.max((maxLng - minLng) * 0.15, MIN_MARGIN);

  const corners = [
    [minLat - marginLat, minLng - marginLng],
    [minLat - marginLat, maxLng + marginLng],
    [maxLat + marginLat, minLng - marginLng],
    [maxLat + marginLat, maxLng + marginLng],
  ];

  let best = corners[0], bestTotal = Infinity;
  for (const c of corners) {
    const total = dist(start, c) + dist(c, end);
    if (total < bestTotal) { bestTotal = total; best = c; }
  }
  return best;
}

// start→end bacağını tüm bölgelere karşı kontrol eder, kesişme varsa etrafından
// dolanacak ara nokta(lar) ekler. Dönüş: [ ...detourWaypoints, end ]
// ÖNEMLİ: hem start→detour hem detour→end bacaklarını AYRI AYRI tekrar kontrol
// eder — sadece ikincisini kontrol etmek, uçağın kaçınma noktasına GİDERKEN
// bölgenin kenarından geçebilmesine yol açan bir açık kapı bırakıyordu.
export function routeAroundZones(start, end, zones, maxDetours = 2) {
  if (!zones || zones.length === 0 || maxDetours <= 0) return [end];

  const blocking = zones.find(z => segmentIntersectsPolygon(start, end, z.points));
  if (!blocking) return [end];

  const detour = computeDetourWaypoint(start, end, blocking.points);
  const toDetour   = routeAroundZones(start, detour, zones, maxDetours - 1); // her zaman `detour` ile biter
  const fromDetour = routeAroundZones(detour, end, zones, maxDetours - 1);   // her zaman `end` ile biter
  return [...toDetour.slice(0, -1), detour, ...fromDetour];
}

// Tek hedefli ([end]) veya çok noktalı ([wp1,wp2,...]) bir rotanın HER bacağını
// yasak bölgelere karşı kontrol edip gerekli kaçınma noktalarıyla genişletir.
// Dönüş: düz bir waypoint listesi (varsa detour noktaları dahil, orijinal
// noktaların hepsi sırayla içinde).
export function buildAvoidingRoute(start, points, zones) {
  const result = [];
  let from = start;
  for (const to of points) {
    result.push(...routeAroundZones(from, to, zones));
    from = to;
  }
  return result;
}
