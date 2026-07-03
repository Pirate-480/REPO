// components/MapWindow.jsx — GCS v4.0 (Cesium 2.5D)
// İnce orkestratör: simülasyon motoru (useSimulationEngine), seçim (useSelection)
// ve UI panellerini besleyen throttled snapshot (useThrottledSnapshot) hook'larını
// birleştirir. Tick döngüsü, çarpışma tespiti, marker render'ı ve fare yönetimi
// kendi modüllerinde (engine/, hooks/, AircraftLayer, MapLasso) yaşıyor.
//
// Harita motoru CesiumJS — tilted 2.5D görünüm için düz (flat ellipsoid)
// zemin üzerinde eğik kamera kullanılıyor (bkz. MapLasso.jsx'teki özel
// sağ-tık pan / sol-tık seçim mantığı, react-leaflet'ten CesiumJS'e taşındı).
import { useState, useRef, useEffect } from "react";
import * as Cesium from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";

import { ATATURK_COORDS, GEOFENCE_BOUNDS, GEOFENCE_BOUNDS_ADANA } from "../services/TelemetryData.js";
import { SATELLITE_TILE_URL_TEMPLATE } from "../services/config.js";
import { getTargetIconCanvas } from "../engine/iconCache.js";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";
import { useSimulationEngine } from "../hooks/useSimulationEngine.js";
import { useTelemetrySocket } from "../hooks/useTelemetrySocket.js";
import { useSelection } from "../hooks/useSelection.js";
import { useThrottledSnapshot } from "../hooks/useThrottledSnapshot.js";
import { useDrawingStore } from "../hooks/useDrawingStore.js";
import { useMapInteractions } from "../hooks/useMapInteractions.js";

import FormationBar   from "./FormationBar.jsx";
import SidePanel      from "./SidePanel.jsx";
import CameraFeed     from "./CameraFeed.jsx";
import BlackboxReport from "./BlackboxReport.jsx";
import AircraftLayer  from "./AircraftLayer.jsx";
import MapLasso       from "./MapLasso.jsx";
import ZoneDrawLayer  from "./ZoneDrawLayer.jsx";
import RouteDrawLayer from "./RouteDrawLayer.jsx";
import TargetLayer    from "./TargetLayer.jsx";
import TargetDetailsPanel from "./TargetDetailsPanel.jsx";
import RouteDetailsPanel from "./RouteDetailsPanel.jsx";
import ZoneDetailsPanel from "./ZoneDetailsPanel.jsx";
import MeasureLayer   from "./MeasureLayer.jsx";
import MarkerLayer    from "./MarkerLayer.jsx";
import MapCommandPanel from "./MapCommandPanel.jsx";
import SwarmSummary   from "./SwarmSummary.jsx";
import ExpanderPanel  from "./ExpanderPanel.jsx";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";

const AIRCRAFT_COUNT_OPTIONS = [25, 50, 100, 150, 200, 250, 300, 500];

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

export default function MapWindow() {
  const [aircraftCount, setAircraftCount] = useState(25);
  // SIM: yerel simülasyon motoru (Math.random() tabanlı) | WS: canlı WebSocket telemetrisi.
  // Her iki hook da her zaman instantiate edilir (React hook'ları koşullu çağrılamaz);
  // pasif olan `active=false` ile tick/bağlantı maliyetini sıfırlar (bkz. useSimulationEngine
  // ve useTelemetrySocket'in `active` parametresi).
  const [dataSource, setDataSource] = useState("SIM"); // "SIM" | "WS"
  const drawingStore = useDrawingStore();
  const simEngine = useSimulationEngine(aircraftCount, drawingStore.drawingsRef, dataSource === "SIM");
  const wsEngine  = useTelemetrySocket(aircraftCount, dataSource === "WS");
  const engine    = dataSource === "SIM" ? simEngine : wsEngine;
  const selection = useSelection(engine.acRef);
  const { acs, missions } = useThrottledSnapshot(engine, selection, 200);
  const zones        = drawingStore.drawings.filter(d => d.type === "zone");
  const routes        = drawingStore.drawings.filter(d => d.type === "route");
  const targets       = drawingStore.drawings.filter(d => d.type === "target");
  const measurements  = drawingStore.drawings.filter(d => d.type === "measurement");
  const markers        = drawingStore.drawings.filter(d => d.type === "marker");

  const [targetCoord, setTargetCoord] = useState(null);
  const [clock,       setClock]       = useState(new Date());
  const [formation,   setFormation]   = useState("FREE");
  const [showReport,  setShowReport]  = useState(false);
  const [blackboxLog, setBlackboxLog] = useState(null);
  const [gcsClass,    setGcsClass]    = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // MAP | CAMERA — hangisi büyük (ana alan), hangisi köşede küçük
  const [mainView, setMainView] = useState("MAP");
  // NORMAL | DRAW_ZONE | DRAW_ROUTE | DRAW_TARGET | DRAW_MEASURE
  const [interactionMode,  setInteractionMode]  = useState("NORMAL");
  const [measureMode, setMeasureMode] = useState("LINEAR"); // LINEAR | AREA | CIRCLE
  const [editingTargetId, setEditingTargetId] = useState(null);
  const [editingZoneId, setEditingZoneId] = useState(null);
  const [editingRouteId, setEditingRouteId] = useState(null);
  const [expanderOpen, setExpanderOpen] = useState(false);

  const formationRef = useRef("FREE");
  formationRef.current = formation;

  // ── Cesium viewer kurulumu — mount'ta bir kere ────────────
  const mapDivRef = useRef(null);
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
  }, [viewer]);

  // ── Harita etkileşim ref'leri (MapLasso) + orta çift-tık/ölçüm menüsü state'i —
  // bkz. hooks/useMapInteractions.js
  const {
    mouseCoord,
    onTargetRef, onBoxSelectRef, onAircraftClickRef,
    onSelectTargetRef, onSelectZoneRef, onSelectRouteRef,
    onMeasurementContextRef, onCancelToolRef, onOpenContextMenuRef,
    contextMenu, setContextMenu,
    measureContextMenu, setMeasureContextMenu,
  } = useMapInteractions({
    viewer, engine, selection, formationRef,
    setInteractionMode, setEditingTargetId, setEditingZoneId, setEditingRouteId,
    setTargetCoord,
  });

  // ── SidePanel'deki "Seç" araç ikonu — gerçek bir AÇIK/KAPALI araç: "Seç"
  // kapalıyken sol tık haritayı kaydırır (pan), yalnızca bu buton basılıyken
  // sol tıkla seçim/bounding-box aktif olur (bkz. MapLasso.jsx mode prop'u).
  // Diğer çizim araçlarıyla (toggleZoneDraw vb.) AYNI toggle deseni — mevcut
  // seçimi silmez, sadece haritanın hangi sol-tık davranışını kullanacağını değiştirir.
  const toggleSelectTool = () => setInteractionMode(m => m === "SELECT" ? "NORMAL" : "SELECT");

  const handleFormationChange = (mode) => setFormation(mode);

  const handleRTB = () => {
    if (selection.selectedRef.current.size === 0) return;
    engine.sendRTB(selection.selectedRef.current);
    selection.clearSelection();
  };

  const handleDisbandSwarm = () => {
    if (selection.selectedRef.current.size === 0) return;
    engine.disbandSwarm(selection.selectedRef.current);
    selection.clearSelection();
  };

  // ── Yasak bölge çizimi ────────────────────────────────────
  const toggleZoneDraw = () => setInteractionMode(m => m === "DRAW_ZONE" ? "NORMAL" : "DRAW_ZONE");
  const handleZoneFinish = (points) => {
    if (points && points.length >= 3) {
      drawingStore.add("zone", points, { color: "#ff3b55", name: "", icon: "🚫", hatch: false });
    }
    setInteractionMode("NORMAL");
  };
  const handleZoneCancel = () => setInteractionMode("NORMAL");
  const handleZoneSave = (id, patch) => drawingStore.update(id, patch);
  const handleZoneDelete = (id) => drawingStore.remove(id);
  const editingZone = editingZoneId ? drawingStore.drawings.find(d => d.id === editingZoneId) ?? null : null;

  // ── Serbest çizim rota ────────────────────────────────────
  const toggleRouteDraw = () => setInteractionMode(m => m === "DRAW_ROUTE" ? "NORMAL" : "DRAW_ROUTE");
  const handleRouteFinish = (waypoints) => {
    // Kalıcılık ve filoya gönderim birbirinden bağımsız: seçim boşken çizilen
    // bir rota da kaydedilir (daha sonra atanmak üzere), atanan rotanın
    // tersine çevrilmesi o an uçan uçaklara yeniden komut GÖNDERMEZ.
    if (waypoints && waypoints.length >= 2) {
      drawingStore.add("route", waypoints, { name: "", altitudesM: waypoints.map(() => 0) });
    }
    if (selection.selectedRef.current.size > 0) {
      engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current);
      selection.clearSelection();
    }
    setInteractionMode("NORMAL");
  };
  const handleRouteCancel = () => setInteractionMode("NORMAL");
  const handleRouteSave = (id, patch) => drawingStore.update(id, patch);
  // Kayıtlı/düzenlenen bir rotayı (RouteDetailsPanel — ters çevrilmiş veya
  // waypoint'leri elle değiştirilmiş hâliyle) seçili İHA'lara GÖNDERİR.
  // Kaydetme (drawingStore.update) sadece kalıcılığı sağlıyordu, uçan
  // filoya hiçbir komut basmıyordu — bu, "seçtiğim uçaklar o rotada
  // gidebilmeli" isteğini karşılayan eksik parçaydı.
  const handleRouteSendToSelection = (waypoints) => {
    if (selection.selectedRef.current.size === 0 || !waypoints || waypoints.length < 2) return;
    engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current);
    selection.clearSelection();
  };
  const handleRouteDelete = (id) => drawingStore.remove(id);
  const editingRoute = editingRouteId ? drawingStore.drawings.find(d => d.id === editingRouteId) ?? null : null;

  // ── Hedef aracı ─────────────────────────────────────────
  const toggleTargetDraw = () => setInteractionMode(m => m === "DRAW_TARGET" ? "NORMAL" : "DRAW_TARGET");
  const handleTargetMapClick = (latlng) => {
    const preset = TARGET_IMPORTANCE_LEVELS[0];
    const id = drawingStore.add("target", latlng, { name: "", color: preset.color, importance: preset.id, altitude: 0 });
    setInteractionMode("NORMAL");
    setEditingTargetId(id);
  };
  const handleTargetCancel = () => setInteractionMode("NORMAL");
  const handleTargetSave = (id, patch) => drawingStore.update(id, patch);
  const handleTargetDelete = (id) => drawingStore.remove(id);
  const editingTarget = editingTargetId ? drawingStore.drawings.find(d => d.id === editingTargetId) ?? null : null;

  // ── Cetvel (ölçüm) aracı ──────────────────────────────────
  const toggleMeasureDraw = (mode) => {
    if (interactionMode === "DRAW_MEASURE" && measureMode === mode) {
      setInteractionMode("NORMAL");
    } else {
      setMeasureMode(mode);
      setInteractionMode("DRAW_MEASURE");
    }
  };
  const handleMeasureFinish = (kind, coordinates, properties) => {
    drawingStore.add("measurement", coordinates, { kind, ...properties });
    setInteractionMode("NORMAL");
  };
  const handleMeasureCancel = () => setInteractionMode("NORMAL");

  // ── Yer işaretleri ────────────────────────────────────────
  const handleRemoveMarker = (id) => drawingStore.remove(id);

  const handleAircraftCountChange = (count) => {
    setAircraftCount(count);
    engine.resetFleet(count);
    selection.clearSelection();
    setTargetCoord(null);
    setShowReport(false);
    handleFormationChange("FREE");
  };

  const handleDataSourceChange = (next) => {
    if (next === dataSource) return;
    setDataSource(next);
    selection.clearSelection();
    setTargetCoord(null);
    setShowReport(false);
    handleFormationChange("FREE");
    // simEngine/wsEngine kendi `active` geçişiyle zaten sıfırlanır (WS bağlanır,
    // SIM'in interval'i durur) — burada ayrıca resetFleet çağırmaya gerek yok.
  };

  useEffect(() => {
    const clockTimer = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(clockTimer);
  }, []);

  const selCount    = selection.selectedIds.size;
  const movingCount = acs.filter(a => a.moving).length;
  const rtbCount    = acs.filter(a => a.rtb).length;
  const alertCount  = acs.filter(a => a.geofenceAlert || a.collisionAlert).length;
  const singleAc    = selCount === 1 ? acs.find(a => a.selected) : null;

  const openReport = () => {
    const bb = engine.blackboxRef.current;
    setBlackboxLog({
      startTime: bb.startTime,
      records:   bb.records,
      alerts:    bb.alerts,
      aircraftSummary: Object.values(bb.aircraftStats).map(s => ({
        ...s, avgSpeed: s.ticks > 0 ? Math.round(s.speedSum / s.ticks) : 0,
      })),
    });
    setShowReport(true);
  };

  const downloadJSON = () => {
    if (!blackboxLog) return;
    // Dosyanın ne zaman ve kaç uçağa ait veri içerdiği, dosyayı tek başına
    // (uygulama dışında) inceleyen biri için de açık olsun diye bir header
    // ekleniyor — asıl kayıtlar (records/alerts) değişmeden korunuyor.
    const exportPayload = {
      exportedAt: new Date().toISOString(),
      aircraftCount: blackboxLog.aircraftSummary.length,
      ...blackboxLog,
    };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(exportPayload, null, 2)], { type: "application/json" })
    );
    a.download = `gcs-blackbox-${Date.now()}.json`;
    a.click();
  };

  // ── Çizimleri (bölge/rota/hedef/ölçüm) dışa/içe aktarma ────
  const drawingFileInputRef = useRef(null);
  const [drawingLoadError, setDrawingLoadError] = useState(null);
  const handleSaveDrawings = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([drawingStore.toJSON()], { type: "application/json" }));
    a.download = `gcs-cizimler-${Date.now()}.json`;
    a.click();
  };
  const triggerLoadDrawings = () => drawingFileInputRef.current?.click();
  const handleLoadDrawingsFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // aynı dosya tekrar seçilebilsin
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try { drawingStore.loadJSON(reader.result); }
      catch (err) {
        console.error("Çizim dosyası yüklenemedi:", err);
        setDrawingLoadError(err.message || "Çizim dosyası yüklenemedi.");
      }
    };
    reader.onerror = () => setDrawingLoadError("Dosya okunamadı.");
    reader.readAsText(file);
  };

  // ── Hedefe gönderim "ping" işaretçisi ─────────────────────
  const targetEntityRef = useRef(null);
  useEffect(() => {
    if (!viewer) return;
    if (targetEntityRef.current) {
      viewer.entities.remove(targetEntityRef.current);
      targetEntityRef.current = null;
    }
    if (targetCoord && movingCount > 0) {
      targetEntityRef.current = viewer.entities.add({
        position: latLngToCartesian(targetCoord),
        billboard: {
          image: getTargetIconCanvas(),
          width: 32, height: 32,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    }
  }, [viewer, targetCoord, movingCount]);

  return (
    <div className={`gcs-root ${selCount > 0 ? "has-command-bar" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${gcsClass}`}>

      <FormationBar
        selectedIds={selection.selectedIds}
        singleAc={singleAc}
        activeFormation={formation}
        onFormationChange={handleFormationChange}
        onRTB={handleRTB}
        onClear={selection.clearSelection}
        onDisbandSwarm={handleDisbandSwarm}
      />

      <SidePanel
        acs={acs}
        missions={missions}
        selectedIds={selection.selectedIds}
        selCount={selCount}
        movingCount={movingCount}
        alertCount={alertCount}
        onOpenReport={openReport}
        onSelectMany={selection.selectMany}
        alertLogRef={engine.alertLogRef}
        aircraftCount={aircraftCount}
        aircraftCountOptions={AIRCRAFT_COUNT_OPTIONS}
        onAircraftCountChange={handleAircraftCountChange}
        dataSource={dataSource}
        onDataSourceChange={handleDataSourceChange}
        wsStatus={wsEngine.wsStatus}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(c => !c)}
        zones={zones}
        onRemoveZone={drawingStore.remove}
        onEditZone={setEditingZoneId}
        onSaveDrawings={handleSaveDrawings}
        onLoadDrawings={triggerLoadDrawings}
        zoneDrawActive={interactionMode === "DRAW_ZONE"}
        onToggleZoneDraw={toggleZoneDraw}
        selectToolActive={interactionMode === "SELECT"}
        onToggleSelectTool={toggleSelectTool}
        routes={routes}
        onRemoveRoute={drawingStore.remove}
        onEditRoute={setEditingRouteId}
        routeDrawActive={interactionMode === "DRAW_ROUTE"}
        onToggleRouteDraw={toggleRouteDraw}
        targets={targets}
        onRemoveTarget={handleTargetDelete}
        targetDrawActive={interactionMode === "DRAW_TARGET"}
        onToggleTargetDraw={toggleTargetDraw}
        measurements={measurements}
        onRemoveMeasurement={drawingStore.remove}
        measureMode={measureMode}
        measureActive={interactionMode === "DRAW_MEASURE"}
        onToggleMeasure={toggleMeasureDraw}
        markers={markers}
        onRemoveMarker={handleRemoveMarker}
        expanderOpen={expanderOpen}
        onToggleExpander={() => setExpanderOpen(o => !o)}
      />

      <div className={`map-container ${mainView === "CAMERA" ? "map-container--mini" : ""}`}>
        <div ref={mapDivRef} className="cesium-mount"/>

        {viewer && (
          <>
            <MapLasso
              viewer={viewer}
              onTargetRef={onTargetRef}
              onBoxSelectRef={onBoxSelectRef}
              onAircraftClickRef={onAircraftClickRef}
              onSelectTargetRef={onSelectTargetRef}
              onSelectZoneRef={onSelectZoneRef}
              onSelectRouteRef={onSelectRouteRef}
              onMeasurementContextRef={onMeasurementContextRef}
              onCancelToolRef={onCancelToolRef}
              onOpenContextMenuRef={onOpenContextMenuRef}
              acRef={engine.acRef}
              selectedRef={selection.selectedRef}
              targets={targets}
              zones={zones}
              routes={routes}
              setGcsClass={setGcsClass}
              mode={interactionMode}
            />

            <ZoneDrawLayer
              viewer={viewer}
              zones={zones}
              active={interactionMode === "DRAW_ZONE"}
              onFinish={handleZoneFinish}
              onCancel={handleZoneCancel}
            />
            <RouteDrawLayer
              viewer={viewer}
              routes={routes}
              active={interactionMode === "DRAW_ROUTE"}
              onFinish={handleRouteFinish}
              onCancel={handleRouteCancel}
            />
            <TargetLayer
              viewer={viewer}
              targets={targets}
              active={interactionMode === "DRAW_TARGET"}
              onMapClick={handleTargetMapClick}
              onCancel={handleTargetCancel}
            />
            <MeasureLayer
              viewer={viewer}
              measurements={measurements}
              active={interactionMode === "DRAW_MEASURE"}
              mode={measureMode}
              onFinish={handleMeasureFinish}
              onCancel={handleMeasureCancel}
            />

            <MarkerLayer viewer={viewer} markers={markers}/>

            <AircraftLayer viewer={viewer} engine={engine} selection={selection} aircraftCount={aircraftCount}/>
          </>
        )}

        <MapCommandPanel
          contextMenu={contextMenu}
          onCloseContextMenu={() => setContextMenu(null)}
          onGoToPoint={(latlng) => onTargetRef.current(latlng)}
          measureContextMenu={measureContextMenu}
          onCloseMeasureContextMenu={() => setMeasureContextMenu(null)}
          onDeleteMeasurement={drawingStore.remove}
          hasSelection={selCount > 0}
          drawingStore={drawingStore}
          onEditTarget={setEditingTargetId}
        />

        <SwarmSummary acs={acs}/>
      </div>

      <div className="bottom-bar">
        <div className="bottom-bar__item">
          <div className="bottom-bar__live-dot"/> CANLI
        </div>
        <div className="bottom-bar__item">SAAT: <span>{clock.toLocaleTimeString("tr-TR")}</span></div>
        <div className="bottom-bar__item">
          RTB: <span style={{color:rtbCount>0?"#f5a623":undefined}}>{rtbCount}</span>
        </div>
        {mouseCoord && (
          <div className="bottom-bar__item">
            CURSOR: <span>{mouseCoord[0].toFixed(5)}, {mouseCoord[1].toFixed(5)}</span>
          </div>
        )}
        <div className="bottom-bar__item" style={{marginLeft:"auto",opacity:0.65,fontSize:"10px"}}>
          {interactionMode === "DRAW_ZONE"
            ? "BÖLGE ÇİZİMİ: Nokta eklemek için tıkla · İlk noktaya tıkla veya çift tıkla ile kapat · ESC: İptal"
            : interactionMode === "DRAW_ROUTE"
            ? "ROTA ÇİZİMİ: Waypoint eklemek için tıkla · Çift tıkla ile bitir · ESC: İptal"
            : interactionMode === "DRAW_TARGET"
            ? "HEDEF EKLE: Haritada bir noktaya tıkla · ESC: İptal"
            : interactionMode === "DRAW_MEASURE"
            ? measureMode === "CIRCLE"
              ? "CETVEL (DAİRE): Merkeze, sonra kenara tıkla · ESC: İptal"
              : measureMode === "AREA"
              ? "CETVEL (ALAN): Nokta eklemek için tıkla · İlk noktaya tıkla veya çift tıkla ile kapat · ESC: İptal"
              : "CETVEL (DOĞRUSAL): Nokta eklemek için tıkla · Çift tıkla ile bitir · ESC: İptal"
            : interactionMode === "SELECT"
            ? "SOL TIK: Seç │ SOL BASILI + SÜRÜKLE: Kutu İçindekileri Ekle │ ORTA TIK: Hedefe Gönder │ ORTA ÇİFT TIK: Menü │ SAĞ TIK: Seçimi/Aracı İptal Et"
            : "SOL BASILI + SÜRÜKLE: Haritayı Kaydır │ ORTA TIK: Hedefe Gönder │ ORTA ÇİFT TIK: Menü │ SEÇMEK İÇİN: \"Seç\" aracını aç"}
        </div>
        
      </div>

      {expanderOpen && (
        <ExpanderPanel acs={acs} onClose={() => setExpanderOpen(false)}/>
      )}

      {editingTarget && (
        <TargetDetailsPanel
          target={editingTarget}
          onSave={handleTargetSave}
          onDelete={handleTargetDelete}
          onClose={() => setEditingTargetId(null)}
        />
      )}

      {editingRoute && (
        <RouteDetailsPanel
          route={editingRoute}
          onSave={handleRouteSave}
          onDelete={handleRouteDelete}
          onClose={() => setEditingRouteId(null)}
          selCount={selCount}
          onSendToSelection={handleRouteSendToSelection}
        />
      )}

      {editingZone && (
        <ZoneDetailsPanel
          zone={editingZone}
          onSave={handleZoneSave}
          onDelete={handleZoneDelete}
          onClose={() => setEditingZoneId(null)}
        />
      )}

      {showReport && (
        <BlackboxReport
          log={blackboxLog}
          onClose={()=>setShowReport(false)}
          onDownload={downloadJSON}
        />
      )}

      <CameraFeed
        displayData={acs}
        big={mainView === "CAMERA"}
        onSwap={() => setMainView(v => v === "CAMERA" ? "MAP" : "CAMERA")}
      />

      <input
        type="file" accept=".json,application/json" ref={drawingFileInputRef}
        style={{ display:"none" }} onChange={handleLoadDrawingsFile}
      />

      {drawingLoadError && (
        <div className="error-toast">
          <span className="error-toast__msg">⚠ {drawingLoadError}</span>
          <button className="error-toast__close" onClick={() => setDrawingLoadError(null)}>KAPAT</button>
        </div>
      )}
    </div>
  );
}
