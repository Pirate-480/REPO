// components/RegionFilterPicker.jsx
// Shared "which regions may this layer fetch real data for" picker — used
// for both Terrain Filtering and Airport Filtering (see hudConfig.js's
// terrainRegionFilter/airportRegionFilter, engine/regionFilter.js). Presets
// come from config/regionBounds.js; custom areas are existing drawingStore
// zones the operator has already drawn, picked by name — reuses the
// zone-drawing tool instead of a new drawing mode built just for this.
import { memo, useMemo, useState } from "react";
import { PRESET_REGIONS, REGION_KIND } from "../config/regionBounds.js";
import { ZONE_KIND_DEFAULTS, ZONE_KIND_LABELS, zoneKindOf } from "../config/zoneKinds.js";
import DisclosureSection from "./DisclosureSection.jsx";
import Icon from "./icons/Icon.jsx";

const KIND_LABELS = {
  [REGION_KIND.CONTINENT]: "Continents",
  [REGION_KIND.REGION]: "Regions",
  [REGION_KIND.COUNTRY]: "Countries",
};
// One icon per region granularity (broadest to narrowest) plus custom drawn
// areas — gives each section a scannable identity instead of four
// identical-looking disclosure headers differing only in label text.
const KIND_ICONS = {
  [REGION_KIND.CONTINENT]: "globe",
  [REGION_KIND.REGION]: "layers",
  [REGION_KIND.COUNTRY]: "marker-pin",
};
const KIND_ORDER = [REGION_KIND.COUNTRY, REGION_KIND.REGION, REGION_KIND.CONTINENT];

function matchesQuery(label, query) {
  return !query || label.toLowerCase().includes(query);
}

function zoneLabel(zone) {
  return zone.properties?.name || zone.id;
}

function SectionHeading({ icon, label, count }) {
  return (
    <span className="region-filter-picker__section-title">
      <Icon name={icon} size={11} className="region-filter-picker__section-icon"/>
      {label}
      {count > 0 && <span className="region-filter-picker__count-badge">{count}</span>}
    </span>
  );
}

// A checkbox styled to match the app's own control language (see
// .toggle-switch) instead of the browser's default checkbox chrome, which
// reads as generic/unstyled next to everything else in this HUD. The real
// <input> stays present and functional (checked/onChange, keyboard focus,
// screen readers) but carries NO visual styling of its own — it's fully
// transparent, absolutely positioned over the wrapper <span>, click target
// only. All visible styling (border/background/icon) lives on that
// wrapper span instead, toggled by an explicit `is-checked` class from
// this same `checked` prop.
//
// This split is deliberate, not stylistic: `<input type="checkbox">` with
// appearance:none has a real, confirmed Chromium repaint bug where
// background-color changes driven by a classList/className update don't
// reliably repaint (verified on a raw element with zero React involved —
// checked/className/localStorage all update correctly, only the paint
// doesn't). Plain elements like this wrapper span don't have that bug, so
// moving the visual styling off the actual <input> and onto a non-form-
// control sibling sidesteps it entirely rather than working around it.
function Checkbox({ checked, onChange, ariaLabel }) {
  return (
    <span className={`region-filter-picker__checkbox ${checked ? "is-checked" : ""}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        aria-label={ariaLabel}
        className="region-filter-picker__checkbox-input"
      />
      <Icon name="check" size={9} className="region-filter-picker__checkbox-icon"/>
    </span>
  );
}

function RegionFilterPicker({ filter, onChange, zones = [] }) {
  const { enabled, presetIds, customAreaIds } = filter;
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLowerCase();

  const togglePreset = (id) => {
    const next = presetIds.includes(id) ? presetIds.filter(p => p !== id) : [...presetIds, id];
    onChange({ ...filter, presetIds: next });
  };
  const toggleCustomArea = (id) => {
    const next = customAreaIds.includes(id) ? customAreaIds.filter(c => c !== id) : [...customAreaIds, id];
    onChange({ ...filter, customAreaIds: next });
  };
  const selectAllPresets = (ids) => {
    const additions = ids.filter(id => !presetIds.includes(id));
    if (additions.length > 0) onChange({ ...filter, presetIds: [...presetIds, ...additions] });
  };
  const clearPresets = (ids) => {
    const removeSet = new Set(ids);
    onChange({ ...filter, presetIds: presetIds.filter(id => !removeSet.has(id)) });
  };
  const selectAllCustomAreas = (ids) => {
    const additions = ids.filter(id => !customAreaIds.includes(id));
    if (additions.length > 0) onChange({ ...filter, customAreaIds: [...customAreaIds, ...additions] });
  };
  const clearCustomAreas = (ids) => {
    const removeSet = new Set(ids);
    onChange({ ...filter, customAreaIds: customAreaIds.filter(id => !removeSet.has(id)) });
  };
  const clearAllSelections = () => onChange({ ...filter, presetIds: [], customAreaIds: [] });

  const selectedCount = presetIds.length + customAreaIds.length;

  // Every currently-active selection, resolved to a display label, so the
  // operator can see (and remove) the whole set at a glance without opening
  // every section — the alternative is scrolling through up to ~45 preset
  // checkboxes plus every drawn zone to reconstruct what's actually active.
  // Deliberately plain data (id/kind/label), NOT closures over
  // togglePreset/toggleCustomArea: those close over `filter`, and this
  // memo's deps (presetIds/customAreaIds/zones) don't change when only
  // `filter.enabled` flips — a closure captured here would go stale and
  // remove-chip clicks would silently reapply a stale `enabled` value.
  // Resolving the removal call at click time (in the JSX below) instead
  // always uses the current render's filter.
  const selectedChips = useMemo(() => {
    const presetChips = presetIds.map(id => {
      const region = PRESET_REGIONS.find(r => r.id === id);
      return region ? { key: `preset:${id}`, kind: "preset", id, label: region.label, dotColor: null } : null;
    }).filter(Boolean);
    const customChips = customAreaIds.map(id => {
      const zone = zones.find(z => z.id === id);
      if (!zone) return null;
      const zoneKind = zoneKindOf(zone);
      const dotColor = zone.properties?.color || ZONE_KIND_DEFAULTS[zoneKind].color;
      return { key: `custom:${id}`, kind: "custom", id, label: zoneLabel(zone), dotColor };
    }).filter(Boolean);
    return [...presetChips, ...customChips];
  }, [presetIds, customAreaIds, zones]);

  const matchingZones = useMemo(
    () => zones.filter(zone => matchesQuery(zoneLabel(zone), normalizedQuery)),
    [zones, normalizedQuery],
  );

  // Sections remount (only) at the empty<->non-empty query boundary so a
  // section that starts collapsed (Regions/Continents) auto-opens the
  // instant it has a search match, and returns to its normal default once
  // the search is cleared — DisclosureSection only reads defaultOpen once,
  // so re-keying it is what makes that transition actually visible instead
  // of leaving matched results hidden inside a still-collapsed section.
  const searchBoundaryKey = normalizedQuery ? "search" : "browse";

  return (
    <div className="region-filter-picker">
      <div className="region-filter-picker__head">
        <div className="region-filter-picker__head-icon">
          <Icon name="target" size={16}/>
        </div>
        <div className="region-filter-picker__head-text">
          <strong>Hard Fetch Filter</strong>
          <p>When on, real data is only fetched inside the selected areas below — nothing outside them is requested, regardless of zoom.</p>
        </div>
        <button
          type="button"
          className={`toggle-switch ${enabled ? "on" : ""}`}
          role="switch"
          aria-checked={enabled}
          aria-label="Enable hard fetch filter"
          onClick={() => onChange({ ...filter, enabled: !enabled })}
        >
          <span className="toggle-switch__knob"/>
        </button>
      </div>

      {enabled && selectedCount === 0 && (
        <div className="region-filter-picker__warning">
          <Icon name="warning" size={12} className="region-filter-picker__warning-icon"/>
          <span>No regions selected — nothing will be fetched until you pick at least one area below.</span>
        </div>
      )}

      {enabled && selectedCount > 0 && (
        <div className="region-filter-picker__summary">
          <div className="region-filter-picker__summary-head">
            <span>{selectedCount} area{selectedCount === 1 ? "" : "s"} selected</span>
            <button type="button" className="region-filter-picker__clear-all" onClick={clearAllSelections}>
              <Icon name="trash" size={10}/> Clear all
            </button>
          </div>
          <div className="region-filter-picker__chips">
            {selectedChips.map(chip => (
              <span key={chip.key} className="region-filter-picker__chip">
                <span
                  className="region-filter-picker__chip-dot"
                  style={chip.dotColor ? { background: chip.dotColor } : undefined}
                />
                {chip.label}
                <button
                  type="button"
                  onClick={() => (chip.kind === "preset" ? togglePreset(chip.id) : toggleCustomArea(chip.id))}
                  aria-label={`Remove ${chip.label}`}
                >
                  <Icon name="close" size={8}/>
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {enabled && (
        <>
          <label className="region-filter-picker__search">
            <Icon name="search" size={11} className="region-filter-picker__search-icon"/>
            <input
              type="text"
              placeholder="Search regions and areas…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" className="region-filter-picker__search-clear" onClick={() => setQuery("")} aria-label="Clear search">
                <Icon name="close" size={9}/>
              </button>
            )}
          </label>

          {KIND_ORDER.map(kind => {
            const items = PRESET_REGIONS.filter(r => r.kind === kind && matchesQuery(r.label, normalizedQuery));
            if (normalizedQuery && items.length === 0) return null;
            const itemIds = items.map(r => r.id);
            const selectedInSection = itemIds.filter(id => presetIds.includes(id)).length;
            return (
              <DisclosureSection
                key={`${kind}-${searchBoundaryKey}`}
                title={<SectionHeading icon={KIND_ICONS[kind]} label={KIND_LABELS[kind]} count={selectedInSection}/>}
                className="region-filter-picker__group"
                defaultOpen={kind === REGION_KIND.COUNTRY || Boolean(normalizedQuery)}
              >
                <div className="region-filter-picker__section-actions">
                  <button
                    type="button"
                    disabled={selectedInSection === items.length}
                    onClick={() => selectAllPresets(itemIds)}
                  >
                    Select all{normalizedQuery ? " matching" : ""}
                  </button>
                  <button type="button" disabled={selectedInSection === 0} onClick={() => clearPresets(itemIds)}>
                    Clear
                  </button>
                </div>
                <div className="region-filter-picker__grid">
                  {items.map(region => (
                    <label key={region.id} className="region-filter-picker__item">
                      <Checkbox
                        checked={presetIds.includes(region.id)}
                        onChange={() => togglePreset(region.id)}
                        ariaLabel={region.label}
                      />
                      {region.label}
                    </label>
                  ))}
                </div>
              </DisclosureSection>
            );
          })}

          {!(normalizedQuery && matchingZones.length === 0 && zones.length > 0) && (
            <DisclosureSection
              key={`custom-${searchBoundaryKey}`}
              title={<SectionHeading icon="poly-shape" label="Custom Drawn Areas" count={customAreaIds.length}/>}
              className="region-filter-picker__group"
              defaultOpen
            >
              {zones.length === 0 ? (
                <p className="region-filter-picker__empty">Draw a zone on the map to use it as a custom filter area.</p>
              ) : (
                <>
                  <div className="region-filter-picker__section-actions">
                    <button
                      type="button"
                      disabled={matchingZones.every(z => customAreaIds.includes(z.id))}
                      onClick={() => selectAllCustomAreas(matchingZones.map(z => z.id))}
                    >
                      Select all{normalizedQuery ? " matching" : ""}
                    </button>
                    <button
                      type="button"
                      disabled={!matchingZones.some(z => customAreaIds.includes(z.id))}
                      onClick={() => clearCustomAreas(matchingZones.map(z => z.id))}
                    >
                      Clear
                    </button>
                  </div>
                  <div className="region-filter-picker__grid region-filter-picker__grid--zones">
                    {matchingZones.map(zone => {
                      const kind = zoneKindOf(zone);
                      const color = zone.properties?.color || ZONE_KIND_DEFAULTS[kind].color;
                      return (
                        <label key={zone.id} className="region-filter-picker__item region-filter-picker__item--zone">
                          <Checkbox
                            checked={customAreaIds.includes(zone.id)}
                            onChange={() => toggleCustomArea(zone.id)}
                            ariaLabel={zoneLabel(zone)}
                          />
                          <span className="region-filter-picker__zone-swatch" style={{ background: color }}/>
                          <span className="region-filter-picker__zone-text">
                            <span className="region-filter-picker__zone-name">{zoneLabel(zone)}</span>
                            <span className="region-filter-picker__zone-kind">{ZONE_KIND_LABELS[kind]}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
            </DisclosureSection>
          )}
        </>
      )}
    </div>
  );
}

// Props are all plain data (filter object, zones array, onChange callback) —
// safe to memo as long as callers keep those referentially stable, same
// discipline as every other memoized layer in this app.
export default memo(RegionFilterPicker);
