// HudBar — persistent bottom status strip (PRD UI-008).
// Shows active tool, selection state and WebSocket connection status at all
// times, including while tool panel is collapsed and while panels are open.
export default function HudBar({ activeTool, drawMode, rulerMode, selectedCount }) {
  const toolLabel = {
    SELECT: "Select",
    RULER:  "Ruler",
    TARGET: "Target",
    DRAW:   "Draw",
  }[activeTool] ?? activeTool;

  const subLabel =
    activeTool === "RULER" ? ` › ${rulerMode[0] + rulerMode.slice(1).toLowerCase()}`
    : activeTool === "DRAW"  ? ` › ${drawMode[0] + drawMode.slice(1).toLowerCase()}`
    : "";

  return (
    <div className="hud-bar">
      <div className="hud-bar__seg">
        <span className="hud-bar__label">Tool</span>
        <span className="hud-bar__value">{toolLabel}{subLabel}</span>
      </div>

      {selectedCount > 0 && (
        <div className="hud-bar__seg">
          <span className="hud-bar__label">Selected</span>
          <span className="hud-bar__value">
            {selectedCount} UAV{selectedCount !== 1 ? "s" : ""}
          </span>
        </div>
      )}

      <div className="hud-bar__conn">
        <div className="hud-bar__dot" title="Simulator not yet connected (Week 3)" />
        <span>Simulator: Mock (Week 3)</span>
      </div>
    </div>
  );
}
