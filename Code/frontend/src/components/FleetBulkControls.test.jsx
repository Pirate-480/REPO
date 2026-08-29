import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import FleetBulkControls from "./FleetBulkControls.jsx";

afterEach(cleanup);

function renderControls(overrides = {}) {
  const props = {
    entityType: "SWARMS",
    selectedIds: new Set(["swarm-1", "swarm-2"]),
    filteredIds: ["swarm-1", "swarm-2"],
    allIds: ["swarm-1", "swarm-2", "swarm-3"],
    onSelectFiltered: vi.fn(),
    onSelectAll: vi.fn(),
    onClearSelection: vi.fn(),
    onApply: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
  render(<FleetBulkControls {...props}/>);
  return props;
}

describe("FleetBulkControls", () => {
  it("applies a typed update only to the dedicated Fleet-management selection", () => {
    const props = renderControls();
    const formationSelect = screen.getByLabelText("Swarm formation");

    fireEvent.change(formationSelect, { target: { value: "GRID" } });
    fireEvent.click(formationSelect.parentElement.querySelector("button"));

    expect(props.onApply).toHaveBeenCalledWith({
      entityType: "SWARMS",
      ids: ["swarm-1", "swarm-2"],
      properties: { formationType: "GRID" },
    });

    const numericProperty = screen.getByLabelText("Numeric property");
    fireEvent.change(numericProperty, { target: { value: "maxSwarmSize" } });
    fireEvent.click(numericProperty.parentElement.querySelectorAll("button")[1]);
    expect(props.onApply).toHaveBeenLastCalledWith({
      entityType: "SWARMS",
      ids: ["swarm-1", "swarm-2"],
      properties: { maxSwarmSize: null },
    });
  });

  it("requires an impact-confirming second click and backend acknowledgement before clearing selection", async () => {
    const props = renderControls();

    fireEvent.click(screen.getByRole("button", { name: "Delete All Swarms" }));
    expect(props.onDelete).not.toHaveBeenCalled();
    expect(screen.getByText(/Aircraft are retained and their swarm assignments are cleared/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Confirm Delete All Swarms" }));
    expect(props.onDelete).toHaveBeenCalledWith({
      entityType: "SWARMS",
      ids: ["swarm-1", "swarm-2", "swarm-3"],
    });
    await waitFor(() => expect(props.onClearSelection).toHaveBeenCalledTimes(1));
  });

  it("keeps the selection and confirmation armed when backend persistence fails", async () => {
    const props = renderControls({
      onDelete: vi.fn().mockResolvedValue({ ok: false, error: "conflict" }),
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete All Swarms" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Delete All Swarms" }));

    await waitFor(() => expect(screen.getByRole("button", {
      name: "Confirm Delete All Swarms",
    }).disabled).toBe(false));
    expect(props.onClearSelection).not.toHaveBeenCalled();
  });

  it("supports filtered/all selection and aircraft system-id allocation", () => {
    const onAllocateSystemIds = vi.fn();
    const props = renderControls({
      entityType: "AIRCRAFT",
      selectedIds: new Set(["aircraft-1"]),
      filteredIds: ["aircraft-1"],
      allIds: ["aircraft-1", "aircraft-2"],
      onAllocateSystemIds,
    });

    fireEvent.click(screen.getByRole("button", { name: "Select Filtered" }));
    fireEvent.click(screen.getByRole("button", { name: "Select All Aircraft" }));
    fireEvent.click(screen.getByRole("button", { name: "Allocate Missing System IDs" }));

    expect(props.onSelectFiltered).toHaveBeenCalledTimes(1);
    expect(props.onSelectAll).toHaveBeenCalledTimes(1);
    expect(onAllocateSystemIds).toHaveBeenCalledWith(["aircraft-1"]);
  });

  it("keeps update and selected-delete controls disabled for an empty selection", () => {
    renderControls({ selectedIds: new Set() });

    expect(screen.queryByText(/Update selected/)).toBeNull();
    expect(screen.getByRole("button", { name: "Delete Selected" }).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Delete All Swarms" }).disabled).toBe(false);
  });
});
