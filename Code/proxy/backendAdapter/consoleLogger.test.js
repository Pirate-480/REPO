import { afterEach, describe, expect, it, vi } from "vitest";
import { createConsoleLogger, formatConsoleEvent } from "./consoleLogger.js";

describe("consoleLogger", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("formats an English one-line event with stable runtime fields and structured context", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-29T12:34:56.789Z"));

    const line = formatConsoleEvent({
      runtime: "frontend",
      level: "warning",
      subsystem: "terrain",
      event: "source.unavailable",
      message: "The terrain source is unavailable.",
      context: { sourceUrl: "assets/terrain", retryCount: 2 },
    });

    expect(line).toBe(
      "2026-07-29T12:34:56.789Z | WARNING  | frontend | terrain | "
      + "source.unavailable | The terrain source is unavailable. | "
      + 'sourceUrl="assets/terrain" retryCount=2',
    );
    expect(line).not.toContain("\n");
  });

  it("uses the console method for the requested level and preserves error details", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const logger = createConsoleLogger("proxy", "telemetry");

    logger.warning(
      "record.invalid",
      "An invalid telemetry record was skipped.",
      { aircraftId: 7, error: new TypeError("invalid heading") },
    );

    expect(warning).toHaveBeenCalledOnce();
    const [line] = warning.mock.calls[0];
    expect(line).toContain(" | WARNING  | proxy | telemetry | record.invalid | ");
    expect(line).toContain('aircraftId=7 error={"type":"TypeError","message":"invalid heading"');
  });

  it("does not fail when diagnostic context contains BigInt or circular references", () => {
    const record = { sequence: 9n };
    record.self = record;

    expect(() => formatConsoleEvent({
      runtime: "frontend",
      level: "ERROR",
      subsystem: "telemetry",
      event: "batch.rejected",
      message: "A telemetry batch was rejected.",
      context: { record },
    })).not.toThrow();

    const line = formatConsoleEvent({
      runtime: "frontend",
      level: "ERROR",
      subsystem: "telemetry",
      event: "batch.rejected",
      message: "A telemetry batch was rejected.",
      context: { record },
    });
    expect(line).toContain('"sequence":"9"');
    expect(line).toContain('"self":"[Circular]"');
  });

  it("rejects unsupported levels before writing to the console", () => {
    expect(() => formatConsoleEvent({
      runtime: "frontend",
      level: "NOTICE",
      subsystem: "startup",
      event: "invalid",
      message: "This level is not supported.",
    })).toThrow("Unsupported console log level");
  });

  it("escapes multiline messages so each event remains on one console line", () => {
    const line = formatConsoleEvent({
      runtime: "frontend",
      level: "ERROR",
      subsystem: "rendering",
      event: "render.failed",
      message: "First line\nSecond line",
    });

    expect(line).toContain("First line\\nSecond line");
    expect(line).not.toContain("\n");
  });

  it("uses distinct browser styles for severity, runtime, subsystem, and event", () => {
    vi.stubGlobal("window", { document: {} });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const logger = createConsoleLogger("frontend", "telemetry");

    logger.critical(
      "connection.failed",
      "The telemetry connection failed.",
      { retryCount: 3 },
    );

    expect(error).toHaveBeenCalledOnce();
    const consoleArguments = error.mock.calls[0];
    expect(consoleArguments[0]).toContain("%c%s%c | %c%s");
    expect(consoleArguments).toContain("CRITICAL");
    expect(consoleArguments).toContain("frontend");
    expect(consoleArguments).toContain("telemetry");
    expect(consoleArguments).toContain("connection.failed");
    expect(consoleArguments).toContain(
      "color:#ffffff;background:#dc2626;font-weight:800;padding:1px 4px",
    );
  });
});
