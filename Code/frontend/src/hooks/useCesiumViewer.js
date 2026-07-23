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
} from "../engine/cesiumProviders.js";
import {
  wrapTerrainProviderWithRegionFilter, wrapImageryProviderWithRegionFilter,
} from "../engine/regionFilteredProviders.js";
import { prewarmImageryTilesForCamera } from "../engine/imageryPrefetch.js";
import { useCameraTiltControl } from "./useCameraTiltControl.js";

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
    // Tuned for a ~16GB RAM / 4GB VRAM target device. Imagery textures
    // dominate per-tile VRAM here (terrain geometry stays lean — vertex
    // normals and the water mask are both disabled in cesiumProviders.js);
    // a 256x256 tile decoded to RGBA plus mipmaps runs roughly 300-400KB
    // resident. This is the ONE cache in the app that's genuinely VRAM- (not
    // RAM-) bound, unlike every CPU-heap cache below — pushed to 6000 tiles
    // (~2.2-2.4GB) on operator request, deliberately as far as this specific
    // 4GB card should go: that leaves ~1.6GB for the OS compositor + WebGL
    // context baseline, already a thinner margin than typical. Going further
    // risks texture-eviction thrashing or a GPU context loss (TDR) under load
    // — the actual FAILURE MODE past this point is worse than a cache miss
    // (a dropped/reset WebGL context, not just a slower fetch), so this is
    // the ceiling, not a number to keep raising. If stutter or a context-loss
    // ever shows up, dial THIS ONE back first — check chrome://gpu and Task
    // Manager's dedicated-GPU-memory column against the real budget.
    v.scene.globe.tileCacheSize = Math.max(v.scene.globe.tileCacheSize ?? 100, 6000);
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
    ctrl.enableTranslate = false;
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
    // FROM the target instead, so ATATURK_COORDS stays framed in view.
    const initialView = GEODESY_CONFIG.initialView;
    v.camera.lookAt(
      Cesium.Cartesian3.fromDegrees(initialView.longitude, initialView.latitude, 0),
      new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-70), initialView.rangeMeters)
    );
    // KRİTİK: camera.lookAt() sadece BİR KERELİK bir çerçeveleme değil — kamerayı
    // KALICI olarak bu hedefe göreli özel bir `camera.transform` moduna sokar.
    // Bu transform sıfırlanmadan bırakılırsa: (1) Cesium'un varsayılan tekerlek-
    // zoom'u bu göreli çerçeveye göre hesaplanır ve enableCollisionDetection/
    // minimumZoomDistance ile etkileşime girip kamerayı geçersiz bir konuma
    // sıkıştırıp haritayı kaybettirebilir; (2) MapLasso.jsx'in elle
    // `camera.position += delta` yapan pan matematiği DÜNYA çerçevesinde bir
    // delta varsayıyor — ama transform kimlik değilse `camera.position` artık
    // dünya koordinatı DEĞİL, o özel çerçeveye görelidir, bu yüzden pan sadece
    // belli bir eksende/açıda "akıyormuş" gibi yanlış davranır. Çözüm: lookAt
    // ile hesaplanan konum/yönü DÜNYA çerçevesine "gömüp" transform'u hemen
    // kimliğe (Identity) sıfırlamak — Cesium'un kendi dokümante ettiği desen.
    v.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

    setViewer(v);

    return () => {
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
      if (cancelled) return;
      viewer.imageryLayers.removeAll();
      viewer.imageryLayers.addImageryProvider(wrapImageryProviderWithRegionFilter(provider, getRegionFilter));
      setMapSource(s => ({ ...s, imagery: tier }));
      setImageryPrewarm(prewarm ?? null);
      viewer.scene.requestRender();
    });

    createTerrainProvider(mapMode, { preferRegional: preferRegionalTerrain }).then(({ provider: terrainProvider, source }) => {
      if (cancelled) return;
      viewer.terrainProvider = wrapTerrainProviderWithRegionFilter(terrainProvider, getRegionFilter);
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
