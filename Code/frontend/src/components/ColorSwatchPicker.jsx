// components/ColorSwatchPicker.jsx
// Bounded color picker — a row of curated swatch buttons. Replaces the
// native <input type="color"> previously used by ZoneDetailsPanel.jsx and
// TargetDetailsPanel.jsx, which let an operator paint ANY zone (including
// no-fly/hazard zones) or target an arbitrary, unbounded RGB value with no
// semantic meaning. Visual pattern matches the icon-picker buttons already
// used a few rows above in ZoneDetailsPanel.jsx (bordered/highlighted
// active state) so this reads as the same design language, not a new one.
//
// `swatches[].value` must be a literal color string (hex or hsl()), NOT a
// var(--c-*) reference — both ZoneDrawLayer.jsx and TargetLayer.jsx pass
// this value straight into Cesium.Color.fromCssColorString()/a Canvas2D
// fillStyle, neither of which can resolve CSS custom properties.
export default function ColorSwatchPicker({ value, onChange, swatches }) {
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {swatches.map(swatch => {
        const active = typeof value === "string" && value.toLowerCase() === swatch.value.toLowerCase();
        return (
          <button
            key={swatch.value}
            type="button"
            onClick={() => onChange(swatch.value)}
            title={swatch.label}
            aria-label={swatch.label}
            aria-pressed={active}
            style={{
              width: 26, height: 26, borderRadius: 5, cursor: "pointer", padding: 0,
              background: swatch.value,
              border: active ? "2px solid var(--c-accent)" : "1px solid var(--c-border)",
              boxShadow: active ? "0 0 0 2px rgba(0,204,224,.35)" : "none",
            }}
          />
        );
      })}
    </div>
  );
}
