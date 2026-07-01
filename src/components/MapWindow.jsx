// components/MapWindow.jsx — GCS v4.0
// İnce orkestratör: simülasyon motoru (useSimulationEngine), seçim (useSelection)
// ve UI panellerini besleyen throttled snapshot (useThrottledSnapshot) hook'larını
// birleştirir. Tick döngüsü, çarpışma tespiti, marker render'ı ve fare yönetimi
// artık kendi modüllerinde (engine/, hooks/, AircraftLayer, MapLasso) yaşıyor.
import { useState, useRef, useEffect } from "react";
import { MapContainer, TileLayer, Marker, Rectangle, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

import { ATATURK_COORDS, GEOFENCE_BOUNDS, GEOFENCE_BOUNDS_ADANA } from "../services/TelemetryData.js";
import { TARGET_ICON } from "../engine/iconCache.js";
import { useSimulationEngine } from "../hooks/useSimulationEngine.js";
import { useSelection } from "../hooks/useSelection.js";
import { useThrottledSnapshot } from "../hooks/useThrottledSnapshot.js";

import FormationBar   from "./FormationBar.jsx";
import SidePanel      from "./SidePanel.jsx";
import CameraFeed     from "./CameraFeed.jsx";
import BlackboxReport from "./BlackboxReport.jsx";
import AircraftLayer  from "./AircraftLayer.jsx";
import MapLasso       from "./MapLasso.jsx";
import ZoneDrawLayer  from "./ZoneDrawLayer.jsx";
import RouteDrawLayer from "./RouteDrawLayer.jsx";

// ── Leaflet ikon fix ──────────────────────────────────────────
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png",
  iconUrl:       "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png",
  shadowUrl:     "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png",
});

const GOOGLE_SAT = "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}";
const GEOFENCE_RECT = [
  [GEOFENCE_BOUNDS.north, GEOFENCE_BOUNDS.west],
  [GEOFENCE_BOUNDS.south, GEOFENCE_BOUNDS.east],
];
const GEOFENCE_RECT_ADANA = [
  [GEOFENCE_BOUNDS_ADANA.north, GEOFENCE_BOUNDS_ADANA.west],
  [GEOFENCE_BOUNDS_ADANA.south, GEOFENCE_BOUNDS_ADANA.east],
];

const AIRCRAFT_COUNT_OPTIONS = [25, 50, 100, 150, 200, 250, 300];

function MouseCoordTracker({ onMove }) {
  const map = useMap();
  useEffect(() => {
    const h = e => onMove([e.latlng.lat, e.latlng.lng]);
    map.on("mousemove", h);
    return () => map.off("mousemove", h);
  }, [map, onMove]);
  return null;
}

export default function MapWindow() {
  const [aircraftCount, setAircraftCount] = useState(25);
  const engine    = useSimulationEngine(aircraftCount);
  const selection = useSelection(engine.acRef);
  const { acs, missions } = useThrottledSnapshot(engine, selection, 200);

  const [targetCoord, setTargetCoord] = useState(null);
  const [mouseCoord,  setMouseCoord]  = useState(null);
  const [clock,       setClock]       = useState(new Date());
  const [formation,   setFormation]   = useState("FREE");
  const [showReport,  setShowReport]  = useState(false);
  const [blackboxLog, setBlackboxLog] = useState(null);
  const [gcsClass,    setGcsClass]    = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [interactionMode,  setInteractionMode]  = useState("NORMAL"); // NORMAL | DRAW_ZONE | DRAW_ROUTE

  const formationRef = useRef("FREE");
  formationRef.current = formation;

  // ── Sağ tık hedef gönderme ────────────────────────────────
  const onTargetRef = useRef(null);
  onTargetRef.current = ([lat, lng]) => {
    if (selection.selectedRef.current.size === 0) return;
    engine.sendToTarget([lat, lng], selection.selectedRef.current, formationRef.current);
    setTargetCoord([lat, lng]);
    selection.clearSelection();
  };

  const onClearRef = useRef(selection.clearSelection);
  onClearRef.current = selection.clearSelection;

  const onHoverSelectRef = useRef(selection.toggleAircraft);
  onHoverSelectRef.current = (id) => {
    if (selection.selectedRef.current.has(id)) return; // zaten seçili → atla
    const next = new Set(selection.selectedRef.current);
    next.add(id);
    selection.applySelection(next);
  };

  // ── Hedefe varan uçakların seçimini otomatik temizle ─────
  useEffect(() => {
    return engine.subscribe((event) => {
      if (!event?.arrivedIds?.length) return;
      const current = selection.selectedRef.current;
      if (current.size === 0) return;
      const next = new Set(current);
      let changed = false;
      event.arrivedIds.forEach(id => { if (next.delete(id)) changed = true; });
      if (changed) selection.applySelection(next);
    });
  }, [engine, selection]);

  const handleFormationChange = (mode) => setFormation(mode);

  const handleRTB = () => {
    if (selection.selectedRef.current.size === 0) return;
    engine.sendRTB(selection.selectedRef.current);
    selection.clearSelection();
  };

  // ── Yasak bölge çizimi ────────────────────────────────────
  const toggleZoneDraw = () => setInteractionMode(m => m === "DRAW_ZONE" ? "NORMAL" : "DRAW_ZONE");
  const handleZoneFinish = (points) => {
    engine.addZone(points);
    setInteractionMode("NORMAL");
  };
  const handleZoneCancel = () => setInteractionMode("NORMAL");

  // ── Serbest çizim rota ────────────────────────────────────
  const toggleRouteDraw = () => setInteractionMode(m => m === "DRAW_ROUTE" ? "NORMAL" : "DRAW_ROUTE");
  const handleRouteFinish = (waypoints) => {
    if (selection.selectedRef.current.size > 0) {
      engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current);
      selection.clearSelection();
    }
    setInteractionMode("NORMAL");
  };
  const handleRouteCancel = () => setInteractionMode("NORMAL");

  const handleAircraftCountChange = (count) => {
    setAircraftCount(count);
    engine.resetFleet(count);
    selection.clearSelection();
    setTargetCoord(null);
    setShowReport(false);
    handleFormationChange("FREE");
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
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(blackboxLog, null, 2)], { type: "application/json" })
    );
    a.download = `gcs-blackbox-${Date.now()}.json`;
    a.click();
  };

  return (
    <div className={`gcs-root ${selCount > 0 ? "has-command-bar" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${gcsClass}`}>

      <FormationBar
        selectedIds={selection.selectedIds}
        singleAc={singleAc}
        activeFormation={formation}
        onFormationChange={handleFormationChange}
        onRTB={handleRTB}
        onClear={selection.clearSelection}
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
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(c => !c)}
        zones={engine.zonesRef.current}
        onRemoveZone={engine.removeZone}
        zoneDrawActive={interactionMode === "DRAW_ZONE"}
        onToggleZoneDraw={toggleZoneDraw}
        routeDrawActive={interactionMode === "DRAW_ROUTE"}
        onToggleRouteDraw={toggleRouteDraw}
      />

      <div className="map-container">
        <MapContainer
          center={ATATURK_COORDS} zoom={13}
          dragging={false}
          scrollWheelZoom={true}
          doubleClickZoom={false}
          attributionControl={false}
          zoomControl={true}
          style={{ width:"100%", height:"100vh" }}
        >
          <TileLayer url={GOOGLE_SAT} maxZoom={21} maxNativeZoom={20}/>

          <Rectangle
            bounds={GEOFENCE_RECT}
            pathOptions={{ color:"#ff3b55", weight:1.5, dashArray:"6 4",
              fillColor:"#ff3b55", fillOpacity:0.03, opacity:0.5 }}
          />
          <Rectangle
            bounds={GEOFENCE_RECT_ADANA}
            pathOptions={{ color:"#ff3b55", weight:1.5, dashArray:"6 4",
              fillColor:"#ff3b55", fillOpacity:0.03, opacity:0.5 }}
          />

          <MapLasso
            onTargetRef={onTargetRef}
            onClearRef={onClearRef}
            onHoverSelectRef={onHoverSelectRef}
            acRef={engine.acRef}
            setGcsClass={setGcsClass}
            active={interactionMode === "NORMAL"}
          />
          <MouseCoordTracker onMove={setMouseCoord}/>

          <ZoneDrawLayer
            zones={engine.zonesRef.current}
            active={interactionMode === "DRAW_ZONE"}
            onFinish={handleZoneFinish}
            onCancel={handleZoneCancel}
          />
          <RouteDrawLayer
            active={interactionMode === "DRAW_ROUTE"}
            onFinish={handleRouteFinish}
            onCancel={handleRouteCancel}
          />

          <AircraftLayer engine={engine} selection={selection} aircraftCount={aircraftCount}/>

          {targetCoord && movingCount>0 && (
            <Marker position={targetCoord} icon={TARGET_ICON} zIndexOffset={-50}/>
          )}
        </MapContainer>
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
            ? "ROTA ÇİZİMİ: Fareyi basılı tutup sürükle · Bırakınca sürü rotayı takip eder · ESC: İptal"
            : "SOL TIK: Seç │ SOL BASILI + HOVER: Sürüye Ekle │ SAĞ TIK: Hedef │ SAĞ SÜR: Pan"}
        </div>
      </div>

      {showReport && (
        <BlackboxReport
          log={blackboxLog}
          onClose={()=>setShowReport(false)}
          onDownload={downloadJSON}
        />
      )}

      <CameraFeed displayData={acs}/>
    </div>
  );
}
