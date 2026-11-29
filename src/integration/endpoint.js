/**
 * Protocol-endpoint announcement.
 *
 * Three DSH plugins cooperate without importing each other:
 *   - the channel package (dsh-onebot11-backend) dials OneBot endpoints;
 *   - the application package (dsh-onebot11-extension) consumes the channel;
 *   - a protocol endpoint (qqbridge) publishes where it listens.
 *
 * Two discovery surfaces, because a protocol endpoint may or may not run inside
 * the DSH host process:
 *
 *   1. in-process: globalThis[Symbol.for('dsh-onebot11.protocol')]
 *   2. cross-process: ~/.qqbridge/endpoint.json and GET /integration
 *
 * The shape is deliberately tiny: where to dial, how to authenticate, and how to
 * ask whether it is still alive.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PROTOCOL_SYMBOL = Symbol.for('dsh-onebot11.protocol')
export const ENDPOINT_DIR = path.join(os.homedir(), '.qqbridge')
export const ENDPOINT_FILE = path.join(ENDPOINT_DIR, 'endpoint.json')

/**
 * @typedef {Object} ProtocolEndpoint
 * @property {'qqbridge'} source
 * @property {string} version
 * @property {{transport: 'ws'|'http', url: string, token?: string, headers?: Record<string,string>}} onebot
 *           how the channel package should dial this endpoint
 * @property {{host: string, port: number, token?: string}} [http]
 *           the same service over plain HTTP (actions + GET /integration)
 * @property {number} pid
 * @property {number} startedAt
 * @property {() => Record<string, unknown>} [status]
 *           optional live status when the endpoint runs in this process
 */

/** @param {ProtocolEndpoint} endpoint @param {string} [file] */
export function writeEndpoint(endpoint, file = ENDPOINT_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify({ ...endpoint, status: undefined }, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  return file
}

/** @returns {ProtocolEndpoint|null} */
export function readEndpoint(file = ENDPOINT_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function removeEndpoint(file = ENDPOINT_FILE) {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* already gone */
  }
}

/**
 * Publish the endpoint inside the current process (used when qqbridge runs as a
 * DSH bundle). Returns an undo function that only clears its own value.
 * @param {ProtocolEndpoint} endpoint
 */
export function announceEndpoint(endpoint) {
  globalThis[PROTOCOL_SYMBOL] = endpoint
  return () => {
    if (globalThis[PROTOCOL_SYMBOL] === endpoint) delete globalThis[PROTOCOL_SYMBOL]
  }
}

/** @returns {ProtocolEndpoint|null} */
export function discoverEndpoint() {
  const inProcess = globalThis[PROTOCOL_SYMBOL]
  if (inProcess && typeof inProcess === 'object') return inProcess
  return readEndpoint()
}
