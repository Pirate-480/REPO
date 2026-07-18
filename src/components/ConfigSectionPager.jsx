import { useEffect, useState } from "react";
import Icon from "./icons/Icon.jsx";

const DEFAULT_VIEW_MODE = "PAGED";

function loadViewMode(storageKey) {
  if (typeof window === "undefined") return DEFAULT_VIEW_MODE;
  try {
    return window.localStorage.getItem(storageKey) === "SINGLE" ? "SINGLE" : DEFAULT_VIEW_MODE;
  } catch {
    return DEFAULT_VIEW_MODE;
  }
}

export default function ConfigSectionPager({ sections, storageKey, ariaLabel }) {
  const [viewMode, setViewMode] = useState(() => loadViewMode(storageKey));
  const [activeSectionId, setActiveSectionId] = useState(sections[0]?.id ?? "");
  const activeSection = sections.find(section => section.id === activeSectionId) ?? sections[0];
  const visibleSections = viewMode === "SINGLE" ? sections : activeSection ? [activeSection] : [];

  useEffect(() => {
    if (!sections.some(section => section.id === activeSectionId)) {
      setActiveSectionId(sections[0]?.id ?? "");
    }
  }, [activeSectionId, sections]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(storageKey, viewMode);
    } catch {
      // This is only a UI preference; blocked storage should not affect editing.
    }
  }, [storageKey, viewMode]);

  return (
    <div className={`config-pager config-pager--${viewMode.toLowerCase()}`}>
      <div className="config-pager__view-switch" role="group" aria-label={`${ariaLabel} layout`}>
        <button type="button" className={viewMode === "PAGED" ? "active" : ""} onClick={() => setViewMode("PAGED")}>Multi Page</button>
        <button type="button" className={viewMode === "SINGLE" ? "active" : ""} onClick={() => setViewMode("SINGLE")}>Single Page</button>
      </div>

      {viewMode === "PAGED" && (
        <div className="config-pager__tabs" role="tablist" aria-label={`${ariaLabel} pages`}>
          {sections.map(section => (
            <button
              key={section.id}
              type="button"
              role="tab"
              aria-selected={activeSection?.id === section.id}
              className={activeSection?.id === section.id ? "active" : ""}
              onClick={() => setActiveSectionId(section.id)}
            >
              {section.shortTitle || section.title}
            </button>
          ))}
        </div>
      )}

      <div className="config-pager__sections">
        {visibleSections.map((section, index) => (
          <div key={section.id}>
            {viewMode === "SINGLE" && index > 0 && <div className="sidebar-popup__divider"/>}
            <ConfigSection icon={section.icon} title={section.title}>
              {section.content}
            </ConfigSection>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ConfigSection({ icon, title, children }) {
  return (
    <div className="config-section">
      <div className="config-section__title"><Icon name={icon} size={11}/> {title}</div>
      {children}
    </div>
  );
}

export function DetailFormRow({ label, children, className = "" }) {
  return (
    <div className={`detail-form-row ${className}`.trim()}>
      {label && <div className="detail-form-row__label">{label}</div>}
      {children}
    </div>
  );
}
