import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  __setLogsRootForTesting,
  __setTestRunOverrideForTesting,
  formatFrontendTerminalEvent,
  frontendTerminalLogger,
  writeSessionLogFile,
} from './frontendTerminalLogger.js'

const BASE_EVENT = Object.freeze({
  timestamp: '2026-07-29T12:34:56.789Z',
  runtime: 'frontend',
  subsystem: 'telemetry',
  event: 'connection.changed',
  message: 'The connection state changed.',
  context: 'status="OPEN"',
})

describe('frontendTerminalLogger', () => {
  it.each([
    ['DEBUG', '\u001B[2;36m'],
    ['INFO', '\u001B[1;92m'],
    ['WARNING', '\u001B[1;93m'],
    ['ERROR', '\u001B[1;91m'],
    ['CRITICAL', '\u001B[1;97;41m'],
  ])('renders %s with its distinct terminal style', (level, expectedStyle) => {
    const formattedEvent = formatFrontendTerminalEvent(
      { ...BASE_EVENT, level },
      { colorsEnabled: true },
    )

    expect(formattedEvent).toContain(`${expectedStyle}${level.padEnd(8)}\u001B[0m`)
    expect(formattedEvent).toContain('\u001B[1;94mfrontend\u001B[0m')
    expect(formattedEvent).toContain('\u001B[1;96mtelemetry\u001B[0m')
    expect(formattedEvent).toContain('\u001B[1;95mconnection.changed\u001B[0m')
  })

  it('keeps redirected terminal output single-line and free of control sequences', () => {
    const formattedEvent = formatFrontendTerminalEvent({
      ...BASE_EVENT,
      level: 'WARNING',
      message: 'First line\n\u001B[31mSecond line',
    }, { colorsEnabled: false })

    expect(formattedEvent).toContain('WARNING  | frontend | telemetry')
    expect(formattedEvent).toContain('First line\\nSecond line')
    expect(formattedEvent).not.toContain('\u001B')
    expect(formattedEvent).not.toContain('\n')
  })

  it.each([
    ['DEBUG', 'info'],
    ['INFO', 'info'],
    ['WARNING', 'warn'],
    ['ERROR', 'error'],
    ['CRITICAL', 'error'],
  ])('routes %s records through the %s terminal channel', (level, expectedMethod) => {
    const writtenRecords = { info: [], warn: [], error: [] }
    let terminalListener
    const server = {
      config: {
        logger: {
          info: line => writtenRecords.info.push(line),
          warn: line => writtenRecords.warn.push(line),
          error: line => writtenRecords.error.push(line),
        },
      },
      environments: {
        client: {
          hot: {
            on: (_eventName, listener) => {
              terminalListener = listener
            },
          },
        },
      },
    }

    frontendTerminalLogger().configureServer(server)
    terminalListener({ ...BASE_EVENT, level })

    expect(writtenRecords[expectedMethod]).toHaveLength(1)
  })
})

describe('writeSessionLogFile (logs/frontend/session-*/*.log)', () => {
  let tmpRoot

  afterEach(() => {
    __setLogsRootForTesting(null)
    __setTestRunOverrideForTesting(null)
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true })
    tmpRoot = null
  })

  function isolate() {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'frontend-terminal-logger-test-'))
    __setLogsRootForTesting(tmpRoot)
    __setTestRunOverrideForTesting(false) // pretend we're NOT under vitest, so the real write path runs
    return tmpRoot
  }

  function sessionDirFiles(root) {
    const frontendDir = path.join(root, 'frontend')
    const sessions = fs.readdirSync(frontendDir)
    expect(sessions).toHaveLength(1)
    return path.join(frontendDir, sessions[0])
  }

  it('creates a per-subsystem file and a debug.log superset', () => {
    const root = isolate()
    writeSessionLogFile({ ...BASE_EVENT, level: 'INFO' })

    const sessionDir = sessionDirFiles(root)
    const telemetryLog = fs.readFileSync(path.join(sessionDir, 'telemetry.log'), 'utf-8')
    const debugLog = fs.readFileSync(path.join(sessionDir, 'debug.log'), 'utf-8')
    expect(telemetryLog).toContain('connection.changed')
    expect(debugLog).toContain('connection.changed')
  })

  it('does nothing when the test-run guard is active (default real-world behavior under vitest)', () => {
    const root = isolate()
    __setTestRunOverrideForTesting(true)
    writeSessionLogFile({ ...BASE_EVENT, level: 'INFO' })

    expect(fs.existsSync(path.join(root, 'frontend'))).toBe(false)
  })

  it('MINIMAL verbosity drops INFO but keeps WARNING', () => {
    const root = isolate()
    process.env.LOG_VERBOSITY = 'MINIMAL'
    try {
      writeSessionLogFile({ ...BASE_EVENT, level: 'INFO', event: 'dropped' })
      writeSessionLogFile({ ...BASE_EVENT, level: 'WARNING', event: 'kept' })
    } finally {
      delete process.env.LOG_VERBOSITY
    }

    const sessionDir = sessionDirFiles(root)
    const debugLog = fs.readFileSync(path.join(sessionDir, 'debug.log'), 'utf-8')
    expect(debugLog).not.toContain('dropped')
    expect(debugLog).toContain('kept')
  })

  it('ignores an unrecognized level without throwing', () => {
    const root = isolate()
    expect(() => writeSessionLogFile({ ...BASE_EVENT, level: 'NOTICE' })).not.toThrow()
    expect(fs.existsSync(path.join(root, 'frontend'))).toBe(false)
  })
})
