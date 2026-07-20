import { describe, it, expect } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import RegionFilterPicker from "./RegionFilterPicker.jsx";

afterEach(cleanup);

// A module-level constant, not an inline `[]` default parameter — the
// latter would be re-evaluated (a NEW array reference) on every render of
// ControlledPicker, which would mask exactly the stale-closure bug this
// file exists to catch (RegionFilterPicker's memo would then "accidentally"
// recompute every render because its zones dependency kept changing, even
// though real callers like MapWindow.jsx pass a stable, memoized array).
const EMPTY_ZONES = [];

// Mirrors how SidePanel.jsx actually wires this up: onChange receives the
// FULL next filter object (RegionFilterPicker always spreads {...filter,
// ...} internally) and the caller just replaces its stored filter with it.
function ControlledPicker({ initialFilter, zones = EMPTY_ZONES }) {
  const [filter, setFilter] = useState(initialFilter);
  return <RegionFilterPicker filter={filter} onChange={setFilter} zones={zones}/>;
}

describe("RegionFilterPicker — chip removal after an unrelated filter change", () => {
  it("removing a chip only clears that selection — it does not also revert `enabled` to a stale value", () => {
    // Starts disabled with a leftover preset selection (the real-world shape
    // this bug reproduced in: `enabled` toggled on AFTER `presetIds` was
    // already populated, without presetIds/customAreaIds/zones changing).
    render(<ControlledPicker initialFilter={{ enabled: false, presetIds: ["country-tr"], customAreaIds: [] }}/>);

    fireEvent.click(screen.getByRole("switch", { name: "Enable hard fetch filter" }));
    expect(screen.getByText("1 area selected")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove Turkey" }));

    // The warning banner (enabled, nothing selected) must appear — proving
    // `enabled` is still true. If the stale-closure bug regresses, this
    // component instead silently re-collapses to the disabled state and
    // neither the warning nor any picker content renders at all.
    expect(screen.getByText(/No regions selected/)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Enable hard fetch filter" }).getAttribute("aria-checked")).toBe("true");
  });

  it("removing a custom-area chip after toggling enabled leaves `enabled` on", () => {
    const zone = { id: "zone-1", properties: { name: "Restricted Strip", zoneKind: "RESTRICTED" }, coordinates: [] };
    render(<ControlledPicker initialFilter={{ enabled: false, presetIds: [], customAreaIds: ["zone-1"] }} zones={[zone]}/>);

    fireEvent.click(screen.getByRole("switch", { name: "Enable hard fetch filter" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Restricted Strip" }));

    expect(screen.getByText(/No regions selected/)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Enable hard fetch filter" }).getAttribute("aria-checked")).toBe("true");
  });
});
