export const CHECKPOINT_MODES = Object.freeze([
  Object.freeze({ value: "PASS_THROUGH", label: "Smooth pass-through" }),
]);

export const DEFAULT_CHECKPOINT_MODE = "PASS_THROUGH";
// Was 250m — waypoints that far apart (routine for a multi-leg route) could
// get "captured" from nearly a leg away, cutting the corner instead of
// actually passing near the drawn point. Must stay in sync with the
// backend's own MISSION_DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M default (see
// config/CONFIG_REFERENCE.md's row for this constant).
export const DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M = 25;
export const MIN_CHECKPOINT_CAPTURE_RADIUS_M = 1;
export const MAX_CHECKPOINT_CAPTURE_RADIUS_M = 5_000;
export const MAX_MISSION_CEILING_MSL_M = 3_048;

const supportedCheckpointModes = new Set(CHECKPOINT_MODES.map(mode => mode.value));

export function checkpointCaptureRadiusError(rawRadius) {
  const radius = Number(rawRadius);
  if (!Number.isFinite(radius)) return "Checkpoint capture radius must be a number.";
  if (radius < MIN_CHECKPOINT_CAPTURE_RADIUS_M) {
    return `Checkpoint capture radius must be at least ${MIN_CHECKPOINT_CAPTURE_RADIUS_M} m.`;
  }
  if (radius > MAX_CHECKPOINT_CAPTURE_RADIUS_M) {
    return `Checkpoint capture radius must not exceed ${MAX_CHECKPOINT_CAPTURE_RADIUS_M.toLocaleString()} m.`;
  }
  return "";
}

export function missionCeilingMslError(rawCeiling) {
  if (rawCeiling == null || rawCeiling === "") return "";
  const ceiling = Number(rawCeiling);
  if (!Number.isFinite(ceiling)) return "Mission ceiling must be a number.";
  if (ceiling <= 0) return "Mission ceiling must be greater than 0 m MSL.";
  if (ceiling > MAX_MISSION_CEILING_MSL_M) {
    return `Mission ceiling must not exceed the ${MAX_MISSION_CEILING_MSL_M.toLocaleString()} m aircraft service ceiling.`;
  }
  return "";
}

export function normalizeMissionConstraints(constraints = {}) {
  const checkpointMode = constraints.checkpointMode ?? DEFAULT_CHECKPOINT_MODE;
  if (!supportedCheckpointModes.has(checkpointMode)) {
    throw new RangeError(`Unsupported checkpoint mode: ${checkpointMode}`);
  }

  const checkpointCaptureRadiusM = constraints.checkpointCaptureRadiusM
    ?? DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M;
  const radiusError = checkpointCaptureRadiusError(checkpointCaptureRadiusM);
  if (radiusError) throw new RangeError(radiusError);

  const missionCeilingMsl = constraints.missionCeilingMsl ?? null;
  const ceilingError = missionCeilingMslError(missionCeilingMsl);
  if (ceilingError) throw new RangeError(ceilingError);

  return {
    checkpointMode,
    checkpointCaptureRadiusM: Number(checkpointCaptureRadiusM),
    missionCeilingMsl: missionCeilingMsl == null || missionCeilingMsl === ""
      ? null
      : Number(missionCeilingMsl),
  };
}

export function missionConstraintsPayload(constraints = {}) {
  const normalized = normalizeMissionConstraints(constraints);
  const payload = {
    checkpoint_mode: normalized.checkpointMode,
    checkpoint_capture_radius_m: normalized.checkpointCaptureRadiusM,
  };
  if (normalized.missionCeilingMsl != null) {
    payload.mission_ceiling_msl = normalized.missionCeilingMsl;
  }
  return payload;
}

// Timeline tasks and backend command-history entries must retain an explicit
// null ceiling so duplicating/retrying a command can distinguish "no ceiling"
// from "use whatever ceiling happens to be selected in the UI later".
export function missionConstraintsRecord(constraints = {}) {
  const normalized = normalizeMissionConstraints(constraints);
  return {
    checkpoint_mode: normalized.checkpointMode,
    checkpoint_capture_radius_m: normalized.checkpointCaptureRadiusM,
    mission_ceiling_msl: normalized.missionCeilingMsl,
  };
}

export function missionConstraintsFromRecord(params = {}, fallback = {}) {
  const normalizedFallback = normalizeMissionConstraints(fallback);
  return normalizeMissionConstraints({
    checkpointMode: params.checkpoint_mode ?? normalizedFallback.checkpointMode,
    checkpointCaptureRadiusM: params.checkpoint_capture_radius_m
      ?? normalizedFallback.checkpointCaptureRadiusM,
    missionCeilingMsl: Object.prototype.hasOwnProperty.call(params, "mission_ceiling_msl")
      ? params.mission_ceiling_msl
      : normalizedFallback.missionCeilingMsl,
  });
}
