// engine/divePrediction.js
// Bir uçağın MEVCUT irtifa/hız/başlığıyla, sabit 25° dalış açısıyla ŞİMDİ
// dalışa geçseydi nereye/ne zaman çarpacağının anlık tahmini — saf,
// React/Cesium'dan bağımsız fonksiyon (bkz. diğer engine/ modülleri).
//
// Yöntem: uçak mevcut başlığını (heading) koruyarak, ufka göre 25° aşağı bir
// düz çizgi boyunca dalıyor kabul edilir. İrtifa (metre) 0'a inene kadar
// yatay olarak ne kadar ilerlediği (horizontalDistanceM = irtifa / tan(açı))
// mevcut [lat,lng]'den başlık yönünde ötelenerek çarpma noktası bulunur.
// Mesafeler bu projenin geri kalanıyla (bkz. engine/geometry.js'in
// polygonAreaM2'si) TUTARLI bir yerel düzlem (ENU) yaklaşıklığıyla
// hesaplanır — birkaç km'lik dalış mesafeleri için tam bir jeodezik/haversine
// formülünden ayırt edilemeyecek kadar hassas, ama projenin geri kalanıyla
// aynı basitlik seviyesinde.

import { DIVE_PREDICTION_CONFIG } from "../config/index.js";

export const DIVE_ANGLE_DEG = DIVE_PREDICTION_CONFIG.angleDeg;
// Bu hızın altında ("duruyor" sayılır) dalış tahmini anlamsız/kararsız olur
// (yatay mesafe sonlu kalsa da varış süresi anlamsızca büyür/sonsuza yaklaşır).
export const MIN_SPEED_KMH = DIVE_PREDICTION_CONFIG.minSpeedKmh;

const M_PER_DEG_LAT = 111320; // bkz. geometry.js — aynı sabit, tutarlılık için
const FEET_TO_METERS = 0.3048;

function toRad(d) { return (d * Math.PI) / 180; }

// ac: { currentCoords:[lat,lng], altitude (ft), speed (km/h), heading (derece, K=0 saat yönü) }
// Dönüş: { point:[lat,lng], horizontalDistanceM, slantDistanceM, etaSeconds } | null
// null: geçersiz/eksik veri, irtifa<=0 (zaten yerde) veya hız çok düşükse (anlamlı tahmin yok).
export function computeDivePoint(ac, diveAngleDeg = DIVE_ANGLE_DEG) {
  if (!ac?.currentCoords) return null;
  const { altitude, speed, heading } = ac;
  if (![altitude, speed, heading].every(Number.isFinite)) return null;
  if (altitude <= 0 || speed < MIN_SPEED_KMH) return null;
  if (diveAngleDeg <= 0 || diveAngleDeg >= 90) return null;

  const altitudeM = altitude * FEET_TO_METERS;
  const angleRad = toRad(diveAngleDeg);
  const horizontalDistanceM = altitudeM / Math.tan(angleRad);
  const slantDistanceM = altitudeM / Math.sin(angleRad);
  const speedMs = (speed * 1000) / 3600;
  const etaSeconds = slantDistanceM / speedMs;

  const [lat, lng] = ac.currentCoords;
  const bearingRad = toRad(heading);
  const mPerDegLat = M_PER_DEG_LAT;
  const mPerDegLng = M_PER_DEG_LAT * Math.cos(toRad(lat));
  const dLat = (horizontalDistanceM * Math.cos(bearingRad)) / mPerDegLat;
  const dLng = (horizontalDistanceM * Math.sin(bearingRad)) / mPerDegLng;

  return {
    point: [lat + dLat, lng + dLng],
    horizontalDistanceM,
    slantDistanceM,
    etaSeconds,
  };
}
