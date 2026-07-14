// services/RouteOptimizer.js
// Sahte rota planlama ve optimizasyon algoritmaları

import { GEOFENCE_BOUNDS, GEOFENCE_BOUNDS_BY_ORIGIN } from "./TelemetryData.js";
import { detectCollisionsGrid } from "../engine/spatialGrid.js";

// Öklid mesafesi (derece cinsinden) — boylam bileşeni cos(ortalama enlem) ile
// ÖLÇEKLENİR. Ham lat/lng derecesi eşit uzaklık birimiymiş gibi ele almak
// 37-41° enlemlerde yön bağımlı ~%25 sapma üretiyordu (1° boylam ≈
// cos(enlem)×1° enlem — bu bölgede cos(enlem)≈0.76-0.80): aynı gerçek metre
// mesafesi D-B yönünde geoDist'i olduğundan DAHA KÜÇÜK, K-G yönünde ise doğru
// gösteriyordu (bkz. COLLISION_DIST_DEG'in yön bağımlı hatalı tetiklenmesi).
// Enlem ekseni referans alınır (metre karşılığı sabit kabul edilir, ~111.32
// km/derece — bkz. engine/geometry.js'in AYNI referansı), sadece boylam ekseni
// düzeltilir. Ekvatorda (enlem=0) cos(0)=1 olduğundan davranış DEĞİŞMEZ.
export function geoDist(a, b) {
  const meanLatRad = ((a[0] + b[0]) / 2) * (Math.PI / 180);
  const dl = a[0] - b[0];
  const dn = (a[1] - b[1]) * Math.cos(meanLatRad);
  return Math.sqrt(dl * dl + dn * dn);
}

// Yön açısı (kuzey=0, saat yönü)
export function calcBearing(from, to) {
  const latitude1 = from[0] * (Math.PI / 180);
  const latitude2 = to[0] * (Math.PI / 180);
  const deltaLongitude = (to[1] - from[1]) * (Math.PI / 180);
  const y = Math.sin(deltaLongitude) * Math.cos(latitude2);
  const x = Math.cos(latitude1) * Math.sin(latitude2) -
    Math.sin(latitude1) * Math.cos(latitude2) * Math.cos(deltaLongitude);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// Geofence kontrolü — her üs (origin) kendi sınır kutusuna göre değerlendirilir
export function inGeofence(coord, origin) {
  const bounds = GEOFENCE_BOUNDS_BY_ORIGIN[origin] ?? GEOFENCE_BOUNDS;
  return (
    coord[0] <= bounds.north &&
    coord[0] >= bounds.south &&
    coord[1] >= bounds.west  &&
    coord[1] <= bounds.east
  );
}

// Wind directions: N=0°, clockwise in 45° steps.
const WIND_DIRS = ["N","NE","E","SE","S","SW","W","NW"];
export function randomWind() {
  return {
    dir:   WIND_DIRS[Math.floor(Math.random() * 8)],
    speed: Math.round(5 + Math.random() * 45),
    qnhHpa: Math.round((995 + Math.random() * 30) * 100) / 100,
  };
}

// Tek adım hareket hesabı — rüzgar sapması dahil
export function calcNextPosition(currentCoords, targetCoords, moveSpeed) {
  const dist = geoDist(currentCoords, targetCoords);
  if (dist <= Math.max(0.000005, moveSpeed)) {
    return {
      coords: [...targetCoords],
      heading: Math.round(calcBearing(currentCoords, targetCoords)),
      arrived: true,
    };
  }

  const heading  = calcBearing(currentCoords, targetCoords);
  const fraction = Math.min(1, moveSpeed / dist);
  const stepLat  = (targetCoords[0] - currentCoords[0]) * fraction;
  const stepLng  = (targetCoords[1] - currentCoords[1]) * fraction;

  return {
    coords:  [currentCoords[0] + stepLat, currentCoords[1] + stepLng],
    heading: Math.round(heading),
    arrived: false,
  };
}

// Çarpışma riski kontrolü — çift listesi döner
// Uniform grid tabanlı O(n) ortalama tespit — bkz. engine/spatialGrid.js
export function detectCollisions(aircraftList, thresholdDeg) {
  return detectCollisionsGrid(aircraftList, thresholdDeg);
}
