import { useState } from "react";

const TOOLS = [
  { id: "SELECT", label: "Select", title: "Select tool (click object or lasso-select UAVs)" },
  { id: "RULER", label: "Ruler", title: "Ruler tool (measure distance, radius, or polygon area)" },
  { id: "TARGET", label: "Target", title: "Target tool (place operational targets)" },
  { id: "DRAW", label: "Draw", title: "Drawing tool (create routes, polygon zones, or circular zones)" },
];

const MEASURE_MODES = ["LINEAR", "CIRCLE", "AREA"];
const DRAW_MODES = ["ROUTE", "POLYGON", "CIRCLE"];

export default function ToolPanel({
  activeTool,
  setActiveTool,
  expanderOpen,
  onToggleExpander,
  rulerMode,
  setRulerMode,
  drawMode,
  setDrawMode,
}) {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div className={`tool-panel ${collapsed ? "tool-panel--collapsed" : ""}`}>
      <button
        className="tool-panel__collapse"
        onClick={() => setCollapsed((v) => !v)}
        title={collapsed ? "Expand tool panel" : "Collapse tool panel"}
      >
        {collapsed ? "»" : "«"}
      </button>
      {collapsed ? (
        <div className="tool-badge" title={`${activeTool} active`}>
          {activeTool[0]}
        </div>
      ) : (
        <>
          {TOOLS.map((t) => (
            <div key={t.id} style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
              <button
                className={`tool-panel__btn ${activeTool === t.id ? "tool-panel__btn--active" : ""}`}
                onClick={() => setActiveTool(t.id)}
                title={t.title}
              >
                {t.label}
              </button>
              {activeTool === t.id && t.id === "RULER" && (
                <div className="tool-panel__sub-modes">
                  {MEASURE_MODES.map((mode) => (
                    <button
                      key={mode}
                      className={`tool-panel__sub-btn ${rulerMode === mode ? "tool-panel__sub-btn--active" : ""}`}
                      onClick={() => setRulerMode(mode)}
                      title={`Switch measurement to ${mode.toLowerCase()} mode`}
                    >
                      {mode[0] + mode.slice(1).toLowerCase()}
                    </button>
                  ))}
                </div>
              )}
              {activeTool === t.id && t.id === "DRAW" && (
                <div className="tool-panel__sub-modes">
                  {DRAW_MODES.map((mode) => (
                    <button
                      key={mode}
                      className={`tool-panel__sub-btn ${drawMode === mode ? "tool-panel__sub-btn--active" : ""}`}
                      onClick={() => setDrawMode(mode)}
                      title={`Switch drawing to ${mode.toLowerCase()} mode`}
                    >
                      {mode[0] + mode.slice(1).toLowerCase()}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          <div className="tool-panel__divider" />
          <button
            className={`tool-panel__btn ${expanderOpen ? "tool-panel__btn--active" : ""}`}
            onClick={onToggleExpander}
            title="Toggle execution timeline and tasks panel"
          >
            Expander
          </button>
        </>
      )}
    </div>
  );
}
