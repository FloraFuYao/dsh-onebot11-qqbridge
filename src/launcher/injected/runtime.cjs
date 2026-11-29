'use strict'

/**
 * Injected runtime — runs inside QQ's Electron main process.
 *
 * Rules for this file:
 *   - CommonJS and zero dependencies (QQ's main process has no node_modules of ours);
 *   - never write to disk, never print secrets;
 *   - every failure is swallowed: QQ must start even when the sidecar is absent.
 *
 * It is copied into <QQ app dir>/qqbridge/runtime.cjs by `qqbridge patch`.
 */

const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const DEFAULT_SESSION_FILE = path.join(os.homedir(), '.qqbridge', 'session.json')
const RETRY_DELAYS_MS = [0, 500, 1500, 3000, 5000]
const DEBUG = Boolean(process.env.QQBRIDGE_DEBUG)

function debug(...args) {
  if (!DEBUG) return
  try {
    console.error('[qqbridge]', ...args)
  } catch {
    /* no console */
  }
}

function readSession() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DEFAULT_SESSION_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function frameType(frame) {
  return frame && typeof frame === 'object' ? frame.t : undefined
}

function probe() {
  let modules = []
  try {
    modules = Object.keys(require.cache).map((id) => path.basename(id))
  } catch {
    /* ignore */
  }
  const globals = []
  try {
    for (const key of Object.keys(globalThis)) {
      if (/qq|nt|electron|kernel/i.test(key)) globals.push(key)
    }
  } catch {
    /* ignore */
  }
  let electron = null
  try {
    const mod = require('electron')
    electron = {
      appReady: typeof mod?.app?.isReady === 'function' ? mod.app.isReady() : null,
      appVersion: typeof mod?.app?.getVersion === 'function' ? mod.app.getVersion() : null,
      appPath: process.resourcesPath || null,
    }
  } catch {
    /* not electron, or blocked */
  }
  return {
    pid: process.pid,
    platform: process.platform,
    arch: process.arch,
    versions: {
      node: process.versions.node,
      electron: process.versions.electron || null,
      chrome: process.versions.chrome || null,
    },
    electron,
    argv: process.argv.slice(0, 12),
    cwd: process.cwd(),
    moduleCount: modules.length,
    moduleSample: modules.slice(0, 40),
    globals: globals.slice(0, 40),
  }
}

/**
 * Action table. Everything here is "translate a request into a QQ-internal call";
 * business logic belongs to the sidecar. Actions not implemented yet must fail
 * loudly (1404) rather than pretend.
 */
function createHandlers() {
  const notYet = (action) => {
    const error = new Error(`${action} 尚未实现（QQ 能力层未接入）`)
    error.code = 1404
    throw error
  }
  return {
    'qqbridge.info': () => ({
      pid: process.pid,
      versions: process.versions,
      uptime: process.uptime(),
    }),
    'qqbridge.ping': () => ({ pong: Date.now() }),
    'qqbridge.probe': () => probe(),
    get_status: () => ({ online: true, good: true }),
    get_login_info: () => notYet('get_login_info'),
    send_private_msg: () => notYet('send_private_msg'),
    send_group_msg: () => notYet('send_group_msg'),
  }
}

function start(options = {}) {
  const session = Object.prototype.hasOwnProperty.call(options, 'session') ? options.session : readSession()
  if (!session || !session.port) {
    debug('no session file; staying out of the way')
    return null
  }

  const handlers = createHandlers()
  const state = {
    closed: false,
    ready: false,
    socket: null,
    session,
    timer: null,
  }

  const send = (frame) => {
    try {
      if (state.socket && !state.socket.destroyed) state.socket.write(`${JSON.stringify(frame)}\n`)
    } catch (error) {
      debug('write failed', error && error.message)
    }
  }

  const handleRequest = async (frame) => {
    const id = frame.id
    const action = frame.action
    const params = frame.params && typeof frame.params === 'object' ? frame.params : {}
    try {
      const handler = handlers[action]
      if (typeof handler !== 'function') {
        const error = new Error(`unsupported action: ${action}`)
        error.code = 1404
        throw error
      }
      const data = await handler(params)
      send({ t: 'res', id, ok: true, data: data === undefined ? null : data })
    } catch (error) {
      send({
        t: 'res',
        id,
        ok: false,
        code: error && error.code ? error.code : 1500,
        message: String((error && error.message) || error || 'internal error'),
      })
    }
  }

  let attempt = 0
  const connect = () => {
    if (state.closed) return
    let socket
    try {
      socket = net.connect({ host: session.host || '127.0.0.1', port: Number(session.port) })
    } catch (error) {
      debug('connect failed', error && error.message)
      scheduleRetry()
      return
    }
    state.socket = socket
    let buffer = ''

    socket.setNoDelay(true)
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      attempt = 0
      try {
        socket.write(
          `${JSON.stringify({
            t: 'hello',
            v: 1,
            token: session.token || '',
            pid: process.pid,
            versions: {
              node: process.versions.node,
              electron: process.versions.electron || null,
              chrome: process.versions.chrome || null,
            },
          })}\n`,
        )
      } catch (error) {
        debug('hello failed', error && error.message)
      }
      // Do not keep QQ alive just because we have a socket open.
      try {
        socket.unref()
      } catch {
        /* ignore */
      }
    })

    socket.on('data', (chunk) => {
      buffer += chunk
      if (buffer.length > 8 * 1024 * 1024) {
        buffer = ''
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
        } catch {
          continue
        }
        if (frameType(frame) === 'welcome') {
          state.ready = true
          debug('bridge ready')
          continue
        }
        if (frameType(frame) === 'req') {
          void handleRequest(frame)
          continue
        }
        if (frameType(frame) === 'ping') {
          send({ t: 'res', id: frame.id, ok: true, data: { pong: Date.now() } })
          continue
        }
        if (frameType(frame) === 'error') {
          debug('server error', frame.message)
        }
      }
    })

    socket.on('error', (error) => debug('socket error', error && error.message))
    socket.on('close', () => {
      if (state.socket === socket) {
        state.socket = null
        state.ready = false
      }
      if (state.closed) return
      scheduleRetry()
    })
  }

  const scheduleRetry = () => {
    if (state.closed) return
    if (attempt >= RETRY_DELAYS_MS.length) return
    const delay = RETRY_DELAYS_MS[attempt]
    attempt += 1
    state.timer = setTimeout(connect, delay)
    if (typeof state.timer.unref === 'function') state.timer.unref()
  }

  try {
    connect()
  } catch (error) {
    debug('start failed', error && error.message)
    return null
  }

  return {
    get ready() {
      return state.ready
    },
    close() {
      state.closed = true
      if (state.timer) clearTimeout(state.timer)
      try {
        state.socket?.destroy()
      } catch {
        /* ignore */
      }
    },
  }
}

module.exports = { start, probe, readSession }
