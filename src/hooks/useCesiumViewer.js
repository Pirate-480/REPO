// hooks/useCesiumViewer.js
// Cesium.Viewer'ın tüm yaşam döngüsünü (kurulum, kamera, geofence entity'leri,
// konteyner boyutu değişince resize, unmount'ta destroy) MapWindow'dan izole
// eder — MapWindow sadece bir mount noktası (mapDivRef) verir, hazır bir
// viewer instance'ı alır.

import { useEffect, useState } from "react";
import * as Cesium from "cesium";
import { ATATURK_COORDS, GEOFENCE_BOUNDS, GEOFENCE_BOUNDS_ADANA } from "../services/TelemetryData.js";
import { SATELLITE_TILE_URL_TEMPLATE } from "../services/config.js";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";

function addGeofenceEntities(viewer, b) {
  const color = Cesium.Color.fromCssColorString("#ff3b55");
  const fill = viewer.entities.add({
    rectangle: {
      coordinates: Cesium.Rectangle.fromDegrees(b.west, b.south, b.east, b.north),
      height: 0,
      material: color.withAlpha(0.03),
    },
  });
  const outline = viewer.entities.add({
    polyline: {
      positions: [
        latLngToCartesian([b.south, b.west]), latLngToCartesian([b.south, b.east]),
        latLngToCartesian([b.north, b.east]), latLngToCartesian([b.north, b.west]),
        latLngToCartesian([b.south, b.west]),
      ],
      width: 1.5,
      material: new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.5), dashLength: 12 }),
    },
  });
  return [fill, outline];
}

export function useCesiumViewer(mapDivRef) {
  const [viewer, setViewer] = useState(null);

  useEffect(() => {
    Cesium.Ion.defaultAccessToken = import.meta.env.VITE_CESIUM_ION_TOKEN;

    const v = new Cesium.Viewer(mapDivRef.current, {
      baseLayer: false,
      terrainProvider: new Cesium.EllipsoidTerrainProvider(), // düz zemin — her tilt açısında güvenilir pick/pan
      requestRenderMode: false, // uçaklar sürekli hareket ediyor, sahne asla idle değil
      animation: false, timeline: false, baseLayerPicker: false, geocoder: false,
      homeButton: false, sceneModePicker: false, navigationHelpButton: false,
      fullscreenButton: false, infoBox: false, selectionIndicator: false,
    });

    v.imageryLayers.addImageryProvider(
      new Cesium.UrlTemplateImageryProvider({ url: SATELLITE_TILE_URL_TEMPLATE, maximumLevel: 20 })
    );

    v.scene.globe.baseColor = Cesium.Color.fromCssColorString("#080b10");
    v.scene.skyAtmosphere.show = false;
    v.scene.fog.enabled = false;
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
      new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-45), 6000)
    );

    const geofenceEntities = [
      ...addGeofenceEntities(v, GEOFENCE_BOUNDS),
      ...addGeofenceEntities(v, GEOFENCE_BOUNDS_ADANA),
    ];

    setViewer(v);

    return () => {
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

  return viewer;
}
