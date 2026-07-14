// hooks/useCesiumViewer.js
// Cesium.Viewer'ın tüm yaşam döngüsünü (kurulum, kamera, geofence entity'leri,
// konteyner boyutu değişince resize, unmount'ta destroy) MapWindow'dan izole
// eder — MapWindow sadece bir mount noktası (mapDivRef) verir, hazır bir
// viewer instance'ı alır.

import { useEffect, useState } from "react";
import * as Cesium from "cesium";
import { ATATURK_COORDS, GEOFENCE_BOUNDS, GEOFENCE_BOUNDS_ADANA } from "../services/TelemetryData.js";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";
import {
  createImageryProvider, createLocalTerrainProvider, applyTerrainAwareCameraSettings,
} from "../engine/cesiumProviders.js";
import { useCameraTiltControl } from "./useCameraTiltControl.js";

function isFiniteBounds(b) {
  return b &&
    Number.isFinite(b.west) && Number.isFinite(b.south) &&
    Number.isFinite(b.east) && Number.isFinite(b.north) &&
    b.west < b.east && b.south < b.north;
}

function isFiniteCartesian(c) {
  return c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z);
}

function addGeofenceEntities(viewer, b) {
  if (!isFiniteBounds(b)) return [];
  const color = Cesium.Color.fromCssColorString("#ff3b55");
  const rectangle = Cesium.Rectangle.fromDegrees(b.west, b.south, b.east, b.north);
  const positions = [
    latLngToCartesian([b.south, b.west]), latLngToCartesian([b.south, b.east]),
    latLngToCartesian([b.north, b.east]), latLngToCartesian([b.north, b.west]),
    latLngToCartesian([b.south, b.west]),
  ];
  if (!positions.every(isFiniteCartesian)) return [];

  const fill = viewer.entities.add({
    rectangle: {
      coordinates: rectangle,
      height: 0,
      material: color.withAlpha(0.03),
    },
  });
  const outline = viewer.entities.add({
    polyline: {
      positions,
      width: 1.5,
      material: new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.5), dashLength: 12 }),
    },
  });
  return [fill, outline];
}

export function useCesiumViewer(mapDivRef) {
  const [viewer, setViewer] = useState(null);

  useEffect(() => {
    // Hava-boşluklu (offline) dağıtım: Cesium Ion'a hiçbir erişim
    // token'ı/isteği yok — tüm harita/arazi verisi projenin kendi yerel
    // sunucusundan (bkz. engine/cesiumProviders.js) geliyor.
    let cancelled = false;
    let geofenceRaf = null;
    let geofenceEntities = [];

    const v = new Cesium.Viewer(mapDivRef.current, {
      baseLayer: false,
      // Viewer senkron kurulur ama gerçek arazi (quantized-mesh) yüklemesi
      // asenkron (CesiumTerrainProvider.fromUrl) — bu yüzden burada geçici
      // olarak düz zemin kullanılır, aşağıda hazır olunca hot-swap edilir.
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      requestRenderMode: false, // uçaklar sürekli hareket ediyor, sahne asla idle değil
      animation: false, timeline: false, baseLayerPicker: false, geocoder: false,
      homeButton: false, sceneModePicker: false, navigationHelpButton: false,
      fullscreenButton: false, infoBox: false, selectionIndicator: false,
    });

    // Yerel karo seti henüz yoksa harita tamamen boş kalmasın diye (bkz.
    // engine/cesiumProviders.js) imagery provider seçimi de asenkron/probe'lu.
    createImageryProvider().then((imageryProvider) => {
      if (cancelled) return;
      v.imageryLayers.addImageryProvider(imageryProvider);
    });

    // Gerçek arazi verisi hazır olunca (yerel quantized-mesh sunucusundan)
    // viewer'a takılır — hazır değilse/erişilemezse createLocalTerrainProvider
    // zaten düz zemine düşüyor, burada sadece unmount sonrası atama yapılmasın
    // diye `cancelled` kontrol ediliyor.
    createLocalTerrainProvider().then((terrainProvider) => {
      if (cancelled) return;
      v.terrainProvider = terrainProvider;
      geofenceRaf = requestAnimationFrame(() => {
        if (cancelled || v.isDestroyed()) return;
        geofenceEntities = [
          ...addGeofenceEntities(v, GEOFENCE_BOUNDS),
          ...addGeofenceEntities(v, GEOFENCE_BOUNDS_ADANA),
        ];
        v.scene.requestRender();
      });
    });

    v.scene.globe.baseColor = Cesium.Color.fromCssColorString("#080b10");
    v.scene.skyAtmosphere.show = false;
    v.scene.fog.enabled = false;
    // Gerçek DEM yüksekliği çoğu yerde göreceli olarak küçük (onlarca/yüzlerce
    // metre) — kamera birkaç km yükseklikteyken bu fark hemen hemen fark
    // edilmez. Dikey abartma (verticalExaggeration), arazi geometrisini olduğu
    // gibi tutup sadece GÖRSEL yüksekliği ölçeklendirir, böylece yatay/alçak
    // açıyla bakıldığında dağlar ufukta belirgin şekilde yükselir.
    v.scene.verticalExaggeration = 1;
    // Işıklandırma olmadan arazi sadece düz doku ile kaplanır — tepe/vadi
    // gölgelenmesi olmaz ve alçak açıda dağ silueti algılamak zorlaşır.
    v.scene.globe.enableLighting = true;
    // ÖNEMLİ: enableLighting=true varsayılan olarak Cesium.SunLight kullanır —
    // yani GERÇEK güneş konumuna göre aydınlatır. Kamera Dünya'yı uzaktan
    // görecek kadar uzaklaşınca bu, gezegenin "gece" yarısını TAMAMEN SİYAH
    // gösterir (skyAtmosphere kapalı olduğundan yumuşatma da yok) — bir C2
    // operasyon haritasında haritanın yarısının rastgele bir gerçek-zamanlı
    // güneş konumuna göre kararması istenmiyor ("dünyanın yarısı yok" gibi
    // görünen şikayetin kök nedeni buydu, VERİ eksikliği DEĞİLDİ). Sabit
    // yönlü bir ışık kaynağına geçmek, tepe/vadi gölgelendirmesini (relief
    // shading) HER YERDE korurken gece/gündüz terminatörünü tamamen ortadan
    // kaldırır — ışık artık gerçek saate/güneşe değil, sabit bir yöne bağlı.
    v.scene.light = new Cesium.DirectionalLight({
      direction: Cesium.Cartesian3.normalize(new Cesium.Cartesian3(1, -0.4, -0.6), new Cesium.Cartesian3()),
    });
    v.cesiumWidget.creditContainer.style.display = "none"; // orijinal Leaflet sürümünde de attributionControl={false} idi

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
    v.camera.lookAt(
      Cesium.Cartesian3.fromDegrees(ATATURK_COORDS[1], ATATURK_COORDS[0], 0),
      new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-70), 6000)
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
      cancelled = true;
      if (geofenceRaf != null) cancelAnimationFrame(geofenceRaf);
      geofenceEntities.forEach(e => v.entities.remove(e));
      v.destroy();
      setViewer(null);
    };
  }, []);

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

  return viewer;
}
