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

export function frontendTerminalLogger() {
  return {
    name: 'frontend-structured-terminal-logger',
    apply: 'serve',
    configureServer(server) {
      server.environments.client.hot.on(
        TERMINAL_LOG_EVENT,
        payload => writeTerminalEvent(server, payload),
      )
    },
  }
}
