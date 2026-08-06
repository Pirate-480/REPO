import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  TERMINAL_LOG_EVENT,
  TERMINAL_LOG_LIMITS,
} from '../../proxy/backendAdapter/consoleLogger.js'

const ESCAPE_CHARACTER = String.fromCharCode(27)
const ANSI_ESCAPE = new RegExp(`${ESCAPE_CHARACTER}\\[[0-?]*[ -/]*[@-~]`, 'g')
const RESET = '\u001B[0m'
const LEVEL_METHODS = Object.freeze({
  DEBUG: 'info',
  INFO: 'info',
  WARNING: 'warn',
  ERROR: 'error',
  CRITICAL: 'error',
})
const COLOR_PALETTE = Object.freeze({
  timestamp: '\u001B[2;90m',
  separator: '\u001B[2;90m',
  runtime: '\u001B[1;94m',
  subsystem: '\u001B[1;96m',
  event: '\u001B[1;95m',
  message: '\u001B[37m',
  context: '\u001B[90m',
  levels: Object.freeze({
    DEBUG: '\u001B[2;36m',
    INFO: '\u001B[1;92m',
    WARNING: '\u001B[1;93m',
    ERROR: '\u001B[1;91m',
    CRITICAL: '\u001B[1;97;41m',
  }),
})
const PLAIN_PALETTE = Object.freeze({
  timestamp: '',
  separator: '',
  runtime: '',
  subsystem: '',
  event: '',
  message: '',
  context: '',
  levels: Object.freeze({
    DEBUG: '',
    INFO: '',
    WARNING: '',
    ERROR: '',
    CRITICAL: '',
  }),
})

function withoutControlCharacters(text) {
  return [...text]
    .filter(character => {
      const codePoint = character.codePointAt(0)
      return codePoint >= 32 && codePoint !== 127
    })
    .join('')
}

function terminalText(rawText, maximumLength) {
  const normalizedText = String(rawText ?? '')
    .replace(ANSI_ESCAPE, '')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
  return withoutControlCharacters(normalizedText).slice(0, maximumLength)
}

function normalizedTerminalEvent(payload) {
  if (!payload || typeof payload !== 'object') return null
  const level = String(payload.level ?? '').toUpperCase()
  if (!LEVEL_METHODS[level]) return null
  return {
    timestamp: terminalText(payload.timestamp, TERMINAL_LOG_LIMITS.timestamp),
    level,
    runtime: terminalText(payload.runtime, TERMINAL_LOG_LIMITS.runtime),
    subsystem: terminalText(payload.subsystem, TERMINAL_LOG_LIMITS.subsystem),
    event: terminalText(payload.event, TERMINAL_LOG_LIMITS.event),
    message: terminalText(payload.message, TERMINAL_LOG_LIMITS.message),
    context: terminalText(payload.context, TERMINAL_LOG_LIMITS.context),
  }
}

function styledText(text, style) {
  return style ? `${style}${text}${RESET}` : text
}

function messageStyle(eventDetails, palette) {
  return ['WARNING', 'ERROR', 'CRITICAL'].includes(eventDetails.level)
    ? palette.levels[eventDetails.level]
    : palette.message
}

function terminalSegments(eventDetails, palette) {
  const segments = [
    styledText(eventDetails.timestamp, palette.timestamp),
    styledText(eventDetails.level.padEnd(8), palette.levels[eventDetails.level]),
    styledText(eventDetails.runtime, palette.runtime),
    styledText(eventDetails.subsystem, palette.subsystem),
    styledText(eventDetails.event, palette.event),
    styledText(eventDetails.message, messageStyle(eventDetails, palette)),
  ]
  if (eventDetails.context) {
    segments.push(styledText(eventDetails.context, palette.context))
  }
  return segments
}

function terminalColorsEnabled() {
  return Boolean(process.stdout.isTTY) && !Object.hasOwn(process.env, 'NO_COLOR')
}

export function formatFrontendTerminalEvent(payload, options = {}) {
  const eventDetails = normalizedTerminalEvent(payload)
  if (!eventDetails) return null
  const colorsEnabled = options.colorsEnabled ?? terminalColorsEnabled()
  const palette = colorsEnabled ? COLOR_PALETTE : PLAIN_PALETTE
  const separator = styledText(' | ', palette.separator)
  return terminalSegments(eventDetails, palette).join(separator)
}

function writeTerminalEvent(server, payload) {
  const level = String(payload?.level ?? '').toUpperCase()
  const loggerMethod = LEVEL_METHODS[level]
  if (!loggerMethod) return
  const formattedEvent = formatFrontendTerminalEvent(payload)
  if (!formattedEvent) return
  server.config.logger[loggerMethod](formattedEvent, { timestamp: false })
}

// ---------------------------------------------------------------------------
// Session file logging: logs/frontend/session-<dev-server-started-at>/*.log
//
// Every createConsoleLogger(...) call in the frontend (11+ call sites as of
// this writing — main.jsx, useTelemetrySocket, useMissionTimeline, ...) ALSO
// reaches this plugin, since createConsoleLogger already forwards every
// event over Vite's own HMR channel (consoleLogger.js's
// forwardToDevelopmentTerminal) for the terminal-echo feature above — so
// persisting to files here required NO changes to any of those call sites.
// Mirrors kinematik/console_logging.py's own session-file design one-to-one
// (same LOGS_ROOT layout, same LOG_VERBOSITY env var/semantics, same
// subsystem-name-is-the-filename convention, same debug.log superset) so
// grepping across frontend and backend logs works the same way on either
// side. Dev-server only (apply: 'serve') — there is no equivalent hook in a
// production build (import.meta.hot doesn't exist there), matching
// consoleLogger.js's own "silently does nothing outside dev" behavior.
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const LOGS_ROOT = path.join(REPO_ROOT, 'logs')
const SESSION_STARTED_AT = new Date().toISOString().replace(/[:.]/g, '-')

const VERBOSITY_LEVELS = ['MINIMAL', 'INFORMATION', 'DEBUG', 'VERBOSE', 'TRACE']
const SEVERITY_FLOOR = {
  MINIMAL: new Set(['WARNING', 'ERROR', 'CRITICAL']),
  INFORMATION: new Set(['INFO', 'WARNING', 'ERROR', 'CRITICAL']),
}

function logVerbosity() {
  const raw = String(process.env.LOG_VERBOSITY ?? 'DEBUG').trim().toUpperCase()
  return VERBOSITY_LEVELS.includes(raw) ? raw : 'DEBUG'
}

// Test-only override hooks (both null in real dev-server use) — JS ESM
// bindings can't be monkeypatched from outside the module the way
// console_logging.py's tests patch its module attributes directly, so this
// module exposes its own narrow, clearly-named escape hatches instead. See
// frontendTerminalLogger.test.js's "session file logging" suite.
let logsRootOverride = null
let testRunOverride = null
export function __setLogsRootForTesting(overridePath) {
  logsRootOverride = overridePath
  sessionDir = null
}
export function __setTestRunOverrideForTesting(value) {
  testRunOverride = value
}

let sessionDir = null
function frontendSessionDir() {
  if (sessionDir == null) {
    const logsRoot = logsRootOverride ?? LOGS_ROOT
    sessionDir = path.join(logsRoot, 'frontend', `session-${SESSION_STARTED_AT}`)
    fs.mkdirSync(sessionDir, { recursive: true })
  }
  return sessionDir
}

function appendToSessionFile(category, line) {
  const safeCategory = /^[a-zA-Z0-9_.-]+$/.test(category) ? category : 'debug'
  fs.appendFileSync(path.join(frontendSessionDir(), `${safeCategory}.log`), `${line}\n`, 'utf-8')
}

function inTestRun() {
  if (testRunOverride != null) return testRunOverride
  // Vitest sets this automatically for the duration of every test run — a
  // standard, dependency-free way to skip writing real log files to the
  // repo's logs/ directory every time this plugin's own test file runs,
  // without that test needing to know this module writes files at all
  // (mirrors console_logging.py#_in_test_run's identical PYTEST_CURRENT_TEST
  // guard on the backend side).
  return Boolean(process.env.VITEST)
}

export function writeSessionLogFile(payload) {
  if (inTestRun()) return
  const level = String(payload?.level ?? '').toUpperCase()
  if (!LEVEL_METHODS[level]) return
  const floor = SEVERITY_FLOOR[logVerbosity()]
  if (floor && !floor.has(level)) return
  const line = formatFrontendTerminalEvent(payload, { colorsEnabled: false })
  if (!line) return
  const category = String(payload?.subsystem ?? 'debug')
  try {
    appendToSessionFile(category, line)
    if (category !== 'debug') appendToSessionFile('debug', line)
  } catch {
    // Best-effort — a logging failure must never break the dev server.
  }
}

export function frontendTerminalLogger() {
  return {
    name: 'frontend-structured-terminal-logger',
    apply: 'serve',
    configureServer(server) {
      server.environments.client.hot.on(
        TERMINAL_LOG_EVENT,
        payload => {
          writeTerminalEvent(server, payload)
          writeSessionLogFile(payload)
        },
      )
    },
  }
}
