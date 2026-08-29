// hooks/useCesiumViewer.js
// Cesium.Viewer'ın tüm yaşam döngüsünü (kurulum, kamera,
// konteyner boyutu değişince resize, unmount'ta destroy) MapWindow'dan izole
// eder — MapWindow sadece bir mount noktası (mapDivRef) verir, hazır bir
// viewer instance'ı alır.

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { GEODESY_CONFIG } from "../config/geodesy.js";
import {
  createImageryProvider, createTerrainProvider, applyTerrainAwareCameraSettings,
  requiresImageryAttribution, destroyProvider,
} from "../engine/cesiumProviders.js";
import {
  wrapTerrainProviderWithRegionFilter, wrapImageryProviderWithRegionFilter,
} from "../engine/regionFilteredProviders.js";
import {
  clearImageryPrewarmCache,
  prewarmImageryTilesForCamera,
} from "../engine/imageryPrefetch.js";
import { clearTerrainSampler } from "../engine/terrainSampling.js";
import { safeViewerCleanup } from "../engine/cesiumInteraction.js";
import { useCameraTiltControl } from "./useCameraTiltControl.js";
import { FRONTEND_MEMORY_LIMITS } from "../config/memoryLimits.js";
import { MAP_CONFIG } from "../config/index.js";
import {
  COLUMBUS_SCENE_MODE, columbusMapProjection,
  applyColumbusTranslateController, logColumbusDiagnostics,
} from "../engine/cesiumViewerOptions.js";
import { initialColumbusView, enforceWorldPanBounds } from "../engine/cesiumCamera.js";
import { detectGpuCapabilities } from "../engine/gpuCapabilities.js";

export const GLOBE_TILE_CACHE_SIZE = FRONTEND_MEMORY_LIMITS.globeTileCache;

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
  // Detected once, lazily, on first render — see engine/gpuCapabilities.js.
  // Cesium's own rendering is ALREADY GPU-accelerated whenever a GPU is
  // available (there's no separate CPU-rendering mode to opt into); this is
  // how the operator finds out if the browser silently fell back to a
  // software rasterizer instead (surfaced in the bottom bar, MapWindow.jsx).
  const [gpuCapabilities] = useState(() => detectGpuCapabilities());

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
      // Viewer senkron kurulur ama gerçek arazi (quantized-mesh) yüklemesi
      // asenkron (CesiumTerrainProvider.fromUrl) — bu yüzden burada geçici
      // olarak düz zemin kullanılır, imagery/terrain effect'i hazır olunca
      // hot-swap eder.
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      // Columbus View (2.5D) is the ONLY supported scene for this map — see
      // docs/COLUMBUS_VIEW_2_5D_TRANSITION_PLAN.md. sceneMode/mapProjection
      // are a fixed construction-time contract, not a runtime-selectable
      // option; there is no scene picker, morph action, or SCENE3D branch
      // anywhere in this application. mapProjection is shared with the
      // replay viewer (components/MissionHistoryPanel.jsx) via
      // engine/cesiumViewerOptions.js so the two can never diverge.
      sceneMode: COLUMBUS_SCENE_MODE,
      mapProjection: columbusMapProjection(),
      requestRenderMode: false, // uçaklar sürekli hareket ediyor, sahne asla idle değil
      animation: false, timeline: false, baseLayerPicker: false, geocoder: false,
      homeButton: false, sceneModePicker: false, navigationHelpButton: false,
      fullscreenButton: false, infoBox: false, selectionIndicator: false,
    });

    v.scene.globe.baseColor = Cesium.Color.fromCssColorString("#080b10");
    // At the measured 300-400KB decoded/GPU footprint per tile, the default
    // 800-tile capacity targets roughly 240-320MB. The validated config helper
    // prevents a build override from restoring the former multi-GB envelope.
    v.scene.globe.tileCacheSize = GLOBE_TILE_CACHE_SIZE;
    v.scene.globe.preloadAncestors = true;
    v.scene.globe.preloadSiblings = true;
    v.scene.skyAtmosphere.show = false;
    v.scene.fog.enabled = false;
    // Gerçek DEM yüksekliği çoğu yerde göreceli olarak küçük (onlarca/yüzlerce
    // metre) — kamera birkaç km yükseklikteyken bu fark hemen hemen fark
    // edilmez. Dikey abartma (verticalExaggeration), arazi geometrisini olduğu
    // gibi tutup sadece GÖRSEL yüksekliği ölçeklendirir, böylece yatay/alçak
    // açıyla bakıldığında dağlar ufukta belirgin şekilde yükselir.
    v.scene.verticalExaggeration = 1;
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
    ctrl.enableLook = false;
    // Middle-drag pan uses Cesium's own native Columbus translation instead
    // of application rotation math — see engine/cesiumViewerOptions.js and
    // hooks/usePointerActions.js (which only classifies the gesture on the
    // same raw events; it no longer moves the camera itself).
    applyColumbusTranslateController(v);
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

    // Kamera zeminin/arazinin altına giremesin, zoom odak noktası gerçek
    // arazi yüzeyine sabitlensin — bkz. engine/cesiumProviders.js. Düz
    // zeminde (EllipsoidTerrainProvider) varsayılan zoom her zaman irtifa=0
    // hedefliyordu; gerçek arazi yüklendiğinde Cesium'un kendi zoom mantığı
    // otomatik olarak arazi yüksekliğine göre hesaplar, burada sadece
    // "zeminin altına/içine giremesin" garantisi eklenir.
    applyTerrainAwareCameraSettings(v);

    // Çizim araçlarının kendi çift-tık-ile-bitir mantığıyla çakışmasın diye
    // Cesium'un varsayılan "çift tıkla → entity'ye zoom" davranışı kapatılır.
    v.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

    // camera.setView({destination, orientation}) places the EYE at that exact
    // lng/lat/height and THEN tilts — with a -45° pitch that puts the ground
    // point directly below the eye (where ATATURK_COORDS/the aircraft are)
    // far outside the frustum's vertical FOV, off the bottom of the screen.
    // lookAt is the correct primitive for "keep this point centered while
    // orbiting at a given heading/pitch/range" — it derives the eye position
    // FROM the target instead, so ATATURK_COORDS stays framed in view. See
    // engine/cesiumCamera.js#initialColumbusView for the shared
    // lookAt+lookAtTransform(IDENTITY) pattern (KRİTİK: lookAt alone leaves
    // the camera permanently in a target-relative transform — every
    // world-frame consumer downstream, from Cesium's own wheel-zoom to any
    // manual camera.position math, assumes IDENTITY).
    const initialView = GEODESY_CONFIG.initialView;
    initialColumbusView(v, {
      latitude: initialView.latitude,
      longitude: initialView.longitude,
      rangeMeters: initialView.rangeMeters,
      pitch: Cesium.Math.toRadians(-70),
    });

    setViewer(v);

    return () => {
      clearTerrainSampler(v);
      clearImageryPrewarmCache();
      v.destroy();
      setViewer(null);
    };
  }, []);

  // World pan bounds — stops the camera's ground target from panning past
  // the edge of Columbus View's finite, non-wrapping map plane (see
  // engine/cesiumCamera.js#enforceWorldPanBounds and config/index.js's
  // worldPanMin/MaxLongitude/LatitudeDeg comment). postRender (every frame)
  // rather than camera.changed — changed only fires past Cesium's own
  // internal percentage-changed threshold, too coarse to hold a firm
  // boundary during a slow drag right at the edge. The check itself is a
  // handful of comparisons (a no-op on every frame within bounds, the
  // overwhelming common case), matching the same per-frame-check pattern
  // already used by CesiumLabelOverlay.jsx.
  useEffect(() => {
    if (!viewer) return undefined;
    const update = () => enforceWorldPanBounds(viewer);
    viewer.scene.postRender.addEventListener(update);
    return () => safeViewerCleanup(viewer, () => viewer.scene.postRender.removeEventListener(update));
  }, [viewer]);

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
      const delay = immediate ? 0 : Math.max(0, MAP_CONFIG.imageryPrewarmDebounceMs - (now - lastRun));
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

  // Attribution must stay visible whenever a licensed source is actually
  // being displayed — see engine/cesiumProviders.js#requiresImageryAttribution
  // for why that is NOT the same test as "requires a network request" (the
  // locally mirrored EOX tiles need attribution despite zero network calls).
  useEffect(() => {
    if (!viewer) return;
    const requiresTerrainAttribution = mapSource.terrain?.global?.delivery === "ONLINE"
      || mapSource.terrain?.global?.delivery === "HYBRID";
    viewer.cesiumWidget.creditContainer.style.display =
      (requiresImageryAttribution(mapSource.imagery) || requiresTerrainAttribution) ? "block" : "none";
  }, [viewer, mapSource.imagery, mapSource.terrain]);

  // Dev-only sanity check that the Columbus-only contract actually held —
  // see engine/cesiumViewerOptions.js. No-ops (and logs nothing) outside
  // development builds.
  useEffect(() => {
    logColumbusDiagnostics(viewer, mapSource);
  }, [viewer, mapSource]);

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

  return { viewer, mapSource, gpuCapabilities };
}
