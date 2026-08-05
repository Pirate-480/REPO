import { describe, expect, it } from "vitest";
import {
  MAX_PERSISTED_HISTORY_BYTES,
  MAX_PERSISTED_RECORD_BYTES,
  MAX_STORED_RECORDS,
  selectRecordsForPersistence,
} from "./missionHistoryStorage.js";

describe("mission history persistence budget", () => {
  it("keeps newest records within count and byte ceilings", () => {
    const records = Array.from({ length: MAX_STORED_RECORDS + 10 }, (_, index) => ({
      key: `record-${index}`,
      startedAt: index,
      snapshots: [{ payload: "x".repeat(100) }],
    }));

    const retained = selectRecordsForPersistence(records);

    expect(retained).toHaveLength(MAX_STORED_RECORDS);
    expect(retained[0].startedAt).toBe(records.at(-1).startedAt);
    const bytes = retained.reduce(
      (sum, record) => sum + new TextEncoder().encode(JSON.stringify(record)).byteLength,
      0,
    );
    expect(bytes).toBeLessThanOrEqual(MAX_PERSISTED_HISTORY_BYTES);
  });

  it("does not structured-clone a single oversized record", () => {
    const oversized = {
      key: "oversized",
      startedAt: 2,
      payload: "x".repeat(MAX_PERSISTED_RECORD_BYTES + 1),
    };
    const retained = selectRecordsForPersistence([
      { key: "small", startedAt: 1, payload: "ok" },
      oversized,
    ]);

    expect(retained.map(record => record.key)).toEqual(["small"]);
  });
});
