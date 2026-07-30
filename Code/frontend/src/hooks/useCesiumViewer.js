// hooks/useCesiumViewer.js
// Cesium.Viewer'ın tüm yaşam döngüsünü (kurulum, kamera,
// konteyner boyutu değişince resize, unmount'ta destroy) MapWindow'dan izole
// eder — MapWindow sadece bir mount noktası (mapDivRef) verir, hazır bir
// viewer instance'ı alır.

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { GEODESY_CONFIG } from "../config/geodesy.js";
import {
  createImageryProvider, createTerrainProvider,
} from "../engine/cesiumProviders.js";
import {
  wrapTerrainProviderWithRegionFilter, wrapImageryProviderWithRegionFilter,
} from "../engine/regionFilteredProviders.js";
import {
  clearImageryPrewarmCache,
  prewarmImageryTilesForCamera,
} from "../engine/imageryPrefetch.js";
import { clearTerrainSampler } from "../engine/terrainSampling.js";
import { setInitialColumbusView } from "../engine/columbusCamera.js";
import { useCameraTiltControl } from "./useCameraTiltControl.js";

const GLOBE_TILE_CACHE_SIZE = 800;

function destroyProvider(provider) {
  if (typeof provider?.destroy === "function" && !provider.isDestroyed?.()) {
    provider.destroy();
  }
}

// `terrainRegionFilter`/`customAreasById`/`zoomCeiling` are read live (via a
// ref, not a dependency of the provider-creation effect below) so toggling
// them just changes what the ALREADY-INSTALLED provider reports per tile —
// no re-running the async local/online/offline probe chain or swapping the
// viewer's terrainProvider/imageryLayers on every tweak. `preferRegionalTerrain`
// is different in kind (it decides which SOURCE to probe/compose at all, not
// a per-tile check on an already-composed provider) so it's a real dependency
// of that effect, same as mapMode.
export function useCesiumViewer(
  mapDivRef, mapMode = "auto", terrainRegionFilter = null, customAreasById = null,
  zoomCeiling = null, preferRegionalTerrain = true,
) {
  const [viewer, setViewer] = useState(null);
  // "local" | "online" | "online-unavailable" | "bundled-offline" — which
  // imagery tier actually loaded (see engine/cesiumProviders.js's probe
  // chain), and whether real local terrain loaded vs the flat-ellipsoid
  // fallback — surfaced in the bottom bar (MapWindow.jsx) so the operator
  // always knows whether they're looking at real satellite imagery or a
  // degraded offline fallback, instead of that only being visible in the
  // browser console.
  const [mapSource, setMapSource] = useState({ imagery: null, terrain: null });
  const [imageryPrewarm, setImageryPrewarm] = useState(null);

  const regionFilterRef = useRef({ filterConfig: terrainRegionFilter, customAreasById, zoomCeiling });
  useEffect(() => {
    regionFilterRef.current = { filterConfig: terrainRegionFilter, customAreasById, zoomCeiling };
  }, [terrainRegionFilter, customAreasById, zoomCeiling]);
  const getRegionFilter = useRef(() => regionFilterRef.current).current;

  useEffect(() => {
    // Hava-boşluklu (offline) dağıtım: Cesium Ion'a hiçbir erişim
    // token'ı/isteği yok — tüm harita/arazi verisi projenin kendi yerel
    // sunucusundan (bkz. engine/cesiumProviders.js) geliyor.
    const v = new Cesium.Viewer(mapDivRef.current, {
      baseLayer: false,
      sceneMode: Cesium.SceneMode.COLUMBUS_VIEW,
      mapProjection: new Cesium.GeographicProjection(),
      // Viewer senkron kurulur ama gerçek arazi (quantized-mesh) yüklemesi
      // asenkron (CesiumTerrainProvider.fromUrl) — bu yüzden burada geçici
      // olarak düz zemin kullanılır, imagery/terrain effect'i hazır olunca
      // hot-swap eder.
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      requestRenderMode: false, // uçaklar sürekli hareket ediyor, sahne asla idle değil
      animation: false, timeline: false, baseLayerPicker: false, geocoder: false,
      homeButton: false, sceneModePicker: false, navigationHelpButton: false,
      fullscreenButton: false, infoBox: false, selectionIndicator: false,
    });

    v.scene.globe.baseColor = Cesium.Color.fromCssColorString("#080b10");
    // A decoded 256px imagery tile plus mipmaps is roughly 300-400KB. Keep
    // the globe near 240-320MB instead of the former 6000-tile, 2GB+ target
    // that could force WebGL context loss on a 4GB adapter.
    v.scene.globe.tileCacheSize = GLOBE_TILE_CACHE_SIZE;
    v.scene.globe.preloadAncestors = true;
    v.scene.globe.preloadSiblings = true;
    v.scene.skyAtmosphere.show = false;
    v.scene.fog.enabled = false;
    // Keep the operational 2.5D map uniformly readable across time zones.
    // Terrain geometry remains active; only the simulated day/night shading
    // is disabled so half the globe never becomes operationally unreadable.
    v.scene.globe.enableLighting = false;
    v.scene.highDynamicRange = false;
    // Starts hidden; the credit-visibility effect below shows it again as
    // soon as the resolved imagery/terrain tier actually requires licensed
    // attribution (Google satellite and/or the online global terrain source),
    // so it never displays for tiles this deployment isn't using and never
    // silently omits attribution for ones it is.
    v.cesiumWidget.creditContainer.style.display = "none";

    // Kamera her zaman NORMAL/DRAW modundan bağımsız aynı davranmalı — bu
    // yüzden sol/sağ/orta tık bağlamaları burada, bir kere ve kalıcı olarak
    // devre dışı bırakılıyor (MapLasso kendi ScreenSpaceEventHandler'ını
    // sadece NORMAL modda kurar, ama varsayılan kamera kontrolcüsü aksi halde
    // her zaman aktif kalır ve sol-sürükle-döndür ile çakışırdı).
    const ctrl = v.scene.screenSpaceCameraController;
    ctrl.enableRotate = false;
    ctrl.enableTilt = false;
    // Native Columbus translation keeps the 2.5D screen anchor stable at wide scales.
    ctrl.enableTranslate = true;
    ctrl.translateEventTypes = [Cesium.CameraEventType.MIDDLE_DRAG];
    ctrl.inertiaTranslate = 0;
    ctrl.enableLook = false;
    ctrl.zoomEventTypes = [Cesium.CameraEventType.WHEEL, Cesium.CameraEventType.PINCH];
    // Cesium'un varsayılan tekerlek-zoom momentumu (inertiaZoom=0.8) her
    // tekerlek "tık"ından sonra kamerayı bir süre KENDİLİĞİNDEN kaymaya devam
    // ettirir (sönümlü animasyon). Sıradan bir fare tekerleği düz/sürekli
    // değil AYRIK tıklar halinde olay ürettiğinden, bir sonraki tık genelde
    // önceki tıkın momentumu DAHA SÖNMEDEN gelir — üst üste binen iki zoom
    // animasyonu kamerayı "titreterek" (sıçra-dur-sıçra) ilerletir. Momentumu
    // sıfırlamak her tekerlek olayının kendi zoom adımını ANINDA ve TAM
    // uygulamasını sağlar, çakışan animasyon kalmaz.
    ctrl.inertiaZoom = 0;
    ctrl.minimumZoomDistance = 50;
    ctrl.maximumZoomDistance = 12_000_000;


    // Çizim araçlarının kendi çift-tık-ile-bitir mantığıyla çakışmasın diye
    // Cesium'un varsayılan "çift tıkla → entity'ye zoom" davranışı kapatılır.
    v.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

    const initialView = GEODESY_CONFIG.initialView;
    setInitialColumbusView(v, initialView);
    setViewer(v);

    return () => {
      clearTerrainSampler(v);
      clearImageryPrewarmCache();
      v.destroy();
      setViewer(null);
    };
  }, []);

  // Loads imagery + terrain once the viewer exists, and reloads both whenever
  // the operator changes the HUD online/offline map-mode control — swapping
  // the imagery layer / terrain provider on the existing viewer instead of
  // recreating it, so camera position and entities are undisturbed. Mirrors
  // the original mount-time load; `cancelled` guards against a stale
  // in-flight probe (e.g. rapid mode toggling, or unmount) overwriting a
  // newer one's result.
  useEffect(() => {
    if (!viewer) return;
    let cancelled = false;

    createImageryProvider(mapMode).then(({ provider, tier, prewarm }) => {
      if (cancelled) {
        destroyProvider(provider);
        return;
      }
      clearImageryPrewarmCache();
      viewer.imageryLayers.removeAll(true);
      viewer.imageryLayers.addImageryProvider(wrapImageryProviderWithRegionFilter(provider, getRegionFilter));
      setMapSource(s => ({ ...s, imagery: tier }));
      setImageryPrewarm(prewarm ?? null);
      viewer.scene.requestRender();
    });

    createTerrainProvider(mapMode, { preferRegional: preferRegionalTerrain }).then(({ provider: terrainProvider, source }) => {
      if (cancelled) {
        destroyProvider(terrainProvider);
        return;
      }
      clearTerrainSampler(viewer);
      const previousTerrainProvider = viewer.terrainProvider;
      viewer.terrainProvider = wrapTerrainProviderWithRegionFilter(terrainProvider, getRegionFilter);
      destroyProvider(previousTerrainProvider);
      setMapSource(s => ({ ...s, terrain: source }));
      viewer.scene.requestRender();
    });

    return () => { cancelled = true; };
  }, [viewer, mapMode, preferRegionalTerrain]);

  useEffect(() => {
    if (!viewer || !imageryPrewarm) return undefined;

    let timer = null;
    let lastRun = 0;
    const queuePrewarm = (immediate = false) => {
      if (timer) clearTimeout(timer);
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const delay = immediate ? 0 : Math.max(0, 180 - (now - lastRun));
      timer = setTimeout(() => {
        timer = null;
        lastRun = typeof performance !== "undefined" ? performance.now() : Date.now();
        prewarmImageryTilesForCamera(viewer, imageryPrewarm);
      }, delay);
    };
    const onCameraChanged = () => queuePrewarm(false);
    const onCameraSettled = () => queuePrewarm(true);

    queuePrewarm(true);
    viewer.camera.changed.addEventListener(onCameraChanged);
    viewer.camera.moveEnd.addEventListener(onCameraSettled);
    return () => {
      if (timer) clearTimeout(timer);
      viewer.camera.changed.removeEventListener(onCameraChanged);
      viewer.camera.moveEnd.removeEventListener(onCameraSettled);
    };
  }, [viewer, imageryPrewarm]);

  // Attribution must stay visible whenever a licensed online source is
  // actually being displayed (Google satellite imagery and/or the
  // Mapterhorn/EGM2008/OSM-attributed online global terrain) and can only be
  // hidden once neither is in use (fully offline/bundled tiles + terrain) —
  // see engine/cesiumProviders.js TERRAIN_SOURCES and the map-mode control.
  useEffect(() => {
    if (!viewer) return;
    const usesOnlineImagery = mapSource.imagery === "online";
    const usesOnlineTerrain = mapSource.terrain?.global?.delivery === "ONLINE"
      || mapSource.terrain?.global?.delivery === "HYBRID";
    viewer.cesiumWidget.creditContainer.style.display = (usesOnlineImagery || usesOnlineTerrain) ? "block" : "none";
  }, [viewer, mapSource.imagery, mapSource.terrain]);

  // ── Kapsayıcı boyutu CSS ile değişince (mini-PIP, komut çubuğu açılışı)
  // Cesium bunu kendiliğinden fark etmez — Leaflet'teki invalidateSize()'ın
  // karşılığı olarak ResizeObserver + viewer.resize().
  useEffect(() => {
    if (!viewer || !mapDivRef.current) return;
    const ro = new ResizeObserver(() => viewer.resize());
    ro.observe(mapDivRef.current);
    return () => ro.disconnect();
  }, [viewer, mapDivRef]);

  useCameraTiltControl(viewer);

  return { viewer, mapSource };
}
