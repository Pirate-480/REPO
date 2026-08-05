
// engine/cesiumInteraction.js
// Cesium tarafında tekrar eden düşük seviyeli koordinat/pixel yardımcıları —
// tüm çizim katmanları (Zone/Route/Measure/Target) ve etkileşim katmanı
// (MapLasso) aynı pick/proje işlemlerini paylaşır. Not: bu uygulamadaki
// koordinat kuralı [lat, lng] iken Cesium lng-first çalışır — dönüşüm
// SADECE bu dosyadaki fonksiyonlarda yapılır.

import * as Cesium from "cesium";
import { feetToMeters } from "./units.js";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import {
  convertHeightMeters,
  ellipsoidToOperatorMslMeters,
  operatorMslToEllipsoidMeters,
} from "./verticalDatum.js";

export function latLngToCartesian([lat, lng], height = 0, heightDatum = HEIGHT_DATUM.WGS84_ELLIPSOID) {
  const ellipsoidHeight = heightDatum === HEIGHT_DATUM.WGS84_ELLIPSOID
    ? height
    : convertHeightMeters(height, heightDatum, HEIGHT_DATUM.WGS84_ELLIPSOID, lat, lng);
  return Cesium.Cartesian3.fromDegrees(lng, lat, ellipsoidHeight ?? height);
}

export function cartesianToLatLng(cartesian) {
  const carto = Cesium.Cartographic.fromCartesian(cartesian);
  return [Cesium.Math.toDegrees(carto.latitude), Cesium.Math.toDegrees(carto.longitude)];
}

export function cartesianToGeodetic(cartesian, heightDatum = HEIGHT_DATUM.WGS84_ELLIPSOID) {
  const cartographic = Cesium.Cartographic.fromCartesian(cartesian);
  const latitude = Cesium.Math.toDegrees(cartographic.latitude);
  const longitude = Cesium.Math.toDegrees(cartographic.longitude);
  const height = heightDatum === HEIGHT_DATUM.WGS84_ELLIPSOID
    ? cartographic.height
    : convertHeightMeters(
        cartographic.height,
        HEIGHT_DATUM.WGS84_ELLIPSOID,
        heightDatum,
        latitude,
        longitude,
      );
  return { latitude, longitude, height, heightDatum };
}

// scene.globe.pick is a CPU-side ray/triangle walk over every currently-
// rendered terrain tile — not free. Every layer that needs a ground
// position under the cursor (useMapInteractions.js's bottom-bar readout,
// PLUS whichever draw/ruler tool is active, PLUS GcsLayer/TargetLayer/
// PinpointCaptureLayer/DrawingEditHandlesLayer's own click handlers) calls
// pickGroundLatLng independently, each on its OWN ScreenSpaceEventHandler —
// on any raw mousemove event two or more of those can fire back to back for
// the EXACT SAME screen position, each re-running this same ray-cast from
// scratch. A very short (sub-frame) memo by exact screen position is enough
// to collapse those into one real pick — long enough to catch a same-tick
// call from a second consumer, short enough that it can never serve a
// stale position once the cursor has actually moved (the fastest consumer's
// own throttle is 50ms; this is well under that).
const GROUND_PICK_CACHE_TTL_MS = 20;
let lastGroundPick = null; // { viewer, x, y, at, result } | null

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
  const now = performance.now();
  if (lastGroundPick
    && lastGroundPick.viewer === viewer
    && lastGroundPick.x === screenPosition.x
    && lastGroundPick.y === screenPosition.y
    && now - lastGroundPick.at < GROUND_PICK_CACHE_TTL_MS) {
    return lastGroundPick.result;
  }
  const ray = viewer.camera.getPickRay(screenPosition);
  const terrainHit = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined;
  const cartesian = terrainHit ?? viewer.camera.pickEllipsoid(screenPosition, viewer.scene.globe.ellipsoid);
  const result = cartesian ? cartesianToLatLng(cartesian) : null;
  lastGroundPick = { viewer, x: screenPosition.x, y: screenPosition.y, at: now, result };
  return result;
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
    const latitude = Cesium.Math.toDegrees(carto.latitude);
    const longitude = Cesium.Math.toDegrees(carto.longitude);
    const hasRealElevation = typeof viewer.terrainProvider?.hasRealElevationAt === "function"
      ? viewer.terrainProvider.hasRealElevationAt(latitude, longitude)
      : !(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider);
    return {
      latlng: [latitude, longitude],
      elevation: hasRealElevation
        ? ellipsoidToOperatorMslMeters(carto.height, latitude, longitude)
        : null,
      elevationDatum: HEIGHT_DATUM.EGM96_MSL,
      renderHeight: carto.height,
      ellipsoidHeight: carto.height,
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
  if (viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) return null;
  if (typeof viewer.terrainProvider?.hasRealElevationAt === "function"
      && !viewer.terrainProvider.hasRealElevationAt(lat, lng)) return null;
  const carto = Cesium.Cartographic.fromDegrees(lng, lat);
  const h = viewer.scene.globe.getHeight(carto);
  return Number.isFinite(h) ? ellipsoidToOperatorMslMeters(h, lat, lng) : null;
}

export function groundRenderHeightMeters(viewer, [lat, lng]) {
  const carto = Cesium.Cartographic.fromDegrees(lng, lat);
  const height = viewer.scene.globe.getHeight(carto);
  return Number.isFinite(height) ? height : null;
}

// [lat,lng] noktasını, o an yüklü arazi karosunun GERÇEK render yüksekliğinde
// bir Cartesian3'e çevirir — Zone/Route/Measure/DrawingEditHandles'ın nokta
// entity'leri artık bunu kullanıyor, heightReference: CLAMP_TO_GROUND YERİNE
// (bkz. drawingColumbusStyle.test.js'in "keeps every live drawing and
// edit-handle owner off ground-clamped points" testi — Columbus View'da
// clamp-to-ground noktaları güvenilmez şekilde titriyordu). Arazi karosu
// henüz yüklenmediyse (groundRenderHeightMeters null) 0'a düşer — aynı `?? 0`
// yedeği pixelDistance'ın zaten kullandığıyla tutarlı.
export function groundPointPosition(viewer, [lat, lng]) {
  return latLngToCartesian([lat, lng], groundRenderHeightMeters(viewer, [lat, lng]) ?? 0);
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
  const p = worldToWindowPx(viewer, latlng, groundRenderHeightMeters(viewer, latlng) ?? 0);
  if (!p) return Infinity;
  return Math.hypot(p.x - screenPosition.x, p.y - screenPosition.y);
}

// Cesium renders WGS84 ellipsoid meters. Prefer a vehicle-reported ellipsoid
// height; otherwise convert the reported EGM96 MSL height at the aircraft's
// current coordinate. Missing telemetry or an unloaded geoid model is not a
// valid zero altitude, so the map uses loaded terrain only as a visual fallback.
//
// TEK KAYNAK: AircraftLayer.jsx billboard'ları TAM OLARAK bu yükseklikte
// render eder; MapLasso.jsx'in bounding-box/tıklama hit-test'i de AYNI
// fonksiyonu kullanmalı — aksi halde hit-test görünmez bir "zemin" (height=0)
// noktasını, ekranda GERÇEKTEN görünen (yükseltilmiş) billboard'dan farklı bir
// piksel konumunda değerlendirir; bu sapma özellikle eğik kamerada belirgindir
// ve bounding-box seçiminin kutunun içindeki uçakları kaçırmasına/kutunun
// dışındaki bir uçağı yanlışlıkla eşleştirmesine yol açar.
export function aircraftDisplayHeight(ac, viewer = null) {
  const latitude = ac?.currentCoords?.[0];
  const longitude = ac?.currentCoords?.[1];
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  const ellipsoidFeetRaw = ac?.altitudeEllipsoidFt;
  if (ellipsoidFeetRaw != null && Number.isFinite(Number(ellipsoidFeetRaw))) {
    return feetToMeters(Number(ellipsoidFeetRaw));
  }

  const mslFeetRaw = ac?.altitudeMslFt ?? ac?.altitude;
  if (mslFeetRaw != null && Number.isFinite(Number(mslFeetRaw))) {
    const mslFeet = Number(mslFeetRaw);
    const ellipsoidMeters = operatorMslToEllipsoidMeters(
      feetToMeters(mslFeet),
      latitude,
      longitude,
    );
    if (Number.isFinite(ellipsoidMeters)) return ellipsoidMeters;
  }

  return viewer ? groundRenderHeightMeters(viewer, ac.currentCoords) : null;
}

export function safeViewerCleanup(viewer, cleanup) {
  if (!viewer) return;
  if (typeof viewer.isDestroyed === "function" && viewer.isDestroyed()) return;
  cleanup();
}

export function removeCesiumEntities(viewer, entities) {
  safeViewerCleanup(viewer, () => {
    entities.forEach(entity => { if (entity) viewer.entities.remove(entity); });
  });
}

// Cesium entity id'lerindeki "tür-" önekini ayrıştırır — zone/route/measurement/
// target katmanlarının hepsi kendi entity'lerini bu kurala göre isimlendirir
// (bkz. ZoneDrawLayer/RouteDrawLayer/TargetLayer), pointer etkileşim hook'ları
// (usePointerActions/useLeftClickTool) tek bir yerden aynı sınıflandırmayı kullanır.
//
// A route/measurement's clickable footprint is actually 3+ Cesium entities
// (the visible line, an invisible wide companion line purely for a bigger hit
// target, and per-vertex point markers) — Cesium's EntityCollection requires
// every entity's `id` to be UNIQUE, so they can't all literally share
// `route-<id>`. They instead carry `route-<id>#hit` / `route-<id>#v<index>`;
// stripping anything from the first `#` onward before matching means every
// one of them still classifies back to the same drawing.
export function classifyEntityId(id) {
  if (typeof id !== "string") return null;
  const base = id.split("#")[0];
  if (base.startsWith("target-"))      return { kind: "target",      rawId: base.slice("target-".length) };
  if (base.startsWith("zone-"))        return { kind: "zone",        rawId: base.slice("zone-".length) };
  if (base.startsWith("route-"))       return { kind: "route",       rawId: base.slice("route-".length) };
  if (base.startsWith("measurement-")) return { kind: "measurement", rawId: base.slice("measurement-".length) };
  // GCS entity ids are `gcs-${gcsRecordId}`, and fleetStore's own record id
  // already carries a "gcs-" prefix (e.g. "gcs-5") — stripping exactly one
  // "gcs-" occurrence here correctly yields that same fleetStore id back.
  if (base.startsWith("gcs-"))         return { kind: "gcs",          rawId: base.slice("gcs-".length) };
  // GroundNodePickLayer.jsx's Timeline map-pick tools (taxi-graph node /
  // runway picking) — distinct prefixes from GroundInfrastructureLayer's own
  // static "ground-taxi-"/"ground-runway-" entity ids, so the two layers'
  // entities never misclassify each other.
  if (base.startsWith("pick-taxi-node-")) return { kind: "taxiNode", rawId: base.slice("pick-taxi-node-".length) };
  if (base.startsWith("pick-runway-"))    return { kind: "runway",   rawId: base.slice("pick-runway-".length) };
  return null;
}
