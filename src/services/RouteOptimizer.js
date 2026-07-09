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
  return ((Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI + 360) % 360;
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

// Rüzgar yönleri — K=0°'den saat yönünde 45°'lik adımlar (UnitDetailsPanel.jsx'in
// WIND_DIR_DEGREES'iyle AYNI sıra)
const WIND_DIRS = ["K","KD","D","GD","G","GB","B","KB"];
export function randomWind() {
  return {
    dir:   WIND_DIRS[Math.floor(Math.random() * 8)],
    speed: Math.round(5 + Math.random() * 45),
  };
}

// Tek adım hareket hesabı — rüzgar sapması dahil
export function calcNextPosition(currentCoords, targetCoords, moveSpeed, windSpeed) {
  const dist = geoDist(currentCoords, targetCoords);
  if (dist < 0.0005) return { coords: currentCoords, arrived: true };

  const heading  = calcBearing(currentCoords, targetCoords);
  const noise    = (windSpeed / 300) * (Math.random() - 0.5) * 0.0001;
  const stepLat  = (targetCoords[0] - currentCoords[0]) / dist * moveSpeed;
  const stepLng  = (targetCoords[1] - currentCoords[1]) / dist * moveSpeed + noise;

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