/**
 * Configuration and the one-time session handshake file.
 *
 * The session file is the only thing written outside the workspace: the injected
 * runtime runs inside QQ's main process and must not depend on our CLI being
 * alive, so it reads {host, port, token} from a fixed path.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SESSION_DIR = path.join(os.homedir(), '.qqbridge')
export const SESSION_FILE = path.join(SESSION_DIR, 'session.json')
export const DEFAULT_CONFIG_FILE = 'qqbridge.config.json'

export const DEFAULT_CONFIG = {
  bridge: {
    host: '127.0.0.1',
    port: 6700,
    token: '',
  },
  onebot: {
    http: {
      enabled: true,
      host: '127.0.0.1',
      port: 6701,
      token: '',
    },
    // Forward WS: consumers (DSH channel layer) connect to us.
    ws: {
      enabled: true,
      host: '127.0.0.1',
      port: 6702,
      path: '/',
      token: '',
      heartbeatMs: 30000,
    },
    // Reverse WS: we dial out, NapCat-style `websocketClients`.
    reverse: {
      enabled: false,
      url: '',
      token: '',
      reconnectMs: 3000,
    },
  },
  qq: {
    appDir: '',
  },
  log: {
    level: 'info',
  },
}

export function cloneConfig(config) {
  return JSON.parse(JSON.stringify(config))
}

export function mergeConfig(base, override) {
  const out = cloneConfig(base)
  for (const [key, value] of Object.entries(override ?? {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object') {
      out[key] = mergeConfig(out[key], value)
    } else if (value !== undefined) {
      out[key] = value
    }
  }
  return out
}

/** @returns {{config: typeof DEFAULT_CONFIG, path: string|null}} */
export function loadConfig(file = process.env.QQBRIDGE_CONFIG || DEFAULT_CONFIG_FILE) {
  if (!file) return { config: cloneConfig(DEFAULT_CONFIG), path: null }
  const resolved = path.resolve(file)
  if (!fs.existsSync(resolved)) return { config: cloneConfig(DEFAULT_CONFIG), path: resolved }
  const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'))
  return { config: mergeConfig(DEFAULT_CONFIG, parsed), path: resolved }
}

export function saveConfig(config, file) {
  const resolved = path.resolve(file)
  fs.mkdirSync(path.dirname(resolved), { recursive: true })
  fs.writeFileSync(resolved, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  return resolved
}

export function writeSession(session) {
  fs.mkdirSync(SESSION_DIR, { recursive: true })
  const payload = { ...session, startedAt: session.startedAt ?? Date.now() }
  fs.writeFileSync(SESSION_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return SESSION_FILE
}

export function readSession() {
  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
  } catch {
    return null
  }
}

export function removeSession() {
  try {
    fs.rmSync(SESSION_FILE, { force: true })
  } catch {
    /* nothing to remove */
  }
}
