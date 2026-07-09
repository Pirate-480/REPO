const LABELS = {
  LINEAR: "Linear",
  CIRCLE: "Circle",
  AREA: "Polygon",
  ROUTE: "Route",
  POLYGON: "Polygon",
};

export default function SubModeBar({ modes, value, onChange }) {
  return (
    <div className="sub-mode-bar">
      {modes.map((m) => (
        <button
          key={m}
          className={`sub-mode-bar__btn ${value === m ? "sub-mode-bar__btn--active" : ""}`}
          onClick={() => onChange(m)}
        >
          {LABELS[m] ?? m}
        </button>
      ))}
    </div>
  );
}
