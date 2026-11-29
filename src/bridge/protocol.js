/**
 * Bridge protocol v1.
 *
 * One JSON object per line over a loopback TCP socket. The injected side speaks
 * this and nothing else: no WebSocket, no HTTP, no third-party module.
 */

export const PROTOCOL_VERSION = 1
export const MAX_FRAME_BYTES = 8 * 1024 * 1024

/** Error codes follow OneBot 11's retcode families where they overlap. */
export const ErrorCode = {
  badRequest: 1400,
  forbidden: 1403,
  unsupported: 1404,
  notConnected: 1100,
  timeout: 1200,
  internal: 1500,
}

export class BridgeError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    this.retcode = options.retcode ?? code
  }
}

export function encodeFrame(frame) {
  return `${JSON.stringify(frame)}\n`
}

/**
 * Line splitter that tolerates partial and coalesced chunks.
 *
 * The reader never throws: malformed frames go to `onError` and are dropped so
 * one bad line cannot desynchronise the stream.
 */
export function createFrameReader({ onFrame, onError, maxBytes = MAX_FRAME_BYTES }) {
  let buffer = ''

  return function push(chunk) {
    buffer += chunk
    if (buffer.length > maxBytes) {
      buffer = ''
      onError?.(new BridgeError(ErrorCode.badRequest, 'frame too large'))
      return
    }
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
      if (!line.trim()) continue
      let frame
      try {
        frame = JSON.parse(line)
      } catch (error) {
        onError?.(new BridgeError(ErrorCode.badRequest, `bad frame: ${error.message}`))
        continue
      }
      if (!frame || typeof frame !== 'object' || typeof frame.t !== 'string') {
        onError?.(new BridgeError(ErrorCode.badRequest, 'frame without type'))
        continue
      }
      onFrame(frame)
    }
  }
}

export function helloFrame({ token = '', pid = process.pid, versions = process.versions } = {}) {
  return {
    t: 'hello',
    v: PROTOCOL_VERSION,
    token,
    pid,
    versions: {
      node: versions.node,
      electron: versions.electron,
      chrome: versions.chrome,
    },
  }
}

export function welcomeFrame({ server = 'qqbridge', time = Date.now() } = {}) {
  return { t: 'welcome', v: PROTOCOL_VERSION, server, time }
}

export function requestFrame(id, action, params = {}) {
  return { t: 'req', id, action, params }
}

export function responseFrame(id, data) {
  return { t: 'res', id, ok: true, data }
}

export function errorFrame(id, code, message) {
  return { t: 'res', id, ok: false, code, message: String(message ?? '') }
}

export function eventFrame(event) {
  return { t: 'event', event }
}
