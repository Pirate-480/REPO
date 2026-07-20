import { useState } from "react";

export default function DisclosureSection({
  title,
  children,
  className = "",
  toggleClassName = "",
  contentClassName = "",
  defaultOpen = true,
  leadingAction = null,
}) {
  const [expanded, setExpanded] = useState(defaultOpen);

  return (
    <section className={`disclosure-section ${expanded ? "is-open" : ""} ${className}`.trim()}>
      <div className="disclosure-section__header">
        {leadingAction && <div className="disclosure-section__leading-action">{leadingAction}</div>}
        <button
          type="button"
          className={`disclosure-section__toggle ${toggleClassName}`.trim()}
          aria-expanded={expanded}
          onClick={() => setExpanded(current => !current)}
        >
          <span className="disclosure-section__label">{title}</span>
          <span className="disclosure-section__arrow" aria-hidden="true"/>
        </button>
      </div>
      {expanded && (
        <div className={`disclosure-section__content ${contentClassName}`.trim()}>
          {children}
        </div>
      )}
    </section>
  );
}
