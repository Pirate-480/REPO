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
import { GEODESY_CONFIG, HEIGHT_DATUM } from "../config/geodesy.js";
import { MAP_CONFIG, CAMERA_CONFIG } from "../config/index.js";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

// Not every Cesium imagery/terrain provider type implements `destroy()` (the
// plain URL/quantized-mesh providers used here generally don't hold
// resources that need it), so this guards defensively rather than asserting
// its presence — used by every viewer owner (hooks/useCesiumViewer.js's
// hot-swap, components/MissionHistoryPanel.jsx's cancelled-effect cleanup)
// that replaces or discards an already-created provider.
export function destroyProvider(provider) {
  if (typeof provider?.destroy === "function" && !provider.isDestroyed?.()) {
    provider.destroy();
  }
}

// Vite `public/` dizinini site köküne aynen kopyalar — bu yüzden yol BAŞTA
// `/` OLMADAN göreli bırakılıyor: tarayıcı bunu sayfanın kendi origin'ine
// göre çözer (hem `npm run dev` hem alt-dizine deploy edilmiş bir build'de
// doğru çalışır). Gerçek karo/arazi verisi bu yollara yerleştirilmelidir:
//   public/assets/tiles/{z}/{x}/{y}.jpg   — XYZ/slippy-map raster karoları
//     (.jpg, not .png: real satellite photo tiles — see
//     scripts/mirror_global_imagery.mjs — are natively JPEG; that script
//     writes to this exact path)
//   public/assets/terrain/                — quantized-mesh (layer.json + karolar)
export const LOCAL_TILES_URL_TEMPLATE = "assets/tiles/{z}/{x}/{y}.jpg";
export const LOCAL_TILES_MANIFEST_URL = "assets/tiles/manifest.json";
export const LOCAL_TILES_COVERAGE_URL = "assets/tiles/coverage.json";
export const LOCAL_TILES_FALLBACK_MAXIMUM_LEVEL = MAP_CONFIG.localTilesFallbackMaxLevel;
export const LOCAL_TERRAIN_URL = "assets/terrain";
export const OFFLINE_GLOBAL_TERRAIN_URL = "assets/terrain-global";
export const DEFAULT_GLOBAL_TERRAIN_URL = "https://terrain.reearth.land/cesium-mesh/ellipsoid";
export const LOCAL_TERRAIN_COVERAGE = Object.freeze({
  west: 25,
  south: 35,
  east: 45,
  north: 43,
});

const MINIMUM_REGIONAL_TERRAIN_LEVEL = MAP_CONFIG.minimumRegionalTerrainLevel;
const GLOBAL_TERRAIN_URL = import.meta.env.VITE_GLOBAL_TERRAIN_URL?.trim() || DEFAULT_GLOBAL_TERRAIN_URL;
const CESIUM_ION_TOKEN = import.meta.env.VITE_CESIUM_ION_TOKEN?.trim() || null;
let localImageryManifestPromise = null;
let localTilesAvailablePromise = null;
let networkImageryAvailablePromise = null;
const GLOBAL_TERRAIN_DATUM = ({
  WGS84: HEIGHT_DATUM.WGS84_ELLIPSOID,
  WGS84_ELLIPSOID: HEIGHT_DATUM.WGS84_ELLIPSOID,
  EGM96: HEIGHT_DATUM.EGM96_MSL,
  EGM96_MSL: HEIGHT_DATUM.EGM96_MSL,
  EGM2008: HEIGHT_DATUM.EGM2008_MSL,
  EGM2008_MSL: HEIGHT_DATUM.EGM2008_MSL,
})[import.meta.env.VITE_GLOBAL_TERRAIN_HEIGHT_DATUM?.trim()?.toUpperCase()] ?? HEIGHT_DATUM.WGS84_ELLIPSOID;
const logger = createConsoleLogger("frontend", "cesium_providers");

export const TERRAIN_SOURCES = Object.freeze({
  regional: Object.freeze({
    id: "turkey-copernicus-regional",
    label: "Turkey regional quantized mesh",
    scope: "REGIONAL",
    delivery: "OFFLINE",
    coverage: LOCAL_TERRAIN_COVERAGE,
    verticalDatum: GEODESY_CONFIG.terrainSourceHeightDatum,
    realElevation: true,
    availability: "CONFIGURED",
  }),
  globalUrl: Object.freeze({
    id: "global-quantized-mesh",
    label: "Global quantized mesh",
    scope: "GLOBAL",
    delivery: "ONLINE",
    verticalDatum: GLOBAL_TERRAIN_DATUM,
    realElevation: true,
    availability: "CONFIGURED",
    attribution: "Re:Earth Terrain / Mapterhorn / EGM2008",
  }),
  offlineGlobal: Object.freeze({
    id: "offline-global-quantized-mesh",
    label: "Offline global quantized mesh",
    scope: "GLOBAL",
    delivery: "OFFLINE",
    verticalDatum: GLOBAL_TERRAIN_DATUM,
    realElevation: true,
    availability: "CONFIGURED",
  }),
  cesiumWorld: Object.freeze({
    id: "cesium-world-terrain",
    label: "Cesium World Terrain",
    scope: "GLOBAL",
    delivery: "ONLINE",
    verticalDatum: HEIGHT_DATUM.WGS84_ELLIPSOID,
    realElevation: true,
    availability: "CONFIGURED",
  }),
  unavailable: Object.freeze({
    id: "ellipsoid-unavailable",
    label: "Terrain unavailable (ellipsoid rendering only)",
    scope: "GLOBAL",
    delivery: "NONE",
    verticalDatum: null,
    realElevation: false,
    availability: "UNAVAILABLE",
  }),
});

function annotateTerrainProvider(provider, source) {
  provider.terrainSource = source;
  provider.isRealTerrain = source.realElevation;
  return provider;
}

async function loadOfflineGlobalManifest() {
  try {
    const response = await fetch(`${OFFLINE_GLOBAL_TERRAIN_URL}/layer.json`);
    if (!response.ok) return null;
    const manifest = await response.json();
    const bounds = manifest.bounds?.map(Number);
    const globalCoverage = bounds?.length === 4
      && bounds[0] <= -180 && bounds[1] <= -90
      && bounds[2] >= 180 && bounds[3] >= 90;
    if (manifest.format !== "quantized-mesh-1.0" || !globalCoverage) return null;
    return manifest;
  } catch {
    return null;
  }
}

async function endpointAvailable(rootUrl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MAP_CONFIG.terrainProbeTimeoutMs);
  try {
    const response = await fetch(`${rootUrl.replace(/\/$/, "")}/layer.json`, { signal: controller.signal });
    if (!response.ok) return false;
    const manifest = await response.json();
    return manifest.format === "quantized-mesh-1.0" && manifest.projection === "EPSG:4326";
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function createOnlineGlobalTerrainProvider() {
  if (GLOBAL_TERRAIN_URL && await endpointAvailable(GLOBAL_TERRAIN_URL)) {
    if (GLOBAL_TERRAIN_DATUM !== HEIGHT_DATUM.WGS84_ELLIPSOID) await loadVerticalDatumModels();
    const source = await Cesium.CesiumTerrainProvider.fromUrl(GLOBAL_TERRAIN_URL, {
      requestVertexNormals: false,
      requestWaterMask: false,
    });
    const terrainSource = Object.freeze({
      ...TERRAIN_SOURCES.globalUrl,
      endpoint: GLOBAL_TERRAIN_URL,
    });
    return {
      provider: new DatumTerrainProvider(source, {
        sourceDatum: GLOBAL_TERRAIN_DATUM,
        terrainSource,
      }),
      source: terrainSource,
    };
  }
  if (CESIUM_ION_TOKEN) {
    Cesium.Ion.defaultAccessToken = CESIUM_ION_TOKEN;
    const provider = await Cesium.createWorldTerrainAsync({
      requestVertexNormals: false,
      requestWaterMask: false,
    });
    return {
      provider: annotateTerrainProvider(provider, TERRAIN_SOURCES.cesiumWorld),
      source: TERRAIN_SOURCES.cesiumWorld,
    };
  }
  return {
    provider: annotateTerrainProvider(new Cesium.EllipsoidTerrainProvider(), TERRAIN_SOURCES.unavailable),
    source: TERRAIN_SOURCES.unavailable,
  };
}

async function buildOfflineGlobalTerrain(offlineManifest) {
  if (GLOBAL_TERRAIN_DATUM !== HEIGHT_DATUM.WGS84_ELLIPSOID) await loadVerticalDatumModels();
  const source = await Cesium.CesiumTerrainProvider.fromUrl(OFFLINE_GLOBAL_TERRAIN_URL, {
    requestVertexNormals: false,
    requestWaterMask: false,
  });
  const offlineSource = Object.freeze({
    ...TERRAIN_SOURCES.offlineGlobal,
    version: offlineManifest.version ?? null,
    minzoom: offlineManifest.minzoom ?? null,
    maxzoom: offlineManifest.maxzoom ?? null,
    bounds: offlineManifest.bounds,
    mirroredFrom: offlineManifest.mirroredFrom ?? null,
  });
  const offlineProvider = new DatumTerrainProvider(source, {
    sourceDatum: GLOBAL_TERRAIN_DATUM,
    terrainSource: offlineSource,
  });
  offlineProvider.sampleFallbackLevels = [Number(offlineManifest.maxzoom)];
  return { provider: offlineProvider, source: offlineSource };
}

// `mode` lets the operator override the automatic probe chain from the HUD
// map-mode control (see hudConfig.js MAP_MODE / MapWindow.jsx bottom bar):
// "offline" never calls the external terrain endpoint or Cesium Ion (only the
// bundled offline mirror or the honest "unavailable" ellipsoid state);
// "online" skips preferring the offline mirror and requires the external
// endpoint, falling back to the honest unavailable state (never silently
// substituting local data the operator didn't ask for) if unreachable;
// "auto" (default) keeps the original best-available hybrid behavior.
async function createGlobalTerrainProvider(mode = "auto") {
  if (mode === "offline") {
    const offlineManifest = await loadOfflineGlobalManifest();
    if (!offlineManifest) {
      return {
        provider: annotateTerrainProvider(new Cesium.EllipsoidTerrainProvider(), TERRAIN_SOURCES.unavailable),
        source: TERRAIN_SOURCES.unavailable,
      };
    }
    return buildOfflineGlobalTerrain(offlineManifest);
  }

  if (mode === "online") {
    return createOnlineGlobalTerrainProvider();
  }

  const [offlineManifest, online] = await Promise.all([
    loadOfflineGlobalManifest(),
    createOnlineGlobalTerrainProvider(),
  ]);
  if (!offlineManifest) return online;

  const { provider: offlineProvider, source: offlineSource } = await buildOfflineGlobalTerrain(offlineManifest);

  if (!online.source.realElevation) {
    return { provider: offlineProvider, source: offlineSource };
  }

  const hybridSource = Object.freeze({
    id: "hybrid-global-quantized-mesh",
    label: `Offline global L0-${offlineManifest.maxzoom} + online detail`,
    scope: "GLOBAL",
    delivery: "HYBRID",
    verticalDatum: GLOBAL_TERRAIN_DATUM,
    realElevation: true,
    availability: "CONFIGURED",
    offline: offlineSource,
    online: online.source,
  });
  return {
    provider: new FallbackTerrainProvider(offlineProvider, online.provider, {
      maximumPrimaryLevel: Number(offlineManifest.maxzoom),
      terrainTier: "offline-global-base-with-online-detail",
      regionalSource: offlineSource,
      globalSource: hybridSource,
    }),
    source: hybridSource,
  };
}

// Yerel karo sunucusundan okuyan senkron bir ImageryProvider — Cesium Ion'a
// veya Google'a hiçbir istek atmaz. UrlTemplateImageryProvider'ın kendisi
// zaten senkron kurulur (ağ isteği ilk karo talep edildiğinde başlar), bu
// yüzden async/await gerektirmez — mevcut Google-tabanlı kurulumla (bkz.
// services/config.js) birebir aynı çağrı şekli, sadece farklı bir url.
function clampZoomLevel(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(0, Math.min(30, Math.round(numeric)));
}

function normalizeLocalImageryManifest(manifest) {
  const rawMaximumLevel = manifest?.maxZoom
    ?? manifest?.maxzoom
    ?? manifest?.maximumLevel
    ?? manifest?.maximum_level;
  const maximumLevel = clampZoomLevel(rawMaximumLevel, Number.NaN);
  const tileCount = Number(manifest?.tileCount ?? manifest?.tile_count ?? 1);
  if (!Number.isFinite(maximumLevel) || maximumLevel < 0 || tileCount <= 0) return null;

  const minimumLevel = Math.min(
    maximumLevel,
    clampZoomLevel(manifest?.minZoom ?? manifest?.minzoom ?? manifest?.minimumLevel ?? 0, 0),
  );
  const tileFormat = typeof manifest?.tileFormat === "string" ? manifest.tileFormat.trim() : "";
  const urlTemplate = typeof manifest?.tileTemplate === "string" && manifest.tileTemplate.trim()
    ? manifest.tileTemplate.trim()
    : tileFormat
      ? `assets/tiles/${tileFormat.replace(/^\/+/, "")}`
      : LOCAL_TILES_URL_TEMPLATE;
  const attribution = typeof manifest?.attribution === "string" && manifest.attribution.trim()
    ? manifest.attribution.trim()
    : "Yerel Harita Verisi (offline)";
  const bounds = Array.isArray(manifest?.bounds) ? manifest.bounds.map(Number) : null;
  const rectangle = bounds?.length === 4 && bounds.every(Number.isFinite)
    ? Cesium.Rectangle.fromDegrees(
      Math.max(-180, bounds[0]),
      Math.max(-85.05112878, bounds[1]),
      Math.min(180, bounds[2]),
      Math.min(85.05112878, bounds[3]),
    )
    : undefined;

  return Object.freeze({
    urlTemplate,
    minimumLevel,
    maximumLevel,
    attribution,
    rectangle,
  });
}

async function fetchLocalImageryManifest(url) {
  try {
    const response = await fetch(url, { cache: "force-cache" });
    if (!response.ok) return null;
    const manifest = await response.json();
    return normalizeLocalImageryManifest(manifest);
  } catch {
    return null;
  }
}

async function loadLocalImageryManifest() {
  if (!localImageryManifestPromise) {
    localImageryManifestPromise = (async () => (
      await fetchLocalImageryManifest(LOCAL_TILES_COVERAGE_URL)
      ?? await fetchLocalImageryManifest(LOCAL_TILES_MANIFEST_URL)
    ))();
  }
  return localImageryManifestPromise;
}

function imageryPrewarmConfig(urlTemplate, minimumLevel = 0, maximumLevel = LOCAL_TILES_FALLBACK_MAXIMUM_LEVEL) {
  return Object.freeze({
    urlTemplate,
    minimumLevel,
    maximumLevel,
  });
}

export function createLocalImageryProvider(manifest = null) {
  const options = {
    url: manifest?.urlTemplate ?? LOCAL_TILES_URL_TEMPLATE,
    maximumLevel: manifest?.maximumLevel ?? LOCAL_TILES_FALLBACK_MAXIMUM_LEVEL,
    credit: manifest?.attribution ?? "Yerel Harita Verisi (offline)",
  };
  if (manifest?.minimumLevel > 0) options.minimumLevel = manifest.minimumLevel;
  if (manifest?.rectangle) options.rectangle = manifest.rectangle;
  return new Cesium.UrlTemplateImageryProvider(options);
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
  if (!localTilesAvailablePromise) {
    localTilesAvailablePromise = (async () => {
      try {
        const res = await fetch(LOCAL_TILES_URL_TEMPLATE.replace("{z}", "0").replace("{x}", "0").replace("{y}", "0"), {
          cache: "force-cache",
        });
        if (!res.ok) return false;
        const contentType = res.headers.get("content-type") || "";
        return contentType.startsWith("image/");
      } catch {
        return false;
      }
    })();
  }
  return localTilesAvailablePromise;
}

// Ağ erişimi gerçekten var mı — tek bir uydu karosunu (localTilesAvailable
// ile AYNI probe deseni: content-type de görüntü mü diye ayrıca doğrulanır,
// salt res.ok yeterli değil) kısa bir zaman aşımıyla dener. AbortController
// olmadan fetch, çevrimdışı bir ağda onlarca saniye asılı kalabilir — bu da
// haritanın "hiçbir zaman kaybolmasın" garantisini geciktirirdi.
const NETWORK_PROBE_TIMEOUT_MS = MAP_CONFIG.imageryProbeTimeoutMs;
async function networkImageryAvailable() {
  if (!networkImageryAvailablePromise) {
    networkImageryAvailablePromise = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), NETWORK_PROBE_TIMEOUT_MS);
      try {
        const res = await fetch(satelliteProbeUrl(), { signal: controller.signal, cache: "force-cache" });
        if (!res.ok) return false;
        const contentType = res.headers.get("content-type") || "";
        return contentType.startsWith("image/");
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    })();
  }
  return networkImageryAvailablePromise;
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
// `mode` mirrors createGlobalTerrainProvider's operator override: "offline"
// never probes the network (skips straight from local tiles to the bundled
// NaturalEarthII fallback, so forcing this mode guarantees zero calls to
// Google and is the only mode where hiding map attribution is legitimate —
// see requiresImageryAttribution below and hooks/useCesiumViewer.js's
// credit-visibility effect); "online"
// skips the local-tile-first preference and requires the network satellite
// source, reporting a distinct "online-unavailable" tier (rather than
// silently reusing local tiles) if it can't be reached; "auto" (default)
// keeps the original local -> online -> bundled probe chain.
export async function createImageryProvider(mode = "auto") {
  if (mode !== "online") {
    const manifest = await loadLocalImageryManifest();
    if (manifest) {
      return {
        provider: createLocalImageryProvider(manifest),
        tier: "local",
        prewarm: imageryPrewarmConfig(manifest.urlTemplate, manifest.minimumLevel, manifest.maximumLevel),
      };
    }
    if (await localTilesAvailable()) {
      return {
        provider: createLocalImageryProvider(),
        tier: "local",
        prewarm: imageryPrewarmConfig(LOCAL_TILES_URL_TEMPLATE),
      };
    }
  }
  if (mode !== "offline") {
    if (await networkImageryAvailable()) {
      logger.warning(
        "imagery.local_tiles_unavailable",
        "Local map tiles were not found; online satellite imagery will be used.",
        {
          requestedMode: mode,
          localTemplate: LOCAL_TILES_URL_TEMPLATE,
          fallbackTemplate: SATELLITE_TILE_URL_TEMPLATE,
          offlineInstallPath: "public/assets/tiles",
        },
      );
      return {
        provider: new Cesium.UrlTemplateImageryProvider({ url: SATELLITE_TILE_URL_TEMPLATE, maximumLevel: MAP_CONFIG.onlineImageryMaxLevel }),
        tier: "online",
        prewarm: imageryPrewarmConfig(SATELLITE_TILE_URL_TEMPLATE, 0, MAP_CONFIG.onlineImageryMaxLevel),
      };
    }
    if (mode === "online") {
      logger.warning(
        "imagery.online_source_unavailable",
        "Online imagery was requested, but no satellite source is reachable; the bundled offline basemap will be used.",
        {
          requestedMode: mode,
          onlineTemplate: SATELLITE_TILE_URL_TEMPLATE,
          fallbackTier: "online-unavailable",
        },
      );
      return { provider: await createBundledOfflineImageryProvider(), tier: "online-unavailable", prewarm: null };
    }
  }
  logger.warning(
    "imagery.all_primary_sources_unavailable",
    "Neither local map tiles nor online imagery are available; Cesium NaturalEarthII imagery will be used.",
    {
      requestedMode: mode,
      localTemplate: LOCAL_TILES_URL_TEMPLATE,
      onlineTemplate: SATELLITE_TILE_URL_TEMPLATE,
      fallbackTier: "bundled-offline",
      offlineInstallPath: "public/assets/tiles",
    },
  );
  return { provider: await createBundledOfflineImageryProvider(), tier: "bundled-offline", prewarm: null };
}

// Attribution requirement is a property of which licensed dataset is
// actually on screen, NOT of whether fetching it happened to need a network
// request. "local" (locally mirrored EOX Sentinel-2, see
// createLocalImageryProvider above) is served with zero network calls but
// its own public/assets/tiles/coverage.json states "Attribution required"
// and already carries that string as the provider's Cesium `credit`; hiding
// the credit container for that tier suppressed a legitimately-required
// attribution. "online" (Google) also requires it. "online-unavailable" and
// "bundled-offline" both resolve to Cesium's own bundled NaturalEarthII
// (createBundledOfflineImageryProvider) and carry no separate licensed-data
// attribution obligation from this application.
export function requiresImageryAttribution(imageryTier) {
  return imageryTier === "online" || imageryTier === "local";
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
async function createRegionalTerrainProvider(globalTerrain) {
  try {
    const source = await Cesium.CesiumTerrainProvider.fromUrl(LOCAL_TERRAIN_URL, {
      requestVertexNormals: false,
    });
    await loadVerticalDatumModels();
    const regional = new DatumTerrainProvider(source, {
      coverage: LOCAL_TERRAIN_COVERAGE,
      sourceDatum: GEODESY_CONFIG.terrainSourceHeightDatum,
      terrainSource: TERRAIN_SOURCES.regional,
    });
    return new FallbackTerrainProvider(regional, globalTerrain.provider, {
      coverage: LOCAL_TERRAIN_COVERAGE,
      minimumPrimaryLevel: MINIMUM_REGIONAL_TERRAIN_LEVEL,
      terrainTier: globalTerrain.source.realElevation
        ? "regional-with-global-real-terrain"
        : "regional-only-global-unavailable",
      regionalSource: TERRAIN_SOURCES.regional,
      globalSource: globalTerrain.source,
    });
  } catch (err) {
    logger.warning(
      "terrain.regional_source_unavailable",
      "The regional terrain source is unavailable; the configured global terrain provider will be used.",
      {
        regionalTerrainUrl: LOCAL_TERRAIN_URL,
        globalTerrainSource: globalTerrain.source?.id ?? "unavailable",
        error: err,
      },
    );
    return null;
  }
}

// `preferRegional` mirrors the HUD CFG "terrain global or regional"
// operator preference (see config/hudConfig.js's preferRegionalTerrain):
// false skips probing/composing the regional (Turkey) quantized mesh
// entirely, even where it's configured and reachable, and uses the global
// terrain everywhere — the operator's explicit choice, not a fallback, so it
// reports the same "regional unavailable" source shape createRegionalTerrainProvider's
// own failure path already uses (see below) rather than inventing a
// separate status the "TERRAIN:" HUD badge (MapWindow.jsx) wouldn't recognize.
export async function createTerrainProvider(mode = "auto", { preferRegional = true } = {}) {
  let globalTerrain;
  try {
    globalTerrain = await createGlobalTerrainProvider(mode);
  } catch (error) {
    logger.error(
      "terrain.global_source_unavailable",
      "The configured global terrain source could not be loaded; global elevation data is unavailable.",
      {
        requestedMode: mode,
        globalTerrainUrl: GLOBAL_TERRAIN_URL,
        offlineGlobalTerrainUrl: OFFLINE_GLOBAL_TERRAIN_URL,
        cesiumIonConfigured: Boolean(CESIUM_ION_TOKEN),
        error,
      },
    );
    globalTerrain = {
      provider: annotateTerrainProvider(new Cesium.EllipsoidTerrainProvider(), TERRAIN_SOURCES.unavailable),
      source: TERRAIN_SOURCES.unavailable,
    };
  }

  const regional = preferRegional ? await createRegionalTerrainProvider(globalTerrain) : null;
  if (regional) {
    return {
      provider: regional,
      source: {
        tier: regional.terrainTier,
        regional: TERRAIN_SOURCES.regional,
        global: globalTerrain.source,
      },
    };
  }
  return {
    provider: globalTerrain.provider,
    source: {
      tier: globalTerrain.source.realElevation ? "global-real-terrain" : "terrain-unavailable",
      regional: { ...TERRAIN_SOURCES.regional, availability: "UNAVAILABLE" },
      global: globalTerrain.source,
    },
  };
}

export async function createLocalTerrainProvider() {
  return (await createTerrainProvider()).provider;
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
  ctrl.minimumZoomDistance = CAMERA_CONFIG.minimumZoomDistanceMeters; // metre — zeminin içine girecek kadar yakınlaşmayı engeller
  // Columbus View's projected map plane is finite — without a ceiling here,
  // zooming out kept going past its edge into empty black space (see
  // config/index.js CAMERA_CONFIG.maximumZoomDistanceMeters).
  ctrl.maximumZoomDistance = CAMERA_CONFIG.maximumZoomDistanceMeters;
  viewer.scene.globe.depthTestAgainstTerrain = true; // arazi arkasında kalan noktalar/karolar gizlenir
}
