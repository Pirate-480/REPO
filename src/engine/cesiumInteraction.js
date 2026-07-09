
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
// (ray hiçbir şeyi kesmiyorsa) null döner, çağıran taraf bunu görmezden gelmeli.
//
// ÖNEMLİ: camera.pickEllipsoid DÜZ WGS84 elipsoidiyle (irtifa=0 datum) kesişim
// bulur — gerçek arazi rölyefini TAMAMEN yok sayar. Türkiye geneli quantized-
// mesh arazi verisi eklendiğinden beri (bkz. cesiumProviders.js) bu dağlık
// bölgelerde yanlış bir nokta döndürür (eğik kamerada sapma irtifa arttıkça
// büyür). scene.globe.pick kamera ışınını YÜKLENMİŞ arazi karolarının GERÇEK
// yüzeyiyle kesiştirir, ekranda görünen zeminle eşleşir — ama SADECE o an
// render edilen karolarla sınırlıdır: karo henüz yüklenmemişse/kamera açısı
// müsait değilse `undefined` döner (pickEllipsoid'in neredeyse hiç
// başarısız olmayan davranışının aksine). Bu yüzden globe.pick önce denenir,
// başarısız olursa pickEllipsoid'e düşülür — orta-çift-tık menüsünün/hedef-
// bölge-rota yerleştirmenin globe.pick'in ara sıra boş dönmesi yüzünden
// SESSİZCE hiçbir şey yapmaması (bkz. "alan tanımlamayı bozmuşsun") böylece
// önlenir, düz-zeminde zaten ikisi de aynı sonucu verir.
export function pickGroundLatLng(viewer, screenPosition) {
  const ray = viewer.camera.getPickRay(screenPosition);
  const terrainHit = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined;
  const cartesian = terrainHit ?? viewer.camera.pickEllipsoid(screenPosition, viewer.scene.globe.ellipsoid);
  return cartesian ? cartesianToLatLng(cartesian) : null;
}

// Alt bar CURSOR/ALT okuması için: pickGroundLatLng + groundElevationMeters'ı
// AYRI AYRI çağırmak, ALT'ın CURSOR'dan FARKLI bir noktanın yüksekliğini
// göstermesine yol açabiliyordu — pickGroundLatLng globe.pick başarısız
// olduğunda pickEllipsoid'e (elipsoid yüzeyi, ekranda görünenden yatay olarak
// UZAK bir nokta) düşüyor, ama groundElevationMeters o (yanlış) lat/lng'de
// getHeight sorgusu yapınca anlamsız bir rakım (ör. dağlık bir bölgede
// negatif) dönebiliyordu ("rakım hala yanlış" — Uludağ'da ALT:-459m örneği).
// Bu fonksiyon ikisini TEK ışın-arazi kesişiminden türetir: gerçek arazi
// vurulduysa {latlng, elevation} o kesişimin KENDİ yüksekliğinden gelir;
// vurulamadıysa (ray gökyüzünü/karo-yüklenmemiş bölgeyi kesiyorsa) CURSOR yine
// de kullanılabilirlik için elipsoide düşer ama ALT kasıtlı olarak `null`
// döner (çağıran taraf "—" göstermeli) — güvenilmez bir yatay konumun
// yüksekliğini asla göstermemek için.
export function pickGroundLatLngWithElevation(viewer, screenPosition) {
  const ray = viewer.camera.getPickRay(screenPosition);
  const terrainHit = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined;
  if (terrainHit) {
    const carto = Cesium.Cartographic.fromCartesian(terrainHit);
    return {
      latlng: [Cesium.Math.toDegrees(carto.latitude), Cesium.Math.toDegrees(carto.longitude)],
      elevation: carto.height,
    };
  }
  const cartesian = viewer.camera.pickEllipsoid(screenPosition, viewer.scene.globe.ellipsoid);
  return cartesian ? { latlng: cartesianToLatLng(cartesian), elevation: null } : null;
}

// Bir [lat,lng] noktasındaki arazi yüksekliği (metre) — o an takılı olan
// TerrainProvider ne ise onu kullanır (bkz. engine/cesiumProviders.js): gerçek
// quantized-mesh arazi yüklüyse gerçek irtifa, düz EllipsoidTerrainProvider'da
// her zaman 0 döner. globe.getHeight henüz o bölgenin arazi karosunu
// yüklemediyse `undefined` döner — bu durumda `null` döndürülür ("DTED...
// mevcutsa" — bkz. PRD sözlüğü) ki çağıran taraf yanıltıcı bir "0m" yerine
// "—" gösterebilsin (bkz. UI-004 / eksikler.md #1).
export function groundElevationMeters(viewer, [lat, lng]) {
  const carto = Cesium.Cartographic.fromDegrees(lng, lat);
  const h = viewer.scene.globe.getHeight(carto);
  return Number.isFinite(h) ? h : null;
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

// Cesium entity id'lerindeki "tür-" önekini ayrıştırır — zone/route/measurement/
// target katmanlarının hepsi kendi entity'lerini bu kurala göre isimlendirir
// (bkz. ZoneDrawLayer/RouteDrawLayer/TargetLayer), pointer etkileşim hook'ları
// (usePointerActions/useLeftClickTool) tek bir yerden aynı sınıflandırmayı kullanır.
export function classifyEntityId(id) {
  if (typeof id !== "string") return null;
  if (id.startsWith("target-"))      return { kind: "target",      rawId: id.slice("target-".length) };
  if (id.startsWith("zone-"))        return { kind: "zone",        rawId: id.slice("zone-".length) };
  if (id.startsWith("route-"))       return { kind: "route",       rawId: id.slice("route-".length) };
  if (id.startsWith("measurement-")) return { kind: "measurement", rawId: id.slice("measurement-".length) };
  return null;
}

// Orta-tık pan matematiği — tek yerden, sürükleme sırasında iki nokta
// arasındaki farkı kamera pozisyonuna uygular (bkz. usePointerActions).
export function applyCameraPanDelta(viewer, fromLatLng, toLatLng) {
  const from = Cesium.Cartesian3.fromDegrees(fromLatLng[1], fromLatLng[0]);
  const to   = Cesium.Cartesian3.fromDegrees(toLatLng[1], toLatLng[0]);
  const delta = Cesium.Cartesian3.subtract(from, to, new Cesium.Cartesian3());
  viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, delta, new Cesium.Cartesian3());
}
