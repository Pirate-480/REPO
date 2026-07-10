// components/MapWindow.jsx — GCS v4.0 (Cesium 2.5D)
// İnce orkestratör: simülasyon motoru (useSimulationEngine), seçim (useSelection),
// throttled snapshot (useThrottledSnapshot) ve harita etkileşimi (useMapInteractions)
// hook'larını birleştirir; her çizim aracının (bölge/rota/hedef/ölçüm) kendi mod
// aç/kapa + kaydet/sil/düzenle mantığı kendi hook'unda yaşar (useZoneTool,
// useRouteTool, useTargetTool, useMeasureTool). Cesium viewer'ın kurulumu
// useCesiumViewer'da, tick döngüsü/çarpışma tespiti/marker render'ı ve fare
// yönetimi kendi modüllerinde (engine/, AircraftLayer, MapLasso) yaşıyor.
import { useEffect, useMemo, useRef, useState } from "react";
import * as Cesium from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { latLngToCartesian, groundElevationMeters } from "../engine/cesiumInteraction.js";
import Icon from "./icons/Icon.jsx";

import { useSimulationEngine } from "../hooks/useSimulationEngine.js";
import { useHybridEngine } from "../hooks/useHybridEngine.js";
import { useSelection } from "../hooks/useSelection.js";
import { useThrottledSnapshot } from "../hooks/useThrottledSnapshot.js";
import { useDrawingStore } from "../hooks/useDrawingStore.js";
import { useMapInteractions } from "../hooks/useMapInteractions.js";
import { useCesiumViewer } from "../hooks/useCesiumViewer.js";
import { useInteractionMode } from "../hooks/useInteractionMode.js";
import { useNotice } from "../hooks/useNotice.js";
import { useZoneTool } from "../hooks/useZoneTool.js";
import { useRouteTool } from "../hooks/useRouteTool.js";
import { useTargetTool } from "../hooks/useTargetTool.js";
import { useMeasureTool } from "../hooks/useMeasureTool.js";
import { useBlackboxReport } from "../hooks/useBlackboxReport.js";
import { useDrawingFileIO } from "../hooks/useDrawingFileIO.js";
import { collectSnapCandidates } from "../engine/snapGeometry.js";
import { analyzeRoutePreflight } from "../engine/routePreflight.js";

import FormationBar   from "./FormationBar.jsx";
import SidePanel      from "./SidePanel.jsx";
import UnitDetailsPanel from "./UnitDetailsPanel.jsx";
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
import TargetPingLayer from "./TargetPingLayer.jsx";
import MapCommandPanel from "./MapCommandPanel.jsx";
import SwarmSummary   from "./SwarmSummary.jsx";
import ExpanderPanel  from "./ExpanderPanel.jsx";
import TargetGoToButton from "./TargetGoToButton.jsx";
import DivePredictionLayer from "./DivePredictionLayer.jsx";
import SwarmCentroidLayer from "./SwarmCentroidLayer.jsx";
import DrawingEditHandlesLayer from "./DrawingEditHandlesLayer.jsx";
import SwarmSwapModal from "./SwarmSwapModal.jsx";
import SwarmCreateModal from "./SwarmCreateModal.jsx";

const AIRCRAFT_COUNT_OPTIONS = [25, 50, 100, 150, 200, 250, 300, 500];
const DEFAULT_LAYER_VISIBILITY = {
  zones: true,
  routes: true,
  targets: true,
  measurements: true,
  markers: true,
  labels: true,
  trails: true,
};

export default function MapWindow() {
  //Sistem ayaga kalktiginda kac adet ucan arac olacagini belirler.
  const [aircraftCount, setAircraftCount] = useState(25);
  const [dataSource, setDataSource] = useState("SIM"); 
  const drawingStore = useDrawingStore();
  const simEngine = useSimulationEngine(aircraftCount, drawingStore.drawingsRef, dataSource === "SIM");
  // "Canlı (WS)" artık GERÇEK Python backend'ine bağlanır (bkz. hooks/useHybridEngine.js
  // dosya başı yorumu) — hibrit model: bekleyen filo yerel SIM motorundan,
  // dispatch edilen uçaklar gerçek backend mission'ından gelir. Eski mock WS
  // (useTelemetrySocket.js) silinmedi ama artık burada çağrılmıyor.
  const wsEngine  = useHybridEngine(aircraftCount, drawingStore.drawingsRef, dataSource === "WS");
  const engine    = dataSource === "SIM" ? simEngine : wsEngine;
  const selection = useSelection(engine.acRef);
  const { acs, missions } = useThrottledSnapshot(engine, selection, 200);
  // Memoized against the stable `drawings` array — see useZoneTool.js's
  // comment on the same pattern (fixes MarkerLayer re-creating every marker
  // entity on every ~200ms telemetry tick, the source of the map's visible
  // zone/route/target/marker flicker).
  const markers = useMemo(
    () => drawingStore.drawings.filter(d => d.type === "marker"),
    [drawingStore.drawings],
  );

  const [targetCoord, setTargetCoord] = useState(null);
  const [clock,       setClock]       = useState(new Date());
  // "NONE" — hiçbir formasyon butonu seçili değilken getFormationOffsets
  // sessizce ızgara dağılımına düşer (bkz. TelemetryData.js'in default case'i).
  const [formation,   setFormation]   = useState("NONE");
  const [gcsClass,    setGcsClass]    = useState("");
  // Seçili unsur(lar) için "şimdi 25° ile dalışa geçilseydi nereye/ne zaman
  // çarpardı" tahmininin haritada gösterilip gösterilmeyeceği — opsiyonel,
  // FormationBar'daki "Dalış Tahmini" butonuyla açılıp kapanır.
  const [diveEnabled, setDiveEnabled] = useState(false);
  // Sürüler arası HA yer değiştirme modalı — hangi HA'dan başlatıldığı ve
  // (varsa) önizlemedeki aday, haritada AircraftLayer'ın vurgulaması için
  // ayrı bir Set olarak tutulur (bkz. SwarmSwapModal.jsx#onPreviewChange).
  const [swapModalSourceId, setSwapModalSourceId] = useState(null);
  const [swapPreviewIds, setSwapPreviewIds] = useState(new Set());
  // "Sürü Oluştur" onay modalı (bkz. SwarmCreateModal.jsx / eksikler.md #8) —
  // seçim zaten FormationBar'da tutuluyor, burada sadece modalın açık/kapalı
  // durumu tutulur. swarmNames: swarmId → kullanıcının verdiği (opsiyonel)
  // isim — engine.formSwarm rengi/kimliği hâlâ tamamen otomatik atar, bu
  // sadece ekranda "SÜRÜ-N" yerine gösterilecek bir etiket katmanıdır; nadir/
  // kullanıcı-tetiklemeli bir olay olduğundan (30Hz telemetri değil) düz
  // React state yeterli, ref-throttling gerekmez.
  const [swarmCreateOpen, setSwarmCreateOpen] = useState(false);
  const [swarmNames, setSwarmNames] = useState({});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // HUD CFG (SidePanel footer) — display density/accent theme + optional-
  // panel visibility + alert severity filter. Density/accent apply as
  // modifier classes on .gcs-root (see index.css); the rest are read
  // directly where they're consumed below.
  const [hudConfig, setHudConfig] = useState({
    density: "compact",
    accent: "cyan",
    showSwarmSummary: true,
    showCommandHint: true,
    showBottomHint: true,
    alertFilter: { info: true, warning: true, danger: true },
    layerVisibility: DEFAULT_LAYER_VISIBILITY,
    snapToGeometry: false,
  });
  // MAP | CAMERA — hangisi büyük (ana alan), hangisi köşede küçük
  const [mainView, setMainView] = useState("MAP");
  const [expanderOpen, setExpanderOpen] = useState(false);
  // "Takip Et" (auto-follow) — açıkken kamera bu id'deki uçağı her karede
  // DEĞİL, throttle'lı olarak (bkz. aşağıdaki engine.subscribe efekti) yeniden
  // ortalar; null ise takip kapalı. UnitDetailsPanel'deki "Ortala" butonunun
  // yanına eklenen toggle bunu besler.
  const [followAircraftId, setFollowAircraftId] = useState(null);

  const formationRef = useRef("NONE");
  formationRef.current = formation;
  
  const { interactionMode, setInteractionMode, measureMode, setMeasureMode, toggle } = useInteractionMode();

  const routeNotice = useNotice();

  const zoneTool    = useZoneTool({ drawingStore, interactionMode, toggle, setInteractionMode });
  const targetTool  = useTargetTool({ drawingStore, interactionMode, toggle, setInteractionMode });
  const measureTool = useMeasureTool({ drawingStore, interactionMode, measureMode, setMeasureMode, setInteractionMode });
  const routeTool   = useRouteTool({
    drawingStore, interactionMode, toggle, setInteractionMode,
    engine, selection, formationRef, notify: routeNotice.show,
  });
  const layerVisibility = useMemo(
    () => ({ ...DEFAULT_LAYER_VISIBILITY, ...(hudConfig.layerVisibility ?? {}) }),
    [hudConfig.layerVisibility],
  );
  const snapToGeometry = hudConfig.snapToGeometry === true;
  const visibleZones = layerVisibility.zones ? zoneTool.items : [];
  const visibleRoutes = layerVisibility.routes ? routeTool.items : [];
  const visibleTargets = layerVisibility.targets ? targetTool.items : [];
  const snapCandidates = useMemo(
    () => collectSnapCandidates({
      routes: routeTool.items,
      zones: zoneTool.items,
      targets: targetTool.items,
      markers,
      measurements: measureTool.items,
    }),
    [routeTool.items, zoneTool.items, targetTool.items, markers, measureTool.items],
  );
  const blackbox = useBlackboxReport({ engine });
  const fileIO   = useDrawingFileIO({ drawingStore });
  const mapDivRef = useRef(null);
  const viewer = useCesiumViewer(mapDivRef);
  const routePreflightById = useMemo(() => {
    const entries = routeTool.items.map(route => [
      route.id,
      analyzeRoutePreflight(route, zoneTool.items, viewer),
    ]);
    return Object.fromEntries(entries);
  }, [routeTool.items, zoneTool.items, viewer]);

  // ── Harita etkileşim ref'leri (MapLasso) + orta çift-tık/ölçüm menüsü state'i —
  // bkz. hooks/useMapInteractions.js
  const {
    mouseCoord, mouseElevation,
    onTargetRef, onBoxSelectRef, onAircraftClickRef,
    onSelectTargetRef, onSelectZoneRef, onSelectRouteRef,
    onMeasurementContextRef, onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef,
    contextMenu, setContextMenu,
    measureContextMenu, setMeasureContextMenu,
    hoveredTargetId,
  } = useMapInteractions({
    viewer, engine, selection, formationRef,
    setInteractionMode,
    setEditingTargetId: targetTool.edit,
    setEditingZoneId: zoneTool.edit,
    setEditingRouteId: routeTool.edit,
    setTargetCoord,
    setExpanderOpen,
  });

  const selectTool = { active: interactionMode === "SELECT", toggle: () => toggle("SELECT") };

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

  const handleConfirmSwarmCreate = (name) => {
    if (selection.selectedRef.current.size < 2) return;
    const newSwarmId = engine.formSwarm(selection.selectedRef.current);
    if (newSwarmId != null && name) {
      setSwarmNames(prev => ({ ...prev, [newSwarmId]: name }));
    }
    setSwarmCreateOpen(false);
  };

  const handleToggleDive = () => setDiveEnabled(v => !v);

  // Kamerayı bir [lat,lng] noktasına kilitler — "HA Ortala" ve hedef "Haritada
  // Göster" butonlarının paylaştığı TEK yer. useCesiumViewer.js'in mount-zamanı
  // kurulumuyla AYNI heading=0/pitch=-45°/range=6000 üçlüsü (bilinen-iyi bir
  // çerçeveleme, mevcut zoom/açıyı okumaya çalışmak yerine sabit bir varsayılana
  // sıfırlar — basit ve öngörülebilir). lookAt'ın hemen ardından
  // lookAtTransform(IDENTITY) ZORUNLU — aksi halde kamera kalıcı olarak göreli
  // bir çerçeveye kilitlenir ve MapLasso'nun elle pan matematiği (camera.position
  // += delta, dünya çerçevesi varsayar) bozulur (bkz. useCesiumViewer.js'in bu
  // konudaki ayrıntılı yorumu).
  //
  // ÖNEMLİ: hedef nokta irtifası HER ZAMAN 0 (deniz seviyesi) VARSAYILIYORDU —
  // Türkiye geneli gerçek arazi verisi eklenmeden önce (düz EllipsoidTerrain)
  // bu zaten doğruydu. Artık dağlık bölgelerde 0 irtifa genelde arazinin
  // ALTINDA kalıyor; useCesiumViewer.js'te açık olan
  // screenSpaceCameraController.enableCollisionDetection bunu tespit edip
  // kamerayı lookAt'ın hesapladığı konumdan farklı bir yere "düzeltiyor" —
  // dışarıdan "Ortala bazen yanlış koordinata odaklanıyor/kaçırıyor" gibi
  // görünen budur. O noktadaki GERÇEK arazi yüksekliğini hedef alarak collision-
  // detection'ın lookAt sonucunu ezmesi önlenir (henüz o karonun arazi verisi
  // yüklenmemişse groundElevationMeters null döner, o durumda eski davranışa —
  // 0 — düşülür).
  const focusCameraOnPoint = (coords) => {
    if (!viewer) return;
    const groundHeight = groundElevationMeters(viewer, coords) ?? 0;
    viewer.camera.lookAt(
      latLngToCartesian(coords, groundHeight),
      new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-45), 6000)
    );
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  };
  const handleCenterAircraft = (coords) => focusCameraOnPoint(coords);

  // "Takip Et" toggle — aynı id'ye tekrar basmak takibi kapatır.
  const handleToggleFollow = (aircraftId) => {
    setFollowAircraftId(current => current === aircraftId ? null : aircraftId);
  };

  const suppressBrowserContextMenu = (event) => {
    if (typeof event.target?.closest === "function" && event.target.closest("input, textarea, select, [contenteditable='true']")) return;
    event.preventDefault();
  };

  // Re-centers EVERY engine tick (33ms/~30Hz) — the same rate AircraftLayer.jsx
  // already moves the billboards at with no throttle, so the aircraft and the
  // camera move in lockstep. An earlier version throttled this to 1/sec, which
  // looked like a hard jump-cut every second (the camera sat still while the
  // aircraft visually drifted away, then snapped back) — matching the tick
  // rate instead turns that into a continuous, smooth chase instead of discrete
  // jumps.
  useEffect(() => {
    if (!followAircraftId || !viewer) return;
    return engine.subscribe(() => {
      const ac = engine.acRef.current.find(a => a?.id === followAircraftId);
      if (!ac || !ac.currentCoords) { setFollowAircraftId(null); return; }
      focusCameraOnPoint(ac.currentCoords);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followAircraftId, viewer, engine]);

  const handleOpenSwapModal = (aircraftId) => {
    setSwapModalSourceId(aircraftId);
    setSwapPreviewIds(new Set([aircraftId]));
  };
  const handleCloseSwapModal = () => {
    setSwapModalSourceId(null);
    setSwapPreviewIds(new Set());
  };
  const handleSwapPreviewChange = (candidateId) => {
    if (swapModalSourceId == null) return;
    setSwapPreviewIds(candidateId == null ? new Set([swapModalSourceId]) : new Set([swapModalSourceId, candidateId]));
  };
  const handleConfirmSwap = (idA, idB) => {
    engine.swapSwarmMembership(idA, idB);
    handleCloseSwapModal();
  };

  const handleAircraftCountChange = (count) => {
    setAircraftCount(count);
    engine.resetFleet(count);
    selection.clearSelection();
    setTargetCoord(null);
    blackbox.close();
    handleFormationChange("NONE");
  };

  const handleDataSourceChange = (next) => {
    if (next === dataSource) return;
    setDataSource(next);
    selection.clearSelection();
    setTargetCoord(null);
    blackbox.close();
    handleFormationChange("NONE");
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

  return (
    <div
      className={`gcs-root ${selCount > 0 ? "has-command-bar has-right-panel" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} density-${hudConfig.density} accent-${hudConfig.accent} ${gcsClass}`}
      onContextMenu={suppressBrowserContextMenu}
    >

      <FormationBar
        selectedIds={selection.selectedIds}
        singleAc={singleAc}
        activeFormation={formation}
        onFormationChange={handleFormationChange}
        onRTB={handleRTB}
        onClear={selection.clearSelection}
        onDisbandSwarm={handleDisbandSwarm}
        onOpenSwarmCreate={() => setSwarmCreateOpen(true)}
        diveEnabled={diveEnabled}
        onToggleDive={handleToggleDive}
        showHint={hudConfig.showCommandHint}
      />

      <SidePanel
        acs={acs}
        missions={missions}
        selCount={selCount}
        movingCount={movingCount}
        alertCount={alertCount}
        onOpenReport={blackbox.open}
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
        onSaveDrawings={fileIO.save}
        onLoadDrawings={fileIO.triggerLoad}
        selectTool={selectTool}
        zoneTool={zoneTool}
        routeTool={routeTool}
        targetTool={targetTool}
        measureTool={measureTool}
        markerTool={{ items: markers, remove: drawingStore.remove }}
        expanderOpen={expanderOpen}
        onToggleExpander={() => setExpanderOpen(o => !o)}
        centerOfMassRef={engine.centerOfMassRef}
        hudConfig={hudConfig}
        onHudConfigChange={setHudConfig}
        layerVisibility={layerVisibility}
        onLayerVisibilityChange={(nextVisibility) => setHudConfig(prev => ({ ...prev, layerVisibility: nextVisibility }))}
        onApplyLayerPreset={(nextVisibility) => setHudConfig(prev => ({ ...prev, layerVisibility: nextVisibility }))}
        snapToGeometry={snapToGeometry}
        onSnapToGeometryChange={(value) => setHudConfig(prev => ({ ...prev, snapToGeometry: value }))}
        routePreflightById={routePreflightById}
        onGoToLocation={focusCameraOnPoint}
        onSendRouteToSelection={routeTool.sendToSelection}
      />

      {selCount > 0 && (
        <aside className="side-panel-right">
          <div className="side-panel-right__header">
            <span className="side-panel-right__title">
              {selCount === 1 ? "Unit Details" : `Unit Details (${selCount})`}
            </span>
            <button className="side-panel-right__close" onClick={selection.clearSelection} title="Clear Selection">
              <Icon name="close" size={12}/>
            </button>
          </div>
          <div className="side-panel-right__body">
            <UnitDetailsPanel
              displayData={acs} missions={missions} targets={targetTool.items} markers={markers}
              weatherRef={engine.weatherRef} onCenterAircraft={handleCenterAircraft} onOpenSwapModal={handleOpenSwapModal}
              followAircraftId={followAircraftId} onToggleFollow={handleToggleFollow}
            />
          </div>
        </aside>
      )}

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
              onTargetHoverRef={onTargetHoverRef}
              acRef={engine.acRef}
              targets={visibleTargets}
              zones={visibleZones}
              routes={visibleRoutes}
              setGcsClass={setGcsClass}
              mode={interactionMode}
            />

            <ZoneDrawLayer
              viewer={viewer}
              zones={zoneTool.items}
              active={zoneTool.active}
              onFinish={zoneTool.onFinish}
              onCancel={zoneTool.onCancel}
              visible={layerVisibility.zones}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
            />
            <RouteDrawLayer
              viewer={viewer}
              routes={routeTool.items}
              active={routeTool.active}
              onFinish={routeTool.onFinish}
              onCancel={routeTool.onCancel}
              visible={layerVisibility.routes}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
            />
            <TargetLayer
              viewer={viewer}
              targets={targetTool.items}
              active={targetTool.active}
              onMapClick={targetTool.onMapClick}
              onCancel={targetTool.onCancel}
              visible={layerVisibility.targets}
              showLabels={layerVisibility.labels}
            />
            <MeasureLayer
              viewer={viewer}
              measurements={measureTool.items}
              active={measureTool.active}
              mode={measureTool.mode}
              onFinish={measureTool.onFinish}
              onCancel={measureTool.onCancel}
              visible={layerVisibility.measurements}
              showLabels={layerVisibility.labels}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
            />

            <MarkerLayer viewer={viewer} markers={markers} visible={layerVisibility.markers} showLabels={layerVisibility.labels}/>

            <DrawingEditHandlesLayer
              viewer={viewer}
              route={layerVisibility.routes ? routeTool.editing : null}
              zone={layerVisibility.zones ? zoneTool.editing : null}
              onUpdateRoute={(id, coordinates) => routeTool.save(id, { coordinates })}
              onUpdateZone={(id, coordinates) => zoneTool.save(id, { coordinates })}
              snapEnabled={snapToGeometry}
              snapCandidates={snapCandidates}
            />

            <AircraftLayer viewer={viewer} engine={engine} selection={selection} aircraftCount={aircraftCount} swapPreviewIds={swapPreviewIds} showTrails={layerVisibility.trails}/>

            <DivePredictionLayer viewer={viewer} engine={engine} selection={selection} enabled={diveEnabled}/>

            <SwarmCentroidLayer viewer={viewer} engine={engine} selection={selection}/>

            <TargetPingLayer viewer={viewer} coord={targetCoord} show={movingCount > 0}/>

            <TargetGoToButton
              viewer={viewer}
              targets={visibleTargets}
              hoveredTargetId={hoveredTargetId}
              hasSelection={selCount > 0}
              onGoTo={(latlng) => onTargetRef.current(latlng)}
            />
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
          onEditTarget={targetTool.edit}
          onDrawPolygonZone={() => {
            zoneTool.toggleDraw();
            routeNotice.show("No-fly zone drawing active — click to add corner points, double-click to finish.");
          }}
        />

        {hudConfig.showSwarmSummary && <SwarmSummary acs={acs} swarmNames={swarmNames}/>}
      </div>

      {swarmCreateOpen && (
        <SwarmCreateModal
          selectedAircraft={acs.filter(a => selection.selectedIds.has(a.id))}
          onConfirm={handleConfirmSwarmCreate}
          onClose={() => setSwarmCreateOpen(false)}
        />
      )}

      <div className="bottom-bar">
        <div className="bottom-bar__item">
          <div className="bottom-bar__live-dot"/> LIVE
        </div>
        <div className="bottom-bar__item">TIME: <span>{clock.toLocaleTimeString("en-US")}</span></div>
        <div className="bottom-bar__item">
          RTB: <span style={{color:rtbCount>0?"#f5a623":undefined}}>{rtbCount}</span>
        </div>
        {mouseCoord && (
          <div className="bottom-bar__item">
            CURSOR: <span>{mouseCoord[0].toFixed(5)}, {mouseCoord[1].toFixed(5)}</span>
          </div>
        )}
        {mouseCoord && (
          <div className="bottom-bar__item">
            ALT: <span>{mouseElevation != null ? `${Math.round(mouseElevation)} m` : "—"}</span>
          </div>
        )}
        {snapToGeometry && (
          <div className="bottom-bar__item">
            SNAP: <span>ON</span>
          </div>
        )}
        {(() => {
          // Active-drawing hints stay visible regardless of the HUD CFG toggle
          // (they're functional guidance, not decorative chrome) — only the
          // idle SELECT/pan hint respects "Bottom Bar Hint" visibility.
          const isDrawHint = ["DRAW_ZONE", "DRAW_ROUTE", "DRAW_TARGET", "DRAW_MEASURE"].includes(interactionMode);
          if (!isDrawHint && !hudConfig.showBottomHint) return null;
          const hint = interactionMode === "DRAW_ZONE"
            ? "ZONE DRAWING: Click to add a point · Click the first point or double-click to close · ESC: Cancel"
            : interactionMode === "DRAW_ROUTE"
            ? "ROUTE DRAWING: Click to add a waypoint · Double-click to finish · ESC: Cancel"
            : interactionMode === "DRAW_TARGET"
            ? "ADD TARGET: Click a point on the map · ESC: Cancel"
            : interactionMode === "DRAW_MEASURE"
            ? measureMode === "CIRCLE"
              ? "RULER (CIRCLE): Click the center, then the edge · ESC: Cancel"
              : measureMode === "AREA"
              ? "RULER (AREA): Click to add a point · Click the first point or double-click to close · ESC: Cancel"
              : "RULER (LINEAR): Click to add a point · Double-click to finish · ESC: Cancel"
            : interactionMode === "SELECT"
            ? "LEFT-CLICK: Select │ LEFT-HOLD + DRAG: Box-Select │ MIDDLE-CLICK: Send to Point │ MIDDLE DOUBLE-CLICK: Menu │ RIGHT-CLICK: Cancel Selection/Aircraft"
            : "MIDDLE-HOLD + DRAG: Pan Map │ MIDDLE-CLICK: Send to Point │ MIDDLE DOUBLE-CLICK: Menu │ TO SELECT: open the \"Select\" tool";
          return <div className="bottom-bar__item" style={{marginLeft:"auto",opacity:0.65,fontSize:"10px"}}>{hint}</div>;
        })()}

      </div>

      {expanderOpen && (
        <ExpanderPanel acs={acs} onClose={() => setExpanderOpen(false)}/>
      )}

      {targetTool.editing && (
        <TargetDetailsPanel
          target={targetTool.editing}
          onSave={targetTool.save}
          onDelete={targetTool.remove}
          onClose={targetTool.closeEditing}
          onGoTo={() => focusCameraOnPoint(targetTool.editing.coordinates)}
        />
      )}

      {routeTool.editing && (
        <RouteDetailsPanel
          route={routeTool.editing}
          onSave={routeTool.save}
          onDelete={routeTool.remove}
          onClose={routeTool.closeEditing}
          selCount={selCount}
          onSendToSelection={routeTool.sendToSelection}
        />
      )}

      {zoneTool.editing && (
        <ZoneDetailsPanel
          zone={zoneTool.editing}
          onSave={zoneTool.save}
          onDelete={zoneTool.remove}
          onClose={zoneTool.closeEditing}
        />
      )}

      {blackbox.show && (
        <BlackboxReport
          log={blackbox.log}
          onClose={blackbox.close}
          onDownload={blackbox.download}
        />
      )}

      {swapModalSourceId != null && (() => {
        const sourceAc = acs.find(a => a.id === swapModalSourceId);
        if (!sourceAc) return null;
        const candidates = acs.filter(a => a.swarmId != null && a.swarmId !== sourceAc.swarmId);
        return (
          <SwarmSwapModal
            sourceAc={sourceAc}
            candidates={candidates}
            onPreviewChange={handleSwapPreviewChange}
            onConfirm={handleConfirmSwap}
            onClose={handleCloseSwapModal}
          />
        );
      })()}

      <CameraFeed
        displayData={acs}
        big={mainView === "CAMERA"}
        onSwap={() => setMainView(v => v === "CAMERA" ? "MAP" : "CAMERA")}
      />

      <input
        type="file" accept=".json,application/json" ref={fileIO.fileInputRef}
        style={{ display:"none" }} onChange={fileIO.handleFileChange}
      />

      {fileIO.loadError && (
        <div className="error-toast">
          <span className="error-toast__msg"><Icon name="warning" size={13}/> {fileIO.loadError}</span>
          <button className="error-toast__close" onClick={fileIO.clearError}>CLOSE</button>
        </div>
      )}

      {routeNotice.message && (
        <div className="error-toast error-toast--info">
          <span className="error-toast__msg">ℹ {routeNotice.message}</span>
          <button className="error-toast__close" onClick={routeNotice.clear}>CLOSE</button>
        </div>
      )}
    </div>
  );
}
