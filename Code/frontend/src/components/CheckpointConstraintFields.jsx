import {
  CHECKPOINT_MODES,
  MAX_CHECKPOINT_CAPTURE_RADIUS_M,
  MIN_CHECKPOINT_CAPTURE_RADIUS_M,
} from "../config/missionConstraints.js";

export default function CheckpointConstraintFields({
  mode,
  radius,
  radiusError,
  onModeChange,
  onRadiusChange,
}) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 150px", gap: 8 }}>
      <label style={fieldLabelStyle}>
        <span>Checkpoint mode</span>
        <select
          aria-label="Checkpoint mode"
          value={mode}
          onChange={event => onModeChange(event.target.value)}
          style={inputStyle}
        >
          {CHECKPOINT_MODES.map(option => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      <label style={fieldLabelStyle}>
        <span>Capture radius (m)</span>
        <input
          aria-label="Checkpoint capture radius (m)"
          aria-invalid={radiusError ? "true" : undefined}
          type="number"
          min={MIN_CHECKPOINT_CAPTURE_RADIUS_M}
          max={MAX_CHECKPOINT_CAPTURE_RADIUS_M}
          step="5"
          value={radius}
          onChange={event => onRadiusChange(event.target.value)}
          style={inputStyle}
        />
      </label>
      <div style={{ gridColumn: "1 / -1", fontSize: 9, color: radiusError ? "var(--c-danger)" : "var(--c-muted)" }}>
        {radiusError || "The route may round an intermediate checkpoint inside this radius to preserve its minimum turn radius."}
      </div>
    </div>
  );
}

const fieldLabelStyle = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  color: "var(--c-muted)",
  fontSize: 9,
  fontWeight: 700,
  letterSpacing: ".06em",
  textTransform: "uppercase",
};

const inputStyle = {
  width: "100%",
  minWidth: 0,
  background: "rgba(0,15,40,0.8)",
  border: "1px solid var(--c-border)",
  borderRadius: 4,
  color: "var(--c-text)",
  fontSize: 12,
  fontFamily: "var(--font-ui)",
  padding: "6px 8px",
};
