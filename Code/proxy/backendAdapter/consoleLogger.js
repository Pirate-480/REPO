const CONSOLE_METHODS = Object.freeze({
  DEBUG: "debug",
  INFO: "info",
  WARNING: "warn",
  ERROR: "error",
  CRITICAL: "error",
});
const BROWSER_STYLES = Object.freeze({
  timestamp: "color:#7f8c9a;font-weight:400",
  separator: "color:#58616d;font-weight:400",
  runtime: "color:#60a5fa;font-weight:700",
  subsystem: "color:#22d3ee;font-weight:700",
  event: "color:#c084fc;font-weight:700",
  message: "color:#e5e7eb;font-weight:400",
  context: "color:#9ca3af;font-weight:400",
});
const BROWSER_LEVEL_STYLES = Object.freeze({
  DEBUG: "color:#94a3b8;font-weight:400",
  INFO: "color:#4ade80;font-weight:700",
  WARNING: "color:#facc15;font-weight:700",
  ERROR: "color:#fb7185;font-weight:700",
  CRITICAL: "color:#ffffff;background:#dc2626;font-weight:800;padding:1px 4px",
});
export const TERMINAL_LOG_EVENT = "frontend:structured-console";
export const TERMINAL_LOG_LIMITS = Object.freeze({
  timestamp: 40,
  runtime: 64,
  subsystem: 96,
  event: 128,
  message: 4096,
  context: 8192,
});

function normalizedError(error) {
  return {
    type: error.name,
    message: error.message,
    stack: error.stack,
  };
}

function createDiagnosticReplacer() {
  const seenObjects = new WeakSet();
  return (_fieldName, nestedValue) => {
    if (typeof nestedValue === "bigint") return nestedValue.toString();
    if (nestedValue instanceof Error) return normalizedError(nestedValue);
    if (nestedValue && typeof nestedValue === "object") {
      if (seenObjects.has(nestedValue)) return "[Circular]";
      seenObjects.add(nestedValue);
    }
    return nestedValue;
  };
}

function safeStringify(value) {
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value, createDiagnosticReplacer());
  } catch (error) {
    return JSON.stringify({
      serializationError: error instanceof Error ? error.message : String(error),
      valueType: typeof value,
    });
  }
}

function serializedContext(context) {
  return Object.entries(context ?? {})
    .map(([fieldName, fieldValue]) => `${fieldName}=${safeStringify(fieldValue)}`)
    .join(" ");
}

function oneLineText(value) {
  return String(value).replaceAll("\r", "\\r").replaceAll("\n", "\\n");
}

function boundedTerminalText(value, fieldName) {
  return oneLineText(value).slice(0, TERMINAL_LOG_LIMITS[fieldName]);
}

function normalizedConsoleLevel(level) {
  const normalizedLevel = level.toUpperCase();
  if (!CONSOLE_METHODS[normalizedLevel]) {
    throw new Error(`Unsupported console log level: ${level}`);
  }
  return normalizedLevel;
}

function browserMessageStyle(level) {
  return ["WARNING", "ERROR", "CRITICAL"].includes(level)
    ? BROWSER_LEVEL_STYLES[level]
    : BROWSER_STYLES.message;
}

function browserConsoleSegments({
  timestamp,
  runtime,
  level,
  subsystem,
  event,
  message,
  context,
}) {
  const contextText = serializedContext(context);
  const segments = [
    [timestamp, BROWSER_STYLES.timestamp],
    [level.padEnd(8), BROWSER_LEVEL_STYLES[level]],
    [runtime, BROWSER_STYLES.runtime],
    [subsystem, BROWSER_STYLES.subsystem],
    [event, BROWSER_STYLES.event],
    [oneLineText(message), browserMessageStyle(level)],
  ];
  if (contextText) segments.push([contextText, BROWSER_STYLES.context]);
  return segments;
}

function browserConsoleArguments(eventDetails) {
  const segments = browserConsoleSegments(eventDetails);
  const format = segments.map((_segment, index) => (
    index === 0 ? "%c%s" : "%c | %c%s"
  )).join("");
  const styleArguments = segments.flatMap(([text, style], index) => (
    index === 0
      ? [style, text]
      : [BROWSER_STYLES.separator, style, text]
  ));
  return [format, ...styleArguments];
}

function browserConsoleStylesSupported() {
  return typeof window !== "undefined" && typeof window.document !== "undefined";
}

function developmentTerminalPayload(eventDetails) {
  return {
    timestamp: boundedTerminalText(eventDetails.timestamp, "timestamp"),
    level: eventDetails.level,
    runtime: boundedTerminalText(eventDetails.runtime, "runtime"),
    subsystem: boundedTerminalText(eventDetails.subsystem, "subsystem"),
    event: boundedTerminalText(eventDetails.event, "event"),
    message: boundedTerminalText(eventDetails.message, "message"),
    context: boundedTerminalText(serializedContext(eventDetails.context), "context"),
  };
}

function forwardToDevelopmentTerminal(eventDetails) {
  const hotContext = import.meta.hot;
  if (!hotContext) return;
  hotContext.send(TERMINAL_LOG_EVENT, developmentTerminalPayload(eventDetails));
}

export function formatConsoleEvent({
  timestamp = new Date().toISOString(),
  runtime,
  level,
  subsystem,
  event,
  message,
  context = {},
}) {
  const normalizedLevel = normalizedConsoleLevel(level);
  const contextText = serializedContext(context);
  const baseLine = [
    timestamp,
    normalizedLevel.padEnd(8),
    runtime,
    subsystem,
    event,
    oneLineText(message),
  ].join(" | ");
  return contextText ? `${baseLine} | ${contextText}` : baseLine;
}

export function createConsoleLogger(runtime, subsystem) {
  const emit = (level, event, message, context) => {
    const normalizedLevel = normalizedConsoleLevel(level);
    const consoleMethod = CONSOLE_METHODS[normalizedLevel];
    const eventDetails = {
      timestamp: new Date().toISOString(),
      runtime,
      level: normalizedLevel,
      subsystem,
      event,
      message,
      context,
    };
    const consoleArguments = browserConsoleStylesSupported()
      ? browserConsoleArguments(eventDetails)
      : [formatConsoleEvent(eventDetails)];
    console[consoleMethod](...consoleArguments);
    forwardToDevelopmentTerminal(eventDetails);
  };

  return {
    debug: (event, message, context) => emit("DEBUG", event, message, context),
    info: (event, message, context) => emit("INFO", event, message, context),
    warning: (event, message, context) => emit("WARNING", event, message, context),
    error: (event, message, context) => emit("ERROR", event, message, context),
    critical: (event, message, context) => emit("CRITICAL", event, message, context),
  };
}
