import { describe, expect, it } from 'vitest'
import {
  formatFrontendTerminalEvent,
  frontendTerminalLogger,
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
