// components/PointCoordinateList.jsx
// Shared live point editor for route, zone, and measurement details panels.
// The parent remains the source of truth: this component buffers only the row
// currently being typed, then writes accepted point edits straight through.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import { ellipsoidToOperatorMslMeters, operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import Icon from "./icons/Icon.jsx";

const EMPTY_POINTS = Object.freeze([]);
const COORDINATE_DECIMALS = 6;
const TERRAIN_CACHE_DECIMALS = 5;
const TERRAIN_SAMPLE_DEBOUNCE_MS = 180;
const TERRAIN_SAMPLE_CONCURRENCY = 3;

export default function PointCoordinateList({
  points,
  pointLabel = "Point",
  title = null,
  onCommitPoint,
  onRequestPinpoint = null,
  onGoToPoint = null,
  onInsertPoint = null,
  onDeletePoint = null,
  onMovePoint = null,
  showAltitude = true,
  maxHeight = 260,
  datumMode = DATUM_DISPLAY_MODE.COMBINED,
  viewer = null,
  showElevation = true,
}) {
  const safePoints = Array.isArray(points) ? points : EMPTY_POINTS;
  const commitPoint = useLatestCallback(onCommitPoint);
  const requestPinpoint = useLatestCallback(onRequestPinpoint);
  const goToPoint = useLatestCallback(onGoToPoint);
  const insertPoint = useLatestCallback(onInsertPoint);
  const deletePoint = useLatestCallback(onDeletePoint);
  const movePoint = useLatestCallback(onMovePoint);
  const elevations = usePointElevations(viewer, safePoints, showElevation);
  const hasCommit = typeof onCommitPoint === "function";
  const hasPinpoint = typeof onRequestPinpoint === "function";
  const hasGoTo = typeof onGoToPoint === "function";
  const hasInsert = typeof onInsertPoint === "function";
  const hasDelete = typeof onDeletePoint === "function";
  const hasMove = typeof onMovePoint === "function";
  const listStyle = useMemo(() => ({
    "--point-coordinate-list-max-height": typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight,
  }), [maxHeight]);
  const labelPrefix = String(pointLabel || "Point").toUpperCase();
  const headerTitle = title ?? `${labelPrefix}${safePoints.length === 1 ? "" : "S"} (${safePoints.length})`;

  return (
    <div className="point-coordinate-shell">
      <div className="point-coordinate-shell__header">
        <span>{headerTitle}</span>
      </div>

      <div className="point-coordinate-list" style={listStyle}>
        {safePoints.map((point, index) => (
          <MemoPointRow
            // Stable identity across insert/delete/reorder, when the caller
            // supplies one (see PointRow's own comment on why array index
            // alone isn't safe once the list can be structurally mutated) —
            // falls back to index for callers (e.g. RouteDetailsPanel) that
            // never mutate list structure, where index is a safe, stable key.
            key={point?.id ?? index}
            index={index}
            isFirst={index === 0}
            isLast={index === safePoints.length - 1}
            label={safePoints.length > 1 ? `${labelPrefix} ${index + 1}` : labelPrefix}
            lat={point?.lat}
            lng={point?.lng}
            altitude={point?.altitude}
            elevationSample={elevations[index] ?? null}
            hasCommit={hasCommit}
            hasPinpoint={hasPinpoint}
            hasGoTo={hasGoTo}
            hasInsert={hasInsert}
            hasDelete={hasDelete}
            hasMove={hasMove}
            onCommit={commitPoint}
            onPinpoint={requestPinpoint}
            onGoTo={goToPoint}
            onInsert={insertPoint}
            onDelete={deletePoint}
            onMove={movePoint}
            showAltitude={showAltitude}
            datumMode={datumMode}
            showElevation={showElevation}
            viewer={viewer}
          />
        ))}
      </div>
    </div>
  );
}

// Each row keeps local uncommitted draft state (usePointDraft's useState)
// tied to its component instance, which React identifies by the `key` prop
// set in the .map() above. When a caller only ever appends/edits in place
// (RouteDetailsPanel today), index is a perfectly stable key. But once a
// caller can insert/delete/reorder (MissionRouteEditPanel), every row after
// the mutation point shifts to a new index while keeping the SAME logical
// point identity — if index were still the key, React would reuse an
// existing row's component instance (and any in-progress unsaved edit in
// it) for what is now a *different* point. That's why insert/delete/reorder
// callers must supply a stable `point.id` (see the `key` above); this
// component itself doesn't need to know about ids beyond that.
function PointRow({
  index,
  isFirst,
  isLast,
  label,
  lat,
  lng,
  altitude,
  elevationSample,
  hasCommit,
  hasPinpoint,
  hasGoTo,
  hasInsert,
  hasDelete,
  hasMove,
  onCommit,
  onPinpoint,
  onGoTo,
  onInsert,
  onDelete,
  onMove,
  showAltitude,
  datumMode,
  showElevation,
  viewer,
}) {
  const draft = usePointDraft({
    index,
    lat,
    lng,
    altitude,
    datumMode,
    showAltitude,
    canCommit: hasCommit,
    onCommit,
  });
  const [confirmArmed, triggerConfirm] = useConfirmAction(draft.commit);
  const canUpdate = draft.isDirty && draft.validation.valid && hasCommit;
  const validationTitle = draft.validation.message || `Update ${label.toLowerCase()}`;
  const rowClassName = [
    "point-coordinate-row",
    draft.isDirty ? "is-dirty" : "",
    draft.isDirty && !draft.validation.valid ? "has-error" : "",
  ].filter(Boolean).join(" ");
  const livePoint = useMemo(() => ({ lat, lng, altitude }), [lat, lng, altitude]);
  const groundText = elevationSample?.elevation
    ? formatGroundElevation(elevationSample.elevation, datumMode)
    : "N/A";
  const hasGround = showElevation && viewer;
  const hasMeta = hasGround || showAltitude;
  const labelParts = useMemo(() => pointLabelParts(label), [label]);

  return (
    <article className={rowClassName}>
      <div className="point-coordinate-row__grid">
        <div className="point-coordinate-cell point-coordinate-cell--point">
          <strong className="point-coordinate-row__point-title">
            <span>{labelParts.prefix}</span>
            {labelParts.suffix && <b>{labelParts.suffix}</b>}
          </strong>
        </div>

        <PointInput
          label="Lat"
          value={draft.display.lat}
          invalid={!!draft.validation.fieldErrors.lat}
          title={draft.validation.fieldErrors.lat || "Latitude"}
          ariaLabel={`${label} latitude`}
          cellClassName="point-coordinate-cell--lat"
          onChange={value => draft.setField("lat", value)}
        />
        <PointInput
          label="Lon"
          value={draft.display.lng}
          invalid={!!draft.validation.fieldErrors.lng}
          title={draft.validation.fieldErrors.lng || "Longitude"}
          ariaLabel={`${label} longitude`}
          cellClassName="point-coordinate-cell--lon"
          onChange={value => draft.setField("lng", value)}
        />

        <div className="point-coordinate-cell point-coordinate-cell--actions">
          {hasGoTo && (
            <button
              type="button"
              className="point-coordinate-row__icon-btn"
              onClick={() => onGoTo(index, livePoint)}
              title={`Focus camera on ${label.toLowerCase()}`}
              aria-label={`Focus camera on ${label.toLowerCase()}`}
            >
              <Icon name="locate" size={12}/>
            </button>
          )}
          {hasPinpoint && (
            <button
              type="button"
              className="point-coordinate-row__icon-btn"
              onClick={() => onPinpoint(index)}
              title={`Pin ${label.toLowerCase()} on map`}
              aria-label={`Pin ${label.toLowerCase()} on map`}
            >
              <Icon name="target" size={12}/>
            </button>
          )}
          {hasMove && (
            <>
              <button
                type="button"
                className="point-coordinate-row__icon-btn"
                onClick={() => onMove(index, -1)}
                disabled={isFirst}
                title={`Move ${label.toLowerCase()} up`}
                aria-label={`Move ${label.toLowerCase()} up`}
              >
                <Icon name="chevron-up" size={12}/>
              </button>
              <button
                type="button"
                className="point-coordinate-row__icon-btn"
                onClick={() => onMove(index, 1)}
                disabled={isLast}
                title={`Move ${label.toLowerCase()} down`}
                aria-label={`Move ${label.toLowerCase()} down`}
              >
                <Icon name="chevron-down" size={12}/>
              </button>
            </>
          )}
          {hasInsert && (
            <button
              type="button"
              className="point-coordinate-row__icon-btn"
              onClick={() => onInsert(index)}
              title={`Insert a waypoint after ${label.toLowerCase()}`}
              aria-label={`Insert a waypoint after ${label.toLowerCase()}`}
            >
              <Icon name="plus" size={12}/>
            </button>
          )}
          {hasDelete && (
            <button
              type="button"
              className="point-coordinate-row__icon-btn point-coordinate-row__icon-btn--danger"
              onClick={() => onDelete(index)}
              title={`Delete ${label.toLowerCase()}`}
              aria-label={`Delete ${label.toLowerCase()}`}
            >
              <Icon name="close" size={12}/>
            </button>
          )}
        </div>

        {hasMeta && (
          <>
            {hasGround && (
              <div className={`point-coordinate-cell point-coordinate-cell--metric point-coordinate-cell--ground${showAltitude ? "" : " is-wide"}`}>
                <span>Ground</span>
                <strong>{groundText}</strong>
              </div>
            )}

            {showAltitude && (
              <label className={`point-coordinate-cell point-coordinate-cell--field point-coordinate-cell--altitude-msl${draft.validation.fieldErrors.altitudeMsl ? " has-error" : ""}`}>
                <span>Alt MSL</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  className="point-coordinate-cell__input"
                  value={draft.display.altitudeMsl}
                  onChange={event => draft.setField("altitudeMsl", event.target.value)}
                  title={draft.validation.fieldErrors.altitudeMsl || "Altitude above mean sea level in meters"}
                  aria-label={`${label} altitude MSL`}
                  aria-invalid={draft.validation.fieldErrors.altitudeMsl ? "true" : undefined}
                />
              </label>
            )}

            {showAltitude && (
              <label className={`point-coordinate-cell point-coordinate-cell--field point-coordinate-cell--altitude-wgs84${draft.validation.fieldErrors.altitudeWgs84 ? " has-error" : ""}`}>
                <span>Alt WGS84</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  className="point-coordinate-cell__input"
                  value={draft.display.altitudeWgs84}
                  onChange={event => draft.setField("altitudeWgs84", event.target.value)}
                  title={draft.validation.fieldErrors.altitudeWgs84 || "WGS84 height in meters"}
                  aria-label={`${label} altitude WGS84`}
                  aria-invalid={draft.validation.fieldErrors.altitudeWgs84 ? "true" : undefined}
                />
              </label>
            )}

            {showAltitude && (
              <div className="point-coordinate-cell point-coordinate-cell--datum">
                <span>Datum</span>
                <strong>{altitudeDatumText()}</strong>
              </div>
            )}
          </>
        )}

        {draft.isDirty && (
          <div className="point-coordinate-cell point-coordinate-cell--edit">
            <button
              type="button"
              className="btn point-coordinate-row__update-btn"
              onClick={triggerConfirm}
              disabled={!canUpdate}
              title={validationTitle}
            >
              <Icon name="check" size={11}/>
              {confirmArmed ? "Confirm" : "Update"}
            </button>
            <button
              type="button"
              className="point-coordinate-row__discard-btn"
              onClick={draft.cancel}
              title="Discard edit"
              aria-label={`Discard edit for ${label.toLowerCase()}`}
            >
              <Icon name="close" size={11}/>
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

const MemoPointRow = memo(PointRow, (previous, next) => (
  previous.index === next.index
  && previous.isFirst === next.isFirst
  && previous.isLast === next.isLast
  && previous.label === next.label
  && Object.is(previous.lat, next.lat)
  && Object.is(previous.lng, next.lng)
  && Object.is(previous.altitude, next.altitude)
  && previous.elevationSample === next.elevationSample
  && previous.hasCommit === next.hasCommit
  && previous.hasPinpoint === next.hasPinpoint
  && previous.hasGoTo === next.hasGoTo
  && previous.hasInsert === next.hasInsert
  && previous.hasDelete === next.hasDelete
  && previous.hasMove === next.hasMove
  && previous.showAltitude === next.showAltitude
  && previous.datumMode === next.datumMode
  && previous.showElevation === next.showElevation
  && previous.viewer === next.viewer
));

function PointInput({ label, value, invalid, title, ariaLabel, cellClassName = "", onChange }) {
  return (
    <label className={`point-coordinate-cell point-coordinate-cell--field ${cellClassName}${invalid ? " has-error" : ""}`.trim()}>
      <span>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        step="any"
        className="point-coordinate-cell__input"
        value={value}
        onChange={event => onChange(event.target.value)}
        title={title}
        aria-label={ariaLabel}
        aria-invalid={invalid ? "true" : undefined}
      />
    </label>
  );
}

function usePointDraft({ index, lat, lng, altitude, datumMode, showAltitude, canCommit, onCommit }) {
  const [draft, setDraft] = useState(null);
  const presentedLive = useMemo(
    () => toPresentedLivePoint(lat, lng, altitude, datumMode),
    [altitude, datumMode, lat, lng],
  );
  const display = draft ?? presentedLive;
  const validation = useMemo(
    () => validateDisplayPoint(display, showAltitude, presentedLive),
    [display, presentedLive, showAltitude],
  );
  const isDirty = draft != null && !sameDisplayPoint(draft, presentedLive);
  const setField = useCallback((field, value) => {
    setDraft(current => updateDraftField(current ?? presentedLive, field, value));
  }, [presentedLive]);
  const cancel = useCallback(() => setDraft(null), []);
  const commit = useCallback(() => {
    if (!canCommit || !isDirty || !validation.valid) return false;
    const accepted = onCommit(index, {
      lat: validation.lat,
      lng: validation.lng,
      altitude: validation.altitudeMsl,
    });
    if (accepted !== false) setDraft(null);
    return accepted;
  }, [canCommit, index, isDirty, onCommit, validation]);

  return { display, validation, isDirty, setField, cancel, commit };
}

function usePointElevations(viewer, points, enabled) {
  const [samplesByIndex, setSamplesByIndex] = useState([]);
  const requestSequenceRef = useRef(0);
  const providerRef = useRef(null);
  const cacheRef = useRef(new Map());
  const provider = viewer?.terrainProvider ?? null;
  const coordinateSignature = buildTerrainCoordinateSignature(points);

  useEffect(() => {
    const requestId = ++requestSequenceRef.current;
    if (providerRef.current !== provider) {
      providerRef.current = provider;
      cacheRef.current = new Map();
    }
    const entries = parseTerrainCoordinateSignature(coordinateSignature);

    if (!viewer || !enabled) {
      setSamplesByIndex(previous => previous.length === 0 ? previous : []);
      return undefined;
    }

    const missingByKey = new Map();
    entries.forEach(entry => {
      if (!entry || cacheRef.current.has(entry.key)) return;
      const queued = missingByKey.get(entry.key);
      if (queued) queued.indices.push(entry.index);
      else missingByKey.set(entry.key, { ...entry, indices: [entry.index] });
    });

    setSamplesByIndex(previous => {
      let changed = previous.length !== entries.length;
      const next = Array(entries.length).fill(null);

      entries.forEach(entry => {
        if (!entry) return;
        const cached = cacheRef.current.get(entry.key);
        if (cached) {
          next[entry.index] = cached;
        } else if (previous[entry.index]?.key === entry.key) {
          next[entry.index] = previous[entry.index];
        } else {
          next[entry.index] = { key: entry.key, elevation: null };
        }
        if (next[entry.index] !== previous[entry.index]) changed = true;
      });

      return changed ? next : previous;
    });

    const missingEntries = [...missingByKey.values()];
    if (missingEntries.length === 0) return undefined;

    let cancelled = false;
    let cursor = 0;
    const timerId = setTimeout(() => {
      const workerCount = Math.min(TERRAIN_SAMPLE_CONCURRENCY, missingEntries.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (!cancelled && cursor < missingEntries.length) {
          const entry = missingEntries[cursor];
          cursor += 1;
          const sample = await sampleTerrainHeight(viewer, [entry.lat, entry.lng]);
          if (cancelled || requestId !== requestSequenceRef.current) return;
          const nextSample = {
            key: entry.key,
            elevation: sample.status === TERRAIN_SAMPLE_STATUS.AVAILABLE
              ? {
                  msl: sample.orthometricHeightMeters,
                  ellipsoid: sample.ellipsoidHeightMeters,
                }
              : null,
          };
          cacheRef.current.set(entry.key, nextSample);
          setSamplesByIndex(previous => {
            let changed = false;
            const next = previous.slice();
            entry.indices.forEach(index => {
              if (next[index]?.key === entry.key) {
                next[index] = nextSample;
                changed = true;
              }
            });
            return changed ? next : previous;
          });
        }
      });
      void Promise.all(workers);
    }, TERRAIN_SAMPLE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timerId);
    };
  }, [coordinateSignature, enabled, provider, viewer]);

  return samplesByIndex;
}

function useLatestCallback(callback) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  return useCallback((...args) => {
    if (typeof callbackRef.current !== "function") return undefined;
    return callbackRef.current(...args);
  }, []);
}

function toPresentedLivePoint(lat, lng, altitude, datumMode) {
  const numericLat = Number(lat);
  const numericLng = Number(lng);
  const numericAltitudeMsl = Number(altitude);
  const ellipsoidAltitude = operatorMslToEllipsoidMeters(numericAltitudeMsl, numericLat, numericLng);
  const altitudeMsl = formatAltitudeInput(numericAltitudeMsl);
  const altitudeWgs84 = ellipsoidAltitude != null
    ? formatAltitudeInput(ellipsoidAltitude)
    : altitudeMsl;

  return {
    lat: formatCoordinateInput(numericLat),
    lng: formatCoordinateInput(numericLng),
    altitudeMsl,
    altitudeWgs84,
    altitudeSource: datumMode === DATUM_DISPLAY_MODE.WGS84 ? "wgs84" : "msl",
  };
}

function validateDisplayPoint(display, showAltitude, presentedLive) {
  const fieldErrors = {};
  const lat = parseInputNumber(display.lat);
  const lng = parseInputNumber(display.lng);
  const altitudeMsl = showAltitude
    ? parseInputNumber(display.altitudeMsl)
    : parseInputNumber(presentedLive.altitudeMsl) || 0;
  const altitudeWgs84 = showAltitude
    ? parseInputNumber(display.altitudeWgs84)
    : parseInputNumber(presentedLive.altitudeWgs84) || 0;

  if (!Number.isFinite(lat)) fieldErrors.lat = "Latitude must be a number";
  else if (lat < -90 || lat > 90) fieldErrors.lat = "Latitude must be between -90 and 90";

  if (!Number.isFinite(lng)) fieldErrors.lng = "Longitude must be a number";
  else if (lng < -180 || lng > 180) fieldErrors.lng = "Longitude must be between -180 and 180";

  if (showAltitude && !Number.isFinite(altitudeMsl)) {
    fieldErrors.altitudeMsl = "MSL altitude must be a number";
  }
  if (showAltitude && !Number.isFinite(altitudeWgs84)) {
    fieldErrors.altitudeWgs84 = "WGS84 altitude must be a number";
  }

  const message = fieldErrors.lat || fieldErrors.lng || fieldErrors.altitudeMsl || fieldErrors.altitudeWgs84 || "";
  return {
    valid: !message,
    message,
    fieldErrors,
    lat,
    lng,
    altitudeMsl: Number.isFinite(altitudeMsl) ? altitudeMsl : 0,
    altitudeWgs84: Number.isFinite(altitudeWgs84) ? altitudeWgs84 : 0,
  };
}

function sameDisplayPoint(a, b) {
  return String(a.lat) === String(b.lat)
    && String(a.lng) === String(b.lng)
    && String(a.altitudeMsl) === String(b.altitudeMsl)
    && String(a.altitudeWgs84) === String(b.altitudeWgs84);
}

function updateDraftField(current, field, value) {
  const next = { ...current, [field]: value };
  if (field === "altitudeMsl") {
    next.altitudeSource = "msl";
    syncAltitudeFromMsl(next);
  } else if (field === "altitudeWgs84") {
    next.altitudeSource = "wgs84";
    syncAltitudeFromWgs84(next);
  } else if (field === "lat" || field === "lng") {
    if (next.altitudeSource === "wgs84") syncAltitudeFromWgs84(next);
    else syncAltitudeFromMsl(next);
  }
  return next;
}

function syncAltitudeFromMsl(draft) {
  const altitudeMsl = parseInputNumber(draft.altitudeMsl);
  const lat = parseInputNumber(draft.lat);
  const lng = parseInputNumber(draft.lng);
  if (!Number.isFinite(altitudeMsl) || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
  const altitudeWgs84 = operatorMslToEllipsoidMeters(altitudeMsl, lat, lng);
  if (altitudeWgs84 != null) draft.altitudeWgs84 = formatAltitudeInput(altitudeWgs84);
}

function syncAltitudeFromWgs84(draft) {
  const altitudeWgs84 = parseInputNumber(draft.altitudeWgs84);
  const lat = parseInputNumber(draft.lat);
  const lng = parseInputNumber(draft.lng);
  if (!Number.isFinite(altitudeWgs84) || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
  const altitudeMsl = ellipsoidToOperatorMslMeters(altitudeWgs84, lat, lng);
  if (altitudeMsl != null) draft.altitudeMsl = formatAltitudeInput(altitudeMsl);
}

function formatCoordinateInput(value) {
  return Number.isFinite(value) ? value.toFixed(COORDINATE_DECIMALS) : "";
}

function formatAltitudeInput(value) {
  if (!Number.isFinite(value)) return "0";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

function parseInputNumber(value) {
  if (value === "" || value == null) return NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function altitudeDatumText() {
  return "MSL EGM96 | WGS84 h";
}

function formatGroundElevation(elevation, datumMode) {
  if (datumMode === DATUM_DISPLAY_MODE.WGS84) {
    return elevation.ellipsoid == null ? "N/A" : `${Math.round(elevation.ellipsoid)} m`;
  }
  if (datumMode === DATUM_DISPLAY_MODE.EGM96) {
    return elevation.msl == null ? "N/A" : `${Math.round(elevation.msl)} m`;
  }
  if (elevation.msl == null || elevation.ellipsoid == null) return "N/A";
  return `${Math.round(elevation.msl)} / ${Math.round(elevation.ellipsoid)} m`;
}

function pointLabelParts(label) {
  const match = String(label).match(/^(.*?)(?:\s+(\d+))?$/);
  return {
    prefix: match?.[1] || label,
    suffix: match?.[2] || "",
  };
}

function terrainCacheKey(lat, lng) {
  return `${lat.toFixed(TERRAIN_CACHE_DECIMALS)},${lng.toFixed(TERRAIN_CACHE_DECIMALS)}`;
}

function buildTerrainCoordinateSignature(points) {
  return points.map((point, index) => {
    const lat = Number(point?.lat);
    const lng = Number(point?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return `${index};invalid`;
    return `${index};${lat};${lng};${terrainCacheKey(lat, lng)}`;
  }).join("|");
}

function parseTerrainCoordinateSignature(signature) {
  if (!signature) return [];
  return signature.split("|").map(chunk => {
    const [indexText, latText, lngText, key] = chunk.split(";");
    const index = Number(indexText);
    const lat = Number(latText);
    const lng = Number(lngText);
    if (!Number.isInteger(index) || !Number.isFinite(lat) || !Number.isFinite(lng) || !key) {
      return null;
    }
    return { index, lat, lng, key };
  });
}
