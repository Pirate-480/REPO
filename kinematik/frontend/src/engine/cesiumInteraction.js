
// engine/cesiumInteraction.js
// Cesium tarafında tekrar eden düşük seviyeli koordinat/pixel yardımcıları —
// tüm çizim katmanları (Zone/Route/Measure/Target) ve etkileşim katmanı
// (MapLasso) aynı pick/proje işlemlerini paylaşır. Not: bu uygulamadaki
// koordinat kuralı [lat, lng] iken Cesium lng-first çalışır — dönüşüm
// SADECE bu dosyadaki fonksiyonlarda yapılır.

import * as Cesium from "cesium";

export function latLngToCartesian([lat, lng], height = 0) {
  return Cesium.Cartesian3.fromDegrees(lng, lat, height);
}

export function cartesianToLatLng(cartesian) {
  const carto = Cesium.Cartographic.fromCartesian(cartesian);
  return [Cesium.Math.toDegrees(carto.latitude), Cesium.Math.toDegrees(carto.longitude)];
}

// Ekran noktasının altındaki zemin ([lat,lng]) — ufuk/gökyüzüne bakarken
// (ray elipsoidi kesmiyorsa) null döner, çağıran taraf bunu görmezden gelmeli.
export function pickGroundLatLng(viewer, screenPosition) {
  const cartesian = viewer.camera.pickEllipsoid(screenPosition, viewer.scene.globe.ellipsoid);
  return cartesian ? cartesianToLatLng(cartesian) : null;
}

// [lat,lng] noktasının ekran pikseli — kamera arkasında/görünmezse undefined.
export function worldToWindowPx(viewer, latlng) {
  const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(latlng));
  return win ? { x: win.x, y: win.y } : undefined;
}

// worldToWindowPx başarısız olursa Infinity döner — "yakınlık" testleri bu
// durumda güvenle "eşleşme yok" sayabilsin diye (çift tık her zaman yedek kapatma yolu).
export function pixelDistance(viewer, latlng, screenPosition) {
  const p = worldToWindowPx(viewer, latlng);
  if (!p) return Infinity;
  return Math.hypot(p.x - screenPosition.x, p.y - screenPosition.y);
}
