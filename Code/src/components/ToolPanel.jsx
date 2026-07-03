import { useState } from "react";

const TOOLS = [
  { id: "SELECT", label: "Select" },
  { id: "RULER", label: "Ruler" },
  { id: "TARGET", label: "Target" },
  { id: "DRAW", label: "Draw" },
];

// Collapsible tool panel (PRD UI-002) with an always-visible active-tool
// indicator (INT-005/USE-001). The Expander is a separate toggle, not part
// of the mutually-exclusive tool set, per Issue #25's own framing.
export default function ToolPanel({ activeTool, setActiveTool, expanderOpen, onToggleExpander }) {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div className={`tool-panel ${collapsed ? "tool-panel--collapsed" : ""}`}>
      <button className="tool-panel__collapse" onClick={() => setCollapsed((v) => !v)}>
        {collapsed ? "»" : "«"}
      </button>
      {!collapsed && (
        <>
          {TOOLS.map((t) => (
            <button
              key={t.id}
              className={`tool-panel__btn ${activeTool === t.id ? "tool-panel__btn--active" : ""}`}
              onClick={() => setActiveTool(t.id)}
            >
              {t.label}
            </button>
          ))}
          <div className="tool-panel__divider" />
          <button
            className={`tool-panel__btn ${expanderOpen ? "tool-panel__btn--active" : ""}`}
            onClick={onToggleExpander}
          >
            Expander
          </button>
        </>
      )}
    </div>
  );
}
