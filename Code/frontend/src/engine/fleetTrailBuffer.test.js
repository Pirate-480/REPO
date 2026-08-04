import { describe, it, expect } from "vitest";
import {
  createFleetTrailBuffer, pushFleetTrailPoint, materializeFleetTrail, resetFleetTrailBuffer,
  FLEET_TRAIL_RECENT_CAPACITY, FLEET_TRAIL_ARCHIVE_CAP,
} from "./fleetTrailBuffer.js";

describe("fleetTrailBuffer", () => {
  it("materializes pushed points in chronological order", () => {
    const buf = createFleetTrailBuffer();
    pushFleetTrailPoint(buf, [40, 28]);
    pushFleetTrailPoint(buf, [40.001, 28]);
    pushFleetTrailPoint(buf, [40.002, 28]);
    expect(materializeFleetTrail(buf)).toEqual([[40, 28], [40.001, 28], [40.002, 28]]);
  });

  it("never drops a point due to age or count while still under the recent ring's capacity", () => {
    const buf = createFleetTrailBuffer();
    for (let i = 0; i < FLEET_TRAIL_RECENT_CAPACITY; i++) pushFleetTrailPoint(buf, [40 + i * 0.0001, 28]);
    expect(materializeFleetTrail(buf).length).toBe(FLEET_TRAIL_RECENT_CAPACITY);
    // The very first point pushed must still be present, unthinned.
    expect(materializeFleetTrail(buf)[0]).toEqual([40, 28]);
  });

  it("archives (never discards) points evicted from the recent ring once it's full", () => {
    const buf = createFleetTrailBuffer();
    const total = FLEET_TRAIL_RECENT_CAPACITY + 50;
    for (let i = 0; i < total; i++) pushFleetTrailPoint(buf, [40 + i * 0.0001, 28]);
    const trail = materializeFleetTrail(buf);
    // Total point count only shrinks via archive HALVING (a big, rare
    // event), never via silent per-point eviction — with only 50 points
    // pushed past the ring's capacity, no halving has happened yet, so
    // every single pushed point must still be present.
    expect(trail.length).toBe(total);
    expect(trail[0]).toEqual([40, 28]); // the very first point — still there, in the archive
    expect(trail[trail.length - 1]).toEqual([40 + (total - 1) * 0.0001, 28]); // the newest, in the recent ring
  });

  it("halves (thins) the archive once it exceeds its cap, but never empties it", () => {
    const buf = createFleetTrailBuffer();
    // Enough pushes to fill the recent ring once, then overflow the archive
    // past its cap at least once (each push past the ring capacity adds
    // exactly one archive entry).
    const total = FLEET_TRAIL_RECENT_CAPACITY + FLEET_TRAIL_ARCHIVE_CAP + 10;
    for (let i = 0; i < total; i++) pushFleetTrailPoint(buf, [40 + i * 0.0001, 28]);
    const trail = materializeFleetTrail(buf);
    // Total memory stays BOUNDED (archive thinned, not left to grow past its
    // cap) — this is the whole point of the design (memory-safe over an
    // arbitrarily long mission).
    expect(trail.length).toBeLessThan(total);
    expect(trail.length).toBeGreaterThan(FLEET_TRAIL_RECENT_CAPACITY); // archive still holds SOME history
    // The mission's very first point is never gone — it may now be
    // thinned/represented by a nearby point, but the trail must still start
    // near the true origin, not from some arbitrary later point.
    expect(trail[0][0]).toBeCloseTo(40, 2);
    // The newest point is always exact (it's still in the dense recent ring).
    expect(trail[trail.length - 1]).toEqual([40 + (total - 1) * 0.0001, 28]);
  });

  it("resetFleetTrailBuffer clears both tiers back to empty", () => {
    const buf = createFleetTrailBuffer();
    for (let i = 0; i < FLEET_TRAIL_RECENT_CAPACITY + 100; i++) pushFleetTrailPoint(buf, [40 + i * 0.0001, 28]);
    expect(materializeFleetTrail(buf).length).toBeGreaterThan(0);
    resetFleetTrailBuffer(buf);
    expect(materializeFleetTrail(buf)).toEqual([]);
    pushFleetTrailPoint(buf, [50, 30]);
    expect(materializeFleetTrail(buf)).toEqual([[50, 30]]);
  });

  it("memoizes materialization until the next push", () => {
    const buf = createFleetTrailBuffer();
    pushFleetTrailPoint(buf, [40, 28]);
    const first = materializeFleetTrail(buf);
    expect(materializeFleetTrail(buf)).toBe(first); // same array reference, not recomputed
    pushFleetTrailPoint(buf, [40.001, 28]);
    expect(materializeFleetTrail(buf)).not.toBe(first); // cache invalidated by the push
  });
});
