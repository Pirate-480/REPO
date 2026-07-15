// engine/cesiumProviders.js
// Yerel/offline (hava-boşluklu) harita ve arazi sağlayıcıları — Cesium Ion'a
// veya herhangi bir internet kaynağına (Google/ArcGIS vb.) hiçbir bağımlılığı
// olmayan bir kurulum. Karo/arazi verisi projenin kendi statik dosya
// sunucusundan (Vite'ta `public/`, build sonrası `dist/` kökü) servis edilir.
//
// Bu modül SAF (Cesium.Viewer instance'ından bağımsız) provider fabrikaları
// içerir — React'tan da bağımsızdır, tıpkı store/drawingStore.js ve
// services/TelemetrySocket.js'teki "closure/factory" deseni gibi.

import * as Cesium from "cesium";
import { DatumTerrainProvider } from "./datumTerrainProvider.js";
import { FallbackTerrainProvider } from "./fallbackTerrainProvider.js";
import { loadVerticalDatumModels } from "./verticalDatum.js";
import { SATELLITE_TILE_URL_TEMPLATE } from "../services/config.js";

// Vite `public/` dizinini site köküne aynen kopyalar — bu yüzden yol BAŞTA
// `/` OLMADAN göreli bırakılıyor: tarayıcı bunu sayfanın kendi origin'ine
// göre çözer (hem `npm run dev` hem alt-dizine deploy edilmiş bir build'de
// doğru çalışır). Gerçek karo/arazi verisi bu yollara yerleştirilmelidir:
//   public/assets/tiles/{z}/{x}/{y}.png   — XYZ/slippy-map raster karoları
//   public/assets/terrain/                — quantized-mesh (layer.json + karolar)
export const LOCAL_TILES_URL_TEMPLATE = "assets/tiles/{z}/{x}/{y}.png";
export const LOCAL_TERRAIN_URL = "assets/terrain";
export const LOCAL_TERRAIN_COVERAGE = Object.freeze({
  west: 25,
  south: 35,
  east: 45,
  north: 43,
});

const MINIMUM_REGIONAL_TERRAIN_LEVEL = 4;

// Yerel karo sunucusundan okuyan senkron bir ImageryProvider — Cesium Ion'a
// veya Google'a hiçbir istek atmaz. UrlTemplateImageryProvider'ın kendisi
// zaten senkron kurulur (ağ isteği ilk karo talep edildiğinde başlar), bu
// yüzden async/await gerektirmez — mevcut Google-tabanlı kurulumla (bkz.
// services/config.js) birebir aynı çağrı şekli, sadece farklı bir url.
export function createLocalImageryProvider() {
  return new Cesium.UrlTemplateImageryProvider({
    url: LOCAL_TILES_URL_TEMPLATE,
    maximumLevel: 20,
    credit: "Yerel Harita Verisi (offline)",
  });
}

// WebMercatorTilingScheme'in (UrlTemplateImageryProvider'ın varsayılanı) 0.
// seviyesinde TEK bir karo vardır (x=0,y=0) — bu yüzden o tek dosyanın varlığı,
// tüm yerel karo setinin kurulup kurulmadığının ucuz ve güvenilir bir probe'u.
//
// ÖNEMLİ: sadece res.ok kontrolü YETERSİZ — Vite'ın geliştirme sunucusu (ve
// SPA-fallback yapılandırılmış birçok statik host) eşleşmeyen bir yol için
// gerçek bir 404 yerine 200 OK + index.html döndürür. Bu yüzden yanıtın
// GERÇEKTEN bir görüntü olup olmadığı content-type üzerinden de doğrulanır.
async function localTilesAvailable() {
  try {
    const res = await fetch(LOCAL_TILES_URL_TEMPLATE.replace("{z}", "0").replace("{x}", "0").replace("{y}", "0"));
    if (!res.ok) return false;
    const contentType = res.headers.get("content-type") || "";
    return contentType.startsWith("image/");
  } catch {
    return false;
  }
}

// Ağ erişimi gerçekten var mı — tek bir uydu karosunu (localTilesAvailable
// ile AYNI probe deseni: content-type de görüntü mü diye ayrıca doğrulanır,
// salt res.ok yeterli değil) kısa bir zaman aşımıyla dener. AbortController
// olmadan fetch, çevrimdışı bir ağda onlarca saniye asılı kalabilir — bu da
// haritanın "hiçbir zaman kaybolmasın" garantisini geciktirirdi.
const NETWORK_PROBE_TIMEOUT_MS = 2500;
async function networkImageryAvailable() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NETWORK_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(satelliteProbeUrl(), { signal: controller.signal });
    if (!res.ok) return false;
    const contentType = res.headers.get("content-type") || "";
    return contentType.startsWith("image/");
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
function satelliteProbeUrl() {
  return SATELLITE_TILE_URL_TEMPLATE.replace("{z}", "0").replace("{x}", "0").replace("{y}", "0");
}

// Cesium paketinin İÇİNDE gelen (npm bağımlılığıyla birlikte kurulur, hiçbir
// ek indirme/veri seti gerektirmez) düşük çözünürlüklü dünya görüntüsü —
// hem yerel karo seti YOK hem ağ erişimi YOK olduğunda son çare olarak
// kullanılır, böylece harita hava-boşluklu bir ortamda bile asla tamamen
// boş/siyah kalmaz (bkz. eksikler.md #7 — "harita offline çalışabilir mi").
// Gerçek offline sadakat (yüksek çözünürlüklü karo/arazi verisi) için hâlâ
// public/assets/tiles ve public/assets/terrain doldurulmalı — bkz. docs/offline-map.md.
async function createBundledOfflineImageryProvider() {
  return Cesium.TileMapServiceImageryProvider.fromUrl(
    Cesium.buildModuleUrl("Assets/Textures/NaturalEarthII"),
    { credit: "Cesium NaturalEarthII (bundled, offline)" }
  );
}

// Yerel karo seti henüz `public/assets/tiles` altına yerleştirilmemişse harita
// tamamen boş/siyah kalırdı — bu, "önce offline'a geç, gerçek veriyi sonra
// ekle" iş akışını kırar. Bu yüzden imagery provider seçimi ÜÇ kademeli bir
// PROBE zincirine sahip: (1) yerel karolar varsa onlar kullanılır (en yüksek
// kalite, tam offline); (2) yoksa ama ağ erişimi VARSA çevrimiçi uydu
// görüntüsüne (bkz. services/config.js) geçici olarak düşülür; (3) NE yerel
// karo NE ağ erişimi varsa (hava-boşluklu + veri seti kurulmamış) Cesium'un
// paket-içi NaturalEarthII görüntüsüne düşülür — harita hiçbir koşulda
// tamamen kaybolmaz, sadece hangi kaynağın aktif olduğu konsola yazılır.
// Dönüş değeri artık {provider, tier} — tier, useCesiumViewer.js aracılığıyla
// alt bilgi çubuğunda "hangi görüntü kaynağı aktif" göstergesine (bkz.
// MapWindow.jsx'in MAP SRC rozeti) beslenir; operatör hava-boşluklu bir
// ortamda GERÇEK uydu görüntüsüne mi yoksa düşük çözünürlüklü paket-içi
// yedeğe mi baktığını her zaman bilebilsin diye (bkz. docs/offline-map.md).
export async function createImageryProvider() {
  if (await localTilesAvailable()) {
    return { provider: createLocalImageryProvider(), tier: "local" };
  }
  if (await networkImageryAvailable()) {
    console.warn(
      `Local map tiles were not found ("${LOCAL_TILES_URL_TEMPLATE}"); using online satellite imagery. ` +
      "For offline or air-gapped deployments, place a real tile set under public/assets/tiles."
    );
    return {
      provider: new Cesium.UrlTemplateImageryProvider({ url: SATELLITE_TILE_URL_TEMPLATE, maximumLevel: 20 }),
      tier: "online",
    };
  }
  console.warn(
    "Neither local map tiles nor network imagery are available; using Cesium's low-resolution " +
    "NaturalEarthII imagery offline. For full fidelity, place a real tile set under " +
    "public/assets/tiles (see docs/offline-map.md)."
  );
  return { provider: await createBundledOfflineImageryProvider(), tier: "bundled-offline" };
}

// Quantized-mesh formatındaki yerel arazi sunucusuna bağlanır. `fromUrl`,
// eski `new CesiumTerrainProvider() + readyPromise` deseninin yerini alan
// güncel (Cesium 1.104+) asenkron fabrika API'sidir — kullanıcının notunda
// belirttiği "güncel sürümdeki karşılığı" budur.
//
// Yerel arazi sunucusu henüz kurulmamışsa/erişilemezse (örn. geliştirme
// ortamında `public/assets/terrain/` boşsa) SESSİZCE düz zemine
// (EllipsoidTerrainProvider) düşer — uygulama çökmek yerine eski (düz)
// davranışına geri döner, sadece bir konsol uyarısı bırakır.
export async function createLocalTerrainProvider() {
  try {
    const source = await Cesium.CesiumTerrainProvider.fromUrl(LOCAL_TERRAIN_URL, {
      requestVertexNormals: false,
    });
    await loadVerticalDatumModels();
    const regional = new DatumTerrainProvider(source, { coverage: LOCAL_TERRAIN_COVERAGE });
    const globalFallback = new Cesium.EllipsoidTerrainProvider({ tilingScheme: source.tilingScheme });
    return new FallbackTerrainProvider(regional, globalFallback, {
      coverage: LOCAL_TERRAIN_COVERAGE,
      minimumPrimaryLevel: MINIMUM_REGIONAL_TERRAIN_LEVEL,
    });
  } catch (err) {
    console.warn(
      `Yerel arazi sunucusuna ulaşılamadı ("${LOCAL_TERRAIN_URL}") — düz zemine (EllipsoidTerrainProvider) düşülüyor. ` +
      "Gerçek irtifa/kamera-odak davranışı için quantized-mesh arazi verisini bu yola yerleştirin.",
      err
    );
    return new Cesium.EllipsoidTerrainProvider();
  }
}

// Kameranın yer yüzeyinin (gerçek arazinin) altına girmesini engeller ve
// zoom/oklüzyon davranışını arazi yüksekliğine göre sabitler. Düz zeminde
// (EllipsoidTerrainProvider) varsayılan zoom her zaman irtifa=0 hedefliyordu;
// gerçek bir TerrainProvider yüklendiğinde Cesium'un kendi ScreenSpaceCameraController'ı
// zoom hedefini otomatik olarak arazi yüksekliğine göre hesaplar — burada
// yapılan ek ayarlar SADECE "kamera zeminin altına/içine giremesin" ve
// "arazi arkasındaki nesneler gizlensin" garantisini ekler.
export function applyTerrainAwareCameraSettings(viewer) {
  const ctrl = viewer.scene.screenSpaceCameraController;
  ctrl.enableCollisionDetection = true; // kamera zeminin altına inemez
  ctrl.minimumZoomDistance = 50; // metre — zeminin içine girecek kadar yakınlaşmayı engeller
  viewer.scene.globe.depthTestAgainstTerrain = true; // arazi arkasında kalan noktalar/karolar gizlenir
}
