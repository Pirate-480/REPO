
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
// height: o noktanın hangi rakımda render edildiği (varsayılan 0 = zemin).
// Uçaklar için mutlaka aircraftDisplayHeight(ac) geçilmeli — aksi halde
// (varsayılan 0 ile) hesaplanan piksel, billboard'un ekranda GERÇEKTEN
// göründüğü konumdan sapar (bkz. aircraftDisplayHeight yorumu).
export function worldToWindowPx(viewer, latlng, height = 0) {
  const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(latlng, height));
  return win ? { x: win.x, y: win.y } : undefined;
}

// worldToWindowPx başarısız olursa Infinity döner — "yakınlık" testleri bu
// durumda güvenle "eşleşme yok" sayabilsin diye (çift tık her zaman yedek kapatma yolu).
export function pixelDistance(viewer, latlng, screenPosition) {
  const p = worldToWindowPx(viewer, latlng);
  if (!p) return Infinity;
  return Math.hypot(p.x - screenPosition.x, p.y - screenPosition.y);
}

// ac.altitude gerçek metre değeridir (300-15000) — 6km menzilden izlenen bu
// eğik kamerada ham değer uçakları çerçevenin çok üstüne fırlatır (irtifa,
// filonun birkaç yüz metrelik yatay yayılımına kıyasla orantısız büyük).
// Göreli irtifa farkını yine de görünür kılmak için ölçeklenerek kullanılır —
// simülasyon verisini değil sadece görüntülemeyi etkiler.
//
// TEK KAYNAK: AircraftLayer.jsx billboard'ları TAM OLARAK bu yükseklikte
// render eder; MapLasso.jsx'in bounding-box/tıklama hit-test'i de AYNI
// fonksiyonu kullanmalı — aksi halde hit-test görünmez bir "zemin" (height=0)
// noktasını, ekranda GERÇEKTEN görünen (yükseltilmiş) billboard'dan farklı bir
// piksel konumunda değerlendirir; bu sapma özellikle eğik kamerada belirgindir
// ve bounding-box seçiminin kutunun içindeki uçakları kaçırmasına/kutunun
// dışındaki bir uçağı yanlışlıkla eşleştirmesine yol açar.
export const AIRCRAFT_ALTITUDE_DISPLAY_SCALE = 0.05;
export function aircraftDisplayHeight(ac) {
  return (ac?.altitude || 0) * AIRCRAFT_ALTITUDE_DISPLAY_SCALE;
}
