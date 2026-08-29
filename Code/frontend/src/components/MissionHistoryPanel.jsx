import { useEffect, useMemo, useRef, useState } from "react";
import * as Cesium from "cesium";
import { createImageryProvider, destroyProvider } from "../engine/cesiumProviders.js";
import { operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { feetToMeters } from "../engine/units.js";
import { COLUMBUS_SCENE_MODE, columbusMapProjection } from "../engine/cesiumViewerOptions.js";
import Icon from "./icons/Icon.jsx";

const SPEEDS = [0.5, 1, 2, 4, 8];

// Saturation/lightness match engine/swarmColors.js#getSwarmColor's fix
// (was 0.75/0.56 — candy-bright "team colors" that competed visually with
// real alarm colors; muted to stay clearly identity, not alert).
function colorForId(id) {
  let hash = 0;
  for (const char of String(id)) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  return Cesium.Color.fromHsl(Math.abs(hash % 360) / 360, 0.38, 0.50, 1);
}

function formatClock(timestamp) {
  return new Date(timestamp).toLocaleTimeString("en-GB", { hour12: false });
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function recordLabel(record) {
  return record.recordType === "TRIP" ? `TRIP-${record.missionId}` : `MISSION-${record.missionId}`;
}

function replayPosition(member) {
  const hasAltitude = member.altitudeMslFt != null && Number.isFinite(Number(member.altitudeMslFt));
  const mslMeters = hasAltitude ? feetToMeters(Number(member.altitudeMslFt)) : null;
  const heightM = hasAltitude
    ? operatorMslToEllipsoidMeters(mslMeters, member.coordinates[0], member.coordinates[1])
    : null;
  return Cesium.Cartesian3.fromDegrees(
    member.coordinates[1],
    member.coordinates[0],
    heightM ?? 0,
  );
}

function MissionReplayMap({ record, sampleIndex, groupId, aircraftId }) {
  const containerRef = useRef(null);
  const viewerRef = useRef(null);
  const dataSourceRef = useRef(null);
  const pointEntitiesRef = useRef(new Map());

  useEffect(() => {
    if (!containerRef.current) return undefined;
    let cancelled = false;
    const viewer = new Cesium.Viewer(containerRef.current, {
      baseLayer: false,
      // Ellipsoid-only terrain remains a deliberate, separate decision for
      // replay (see docs/COLUMBUS_VIEW_2_5D_TRANSITION_PLAN.md Phase 9) —
      // NOT silently adopted from the operational viewer's real terrain
      // chain. sceneMode/mapProjection ARE shared with the operational
      // viewer via engine/cesiumViewerOptions.js so both maps use the same
      // Columbus/projection contract and can never diverge on that.
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      sceneMode: COLUMBUS_SCENE_MODE,
      mapProjection: columbusMapProjection(),
      requestRenderMode: true,
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
    });
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#080b10");
    viewer.scene.skyAtmosphere.show = false;
    viewer.scene.fog.enabled = false;
    viewer.cesiumWidget.creditContainer.style.display = "block";
    viewer.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    const dataSource = new Cesium.CustomDataSource("mission-replay");
    viewer.dataSources.add(dataSource);
    viewerRef.current = viewer;
    dataSourceRef.current = dataSource;

    createImageryProvider().then(({ provider }) => {
      if (cancelled || viewer.isDestroyed()) {
        // The panel closed (or record/filter changed, re-running this
        // effect) before the async provider resolved — it was never
        // installed on any viewer, so nothing else will ever destroy it.
        destroyProvider(provider);
        return;
      }
      viewer.imageryLayers.addImageryProvider(provider);
      viewer.scene.requestRender();
    });

    return () => {
      cancelled = true;
      pointEntitiesRef.current.clear();
      dataSourceRef.current = null;
      viewerRef.current = null;
      if (!viewer.isDestroyed()) viewer.destroy();
    };
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    const dataSource = dataSourceRef.current;
    if (!viewer || !dataSource || !record) return;
    dataSource.entities.removeAll();
    pointEntitiesRef.current.clear();

    const allowedIds = new Set(record.aircraftIds.filter(id => {
      if (aircraftId !== "ALL" && String(id) !== aircraftId) return false;
      if (groupId === "ALL") return true;
      return record.snapshots.some(snapshot => snapshot.aircraft.some(member =>
        member.id === id && String(member.swarmId ?? "UNASSIGNED") === groupId));
    }));
    const drawFullTracks = allowedIds.size <= 150 || aircraftId !== "ALL" || groupId !== "ALL";

    const allCoordinates = [];
    for (const id of allowedIds) {
      const track = (drawFullTracks ? record.snapshots : record.snapshots.slice(0, 1))
        .map(snapshot => snapshot.aircraft.find(member => member.id === id))
        .filter(Boolean);
      if (!track.length) continue;
      const positions = track.map(member => {
        allCoordinates.push(member.coordinates);
        return replayPosition(member);
      });
      const color = colorForId(id);
      if (positions.length > 1) {
        dataSource.entities.add({
          id: `track-${id}`,
          polyline: {
            positions,
            width: 2,
            material: color.withAlpha(0.75),
            depthFailMaterial: color.withAlpha(0.3),
          },
        });
      }
      const point = dataSource.entities.add({
        id: `aircraft-${id}`,
        position: positions[0],
        point: {
          pixelSize: 9,
          color,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 1,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: track[0].name || `UNIT-${id}`,
          font: "10px monospace",
          fillColor: color,
          showBackground: true,
          backgroundColor: Cesium.Color.BLACK.withAlpha(0.75),
          pixelOffset: new Cesium.Cartesian2(10, -10),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      pointEntitiesRef.current.set(id, point);
    }

    if (allCoordinates.length) {
      const lats = allCoordinates.map(point => point[0]);
      const lngs = allCoordinates.map(point => point[1]);
      const pad = 0.01;
      viewer.camera.setView({
        destination: Cesium.Rectangle.fromDegrees(
          Math.min(...lngs) - pad,
          Math.min(...lats) - pad,
          Math.max(...lngs) + pad,
          Math.max(...lats) + pad,
        ),
      });
    }
    viewer.scene.requestRender();
  }, [record, groupId, aircraftId, record?.snapshots.length]);

  useEffect(() => {
    const viewer = viewerRef.current;
    const sample = record?.snapshots[sampleIndex];
    if (!viewer || !sample) return;
    const byId = new Map(sample.aircraft.map(member => [member.id, member]));
    for (const [id, entity] of pointEntitiesRef.current) {
      const member = byId.get(id);
      entity.show = Boolean(member);
      if (member) entity.position = replayPosition(member);
    }
    viewer.scene.requestRender();
  }, [record, sampleIndex]);

  return <div ref={containerRef} className="mission-replay-map" aria-label="Isolated mission replay map"/>;
}

export default function MissionHistoryPanel({ timeline }) {
  const records = timeline?.records ?? [];
  const [recordKey, setRecordKey] = useState(records[0]?.key ?? "");
  const [sampleIndex, setSampleIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [groupId, setGroupId] = useState("ALL");
  const [aircraftId, setAircraftId] = useState("ALL");
  const [eventType, setEventType] = useState("ALL");
  const [eventSeverity, setEventSeverity] = useState("ALL");
  const [eventQuery, setEventQuery] = useState("");

  const record = records.find(item => item.key === recordKey) ?? records[0] ?? null;
  const snapshots = record?.snapshots ?? [];
  const sample = snapshots[sampleIndex] ?? null;

  useEffect(() => {
    if (!record && records[0]) setRecordKey(records[0].key);
  }, [record, records]);

  useEffect(() => {
    setSampleIndex(0);
    setPlaying(false);
    setGroupId("ALL");
    setAircraftId("ALL");
    setEventType("ALL");
    setEventSeverity("ALL");
    setEventQuery("");
  }, [record?.key]);

  useEffect(() => {
    if (!playing || snapshots.length < 2) return undefined;
    const timer = window.setTimeout(() => {
      setSampleIndex(index => {
        if (index >= snapshots.length - 1) {
          setPlaying(false);
          return index;
        }
        return index + 1;
      });
    }, 1000 / speed);
    return () => window.clearTimeout(timer);
  }, [playing, sampleIndex, snapshots.length, speed]);

  const groupOptions = useMemo(() => {
    const ids = new Set();
    for (const snapshot of snapshots) for (const group of snapshot.groups) ids.add(String(group.id));
    return [...ids].sort();
  }, [snapshots]);

  const aircraftOptions = useMemo(() => {
    const byId = new Map();
    for (const snapshot of snapshots) {
      for (const member of snapshot.aircraft) {
        if (groupId === "ALL" || String(member.swarmId ?? "UNASSIGNED") === groupId) byId.set(member.id, member.name);
      }
    }
    return [...byId.entries()];
  }, [snapshots, groupId]);

  const visibleMembers = sample?.aircraft.filter(member =>
    (groupId === "ALL" || String(member.swarmId ?? "UNASSIGNED") === groupId)
    && (aircraftId === "ALL" || String(member.id) === aircraftId)) ?? [];
  const groupProgress = sample?.groups.find(group => String(group.id) === groupId)?.progress ?? null;
  const aircraftProgress = visibleMembers.length === 1 ? visibleMembers[0].progress : null;
  const recordEvents = record?.events ?? [];
  const eventTypes = [...new Set(recordEvents.map(event => event.type).filter(Boolean))].sort();
  const visibleEvents = recordEvents.filter(event => {
    if (aircraftId !== "ALL" && event.aircraftId != null && String(event.aircraftId) !== aircraftId) return false;
    if (groupId !== "ALL" && event.groupId != null && String(event.groupId ?? "UNASSIGNED") !== groupId) return false;
    if (eventType !== "ALL" && event.type !== eventType) return false;
    const severity = String(event.level ?? "info").toLowerCase();
    if (eventSeverity !== "ALL" && severity !== eventSeverity) return false;
    if (eventQuery && !String(event.message ?? "").toLowerCase().includes(eventQuery.toLowerCase())) return false;
    return true;
  });

  if (!record) {
    return <div className="sidebar-popup__empty">No mission history has been recorded in this session.</div>;
  }

  return (
    <div className="mission-history">
      <div className="mission-history__toolbar">
        <label>
          <span>Mission</span>
          <select value={record.key} onChange={event => setRecordKey(event.target.value)}>
            {records.map(item => (
              <option key={item.key} value={item.key}>
                {item.source} / {recordLabel(item)} / {item.status}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Group</span>
          <select value={groupId} onChange={event => { setGroupId(event.target.value); setAircraftId("ALL"); }}>
            <option value="ALL">All groups</option>
            {groupOptions.map(id => <option key={id} value={id}>{id === "UNASSIGNED" ? "Unassigned" : `SWARM-${id}`}</option>)}
          </select>
        </label>
        <label>
          <span>Aircraft</span>
          <select value={aircraftId} onChange={event => setAircraftId(event.target.value)}>
            <option value="ALL">All aircraft</option>
            {aircraftOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>

      <div className="mission-history__readouts">
        <div><span>Mission</span><strong>{Math.round((sample?.missionProgress ?? 0) * 100)}%</strong></div>
        <div><span>Group</span><strong>{groupProgress == null ? "ALL" : `${Math.round(groupProgress * 100)}%`}</strong></div>
        <div><span>Aircraft</span><strong>{aircraftProgress == null ? visibleMembers.length : `${Math.round(aircraftProgress * 100)}%`}</strong></div>
        <div><span>Recorded</span><strong>{formatDuration((sample?.timestamp ?? record.startedAt) - record.startedAt)}</strong></div>
      </div>

      <MissionReplayMap record={record} sampleIndex={sampleIndex} groupId={groupId} aircraftId={aircraftId}/>

      <div className="mission-replay-controls">
        <button type="button" onClick={() => setPlaying(value => !value)} disabled={snapshots.length < 2} title={playing ? "Pause replay" : "Play replay"}>
          <Icon name={playing ? "pause" : "play"} size={12}/>
          {playing ? "Pause" : "Play"}
        </button>
        <input
          type="range"
          min="0"
          max={Math.max(0, snapshots.length - 1)}
          value={sampleIndex}
          onChange={event => { setPlaying(false); setSampleIndex(Number(event.target.value)); }}
          aria-label="Replay time"
        />
        <span>{sample ? formatClock(sample.timestamp) : "--:--:--"}</span>
        <div className="mission-replay-speeds">
          {SPEEDS.map(value => (
            <button key={value} type="button" className={speed === value ? "active" : ""} onClick={() => setSpeed(value)}>{value}x</button>
          ))}
        </div>
      </div>

      <div className="mission-history__events">
        <div className="mission-history__section-title">Mission Events</div>
        <div className="mission-history__event-filters">
          <label>
            <span>Category</span>
            <select value={eventType} onChange={event => setEventType(event.target.value)}>
              <option value="ALL">All categories</option>
              {eventTypes.map(type => <option key={type} value={type}>{type.replaceAll("_", " ")}</option>)}
            </select>
          </label>
          <label>
            <span>Severity</span>
            <select value={eventSeverity} onChange={event => setEventSeverity(event.target.value)}>
              <option value="ALL">All severities</option>
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="danger">Critical</option>
            </select>
          </label>
          <label className="mission-history__event-search">
            <span>Search</span>
            <input value={eventQuery} onChange={event => setEventQuery(event.target.value)} placeholder="Filter event text"/>
          </label>
        </div>
        {[...visibleEvents].reverse().slice(0, 80).map((event, index) => (
          <div key={`${event.timestamp}-${index}`} className={`mission-history__event mission-history__event--${event.type.toLowerCase()}`}>
            <time>{formatClock(event.timestamp)}</time>
            <span>{event.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
