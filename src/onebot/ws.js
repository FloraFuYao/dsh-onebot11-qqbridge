/**
 * OneBot 11 WebSocket transport — hand-written, zero dependencies.
 *
 * Two shapes, both required by real consumers:
 *   forward  : we listen; the consumer (DSH channel layer) connects to us.
 *   reverse  : we connect out to a consumer that expects a protocol端 to dial in
 *              (NapCat-style `websocketClients`, e.g. the old 8080 bridge).
 *
 * Only text frames are used; both directions carry one JSON object per frame.
 * Ping/pong and close are handled so a dead consumer gets detected instead of
 * silently swallowing events.
 */

import crypto from 'node:crypto'
import http from 'node:http'
import net from 'node:net'

import { createDispatcher, toOneBotEvent } from './dispatch.js'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_FRAME_BYTES = 16 * 1024 * 1024
/** RFC 6455 opcodes we care about. */
const OP_TEXT = 0x1
const OP_BINARY = 0x2
const OP_CLOSE = 0x8
const OP_PING = 0x9
const OP_PONG = 0xa

/** @param {string} value @param {boolean} mask */
function encodeFrame(value, mask = false) {
  const payload = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8')
  const length = payload.length
  const header = []
  let firstByte = 0x80 | OP_TEXT
  let secondByte = mask ? 0x80 : 0
  if (length < 126) {
    header.push(firstByte, secondByte | length)
  } else if (length < 65536) {
    header.push(firstByte, secondByte | 126, (length >> 8) & 0xff, length & 0xff)
  } else {
    header.push(firstByte, secondByte | 127)
    const big = Buffer.alloc(8)
    big.writeBigUInt64BE(BigInt(length))
    for (const byte of big) header.push(byte)
  }
  if (!mask) return Buffer.concat([Buffer.from(header), payload])
  const maskKey = crypto.randomBytes(4)
  const masked = Buffer.alloc(length)
  for (let i = 0; i < length; i += 1) masked[i] = payload[i] ^ maskKey[i % 4]
  return Buffer.concat([Buffer.from(header), maskKey, masked])
}

/**
 * Incremental frame parser: feed it bytes, get complete text messages back.
 * Returns a function that takes a chunk and calls `onMessage(text)` per frame.
 */
function createFrameParser({ onMessage, onPing, onClose }) {
  let buffer = Buffer.alloc(0)
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      if (buffer.length < 2) return
      const first = buffer[0]
      const second = buffer[1]
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let length = second & 0x7f
      let offset = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        offset = 10
      }
      if (length > MAX_FRAME_BYTES) {
        onClose?.('frame too large')
        return
      }
      let maskKey = null
      if (masked) {
        if (buffer.length < offset + 4) return
        maskKey = buffer.subarray(offset, offset + 4)
        offset += 4
      }
      if (buffer.length < offset + length) return
      const payload = Buffer.from(buffer.subarray(offset, offset + length))
      if (maskKey) for (let i = 0; i < payload.length; i += 1) payload[i] ^= maskKey[i % 4]
      buffer = buffer.subarray(offset + length)
      if (opcode === OP_TEXT || opcode === OP_BINARY) onMessage?.(payload.toString('utf8'))
      else if (opcode === OP_PING) onPing?.(payload)
      else if (opcode === OP_CLOSE) {
        onClose?.('peer closed')
        return
      }
    }
  }
}

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64')
}

function tokenOk(headerToken, expected) {
  if (!expected) return true
  return headerToken === `Bearer ${expected}` || headerToken === `Token ${expected}` || headerToken === expected
}

/** Handle one JSON request frame and answer on the same socket. */
async function answerFrame(socket, dispatcher, raw, ping) {
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    socket.write(encodeFrame(JSON.stringify({ status: 'failed', retcode: 1400, data: null, message: 'not json' })))
    return
  }
  const action = typeof payload?.action === 'string' ? payload.action : ''
  const echo = payload?.echo ?? null
  if (!action) {
    socket.write(encodeFrame(JSON.stringify({ status: 'failed', retcode: 1400, data: null, echo })))
    return
  }
  const params = payload.params && typeof payload.params === 'object' ? payload.params : {}
  const result = await dispatcher.call(action, params)
  if (echo !== null) result.echo = echo
  if (ping) result.time = Math.floor(Date.now() / 1000)
  socket.write(encodeFrame(JSON.stringify(result)))
}

/**
 * Forward WS: we listen, consumers connect. NapCat-compatible shape.
 *
 * @param {{driver: any, host?: string, port?: number, path?: string, token?: string,
 *          selfId?: number, appVersion?: string, logger?: any, heartbeatMs?: number}} options
 */
export function createWsServer({
  driver,
  host = '127.0.0.1',
  port = 0,
  path = '/',
  token = '',
  selfId = 0,
  appVersion = '0.0.0',
  logger = null,
  heartbeatMs = 30000,
} = {}) {
  const dispatcher = createDispatcher({ driver, appVersion, logger })
  const clients = new Set()
  let server = null
  let heartbeat = null
  let unsubscribe = null

  const broadcast = (event) => {
    const onebot = toOneBotEvent(event, { selfId })
    if (!onebot) return
    const frame = encodeFrame(JSON.stringify(onebot))
    for (const socket of clients) {
      try {
        socket.write(frame)
      } catch {
        clients.delete(socket)
      }
    }
  }

  function handleUpgrade(req, socket) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? host}`)
    if (path !== '/' && url.pathname !== path) {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n')
      return
    }
    if (!tokenOk(req.headers.authorization ?? url.searchParams.get('access_token'), token)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
      return
    }
    const key = req.headers['sec-websocket-key']
    if (!key) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey(key)}`,
        '',
        '',
      ].join('\r\n'),
    )
    socket.setNoDelay(true)
    clients.add(socket)
    logger?.info?.(`onebot ws: consumer connected (${clients.size} total)`)

    const parse = createFrameParser({
      onMessage: (text) => {
        answerFrame(socket, dispatcher, text, true).catch((error) => logger?.warn?.(`ws action failed: ${error.message}`))
      },
      onPing: (payload) => {
        try {
          socket.write(encodeFrame(payload, true))
        } catch {
          /* socket is going away */
        }
      },
      onClose: () => {
        clients.delete(socket)
        socket.destroy()
      },
    })

    socket.on('data', (chunk) => parse(chunk))
    socket.on('error', () => {
      clients.delete(socket)
    })
    socket.on('close', () => {
      clients.delete(socket)
      logger?.info?.(`onebot ws: consumer gone (${clients.size} left)`)
    })
  }

  return {
    get port() {
      const info = server?.address()
      return info && typeof info === 'object' ? info.port : null
    },
    get clients() {
      return clients.size
    },
    async start() {
      if (server) return { port: this.port }
      server = http.createServer((req, res) => {
        res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8', upgrade: 'websocket' })
        res.end('WebSocket only\n')
      })
      server.on('upgrade', (req, socket) => handleUpgrade(req, socket))
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          resolve()
        })
      })
      unsubscribe = driver.onEvent?.(broadcast) ?? null
      if (heartbeatMs > 0) {
        heartbeat = setInterval(() => {
          const frame = encodeFrame(JSON.stringify({ post_type: 'meta_event', meta_event_type: 'heartbeat', time: Math.floor(Date.now() / 1000), self_id: selfId, status: { online: Boolean(driver.connected), good: Boolean(driver.connected) }, interval: heartbeatMs }))
          for (const socket of clients) {
            try {
              socket.write(frame)
            } catch {
              clients.delete(socket)
            }
          }
        }, heartbeatMs)
        heartbeat.unref?.()
      }
      return { port: this.port }
    },
    async stop() {
      if (heartbeat) clearInterval(heartbeat)
      heartbeat = null
      if (typeof unsubscribe === 'function') unsubscribe()
      unsubscribe = null
      for (const socket of clients) {
        try {
          socket.destroy()
        } catch {
          /* already gone */
        }
      }
      clients.clear()
      const current = server
      server = null
      if (!current) return
      await new Promise((resolve) => current.close(() => resolve()))
    },
  }
}

/**
 * Reverse WS: we dial out to a consumer (NapCat-style websocketClients).
 * Reconnects with a fixed delay; events emitted while down are simply dropped.
 *
 * @param {{driver: any, url: string, token?: string, selfId?: number, appVersion?: string,
 *          logger?: any, reconnectMs?: number}} options
 */
export function createWsClient({
  driver,
  url,
  token = '',
  selfId = 0,
  appVersion = '0.0.0',
  logger = null,
  reconnectMs = 3000,
} = {}) {
  const dispatcher = createDispatcher({ driver, appVersion, logger })
  let socket = null
  let timer = null
  let stopping = false
  let unsubscribe = null

  const send = (value) => {
    if (!socket) return false
    try {
      socket.write(encodeFrame(value, true))
      return true
    } catch {
      return false
    }
  }

  const broadcast = (event) => {
    const onebot = toOneBotEvent(event, { selfId })
    if (onebot) send(JSON.stringify(onebot))
  }

  function dial() {
    if (stopping) return
    let target
    try {
      target = new URL(url)
    } catch (error) {
      logger?.error?.(`onebot reverse ws: bad url ${url}: ${error.message}`)
      return
    }
    const isSecure = target.protocol === 'wss:'
    const options = {
      host: target.hostname,
      port: Number(target.port || (isSecure ? 443 : 80)),
      path: `${target.pathname || '/'}${target.search || ''}`,
    }
    const key = crypto.randomBytes(16).toString('base64')
    const headers = [
      `GET ${options.path} HTTP/1.1`,
      `Host: ${target.host}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
    ]
    if (token) headers.push(`Authorization: Bearer ${token}`)
    headers.push('', '')
    const handshake = headers.join('\r\n')

    const connect = isSecure ? null : net.connect
    if (!connect) {
      logger?.error?.('onebot reverse ws: wss:// not supported without a TLS socket; use ws:// on localhost')
      return
    }
    const conn = connect(options)
    let handshakeBuffer = Buffer.alloc(0)
    let upgraded = false
    let parse = null

    conn.on('connect', () => conn.write(handshake))
    conn.on('data', (chunk) => {
      if (!upgraded) {
        handshakeBuffer = Buffer.concat([handshakeBuffer, chunk])
        const end = handshakeBuffer.indexOf('\r\n\r\n')
        if (end < 0) return
        const head = handshakeBuffer.subarray(0, end).toString('latin1')
        if (!/^HTTP\/1\.1 101/.test(head)) {
          logger?.warn?.(`onebot reverse ws: handshake rejected by ${url}`)
          conn.destroy()
          return
        }
        upgraded = true
        socket = conn
        logger?.info?.(`onebot reverse ws: connected to ${url}`)
        parse = createFrameParser({
          onMessage: (text) => {
            answerFrame(conn, dispatcher, text, true).catch((error) => logger?.warn?.(`reverse ws action failed: ${error.message}`))
          },
          onPing: (payload) => {
            try {
              conn.write(encodeFrame(payload, true))
            } catch {
              /* going away */
            }
          },
          onClose: () => conn.destroy(),
        })
        const rest = handshakeBuffer.subarray(end + 4)
        handshakeBuffer = Buffer.alloc(0)
        if (rest.length) parse(rest)
        return
      }
      parse?.(chunk)
    })
    conn.on('error', (error) => logger?.warn?.(`onebot reverse ws: ${error.message}`))
    conn.on('close', () => {
      if (socket === conn) socket = null
      if (stopping) return
      timer = setTimeout(dial, reconnectMs)
      timer.unref?.()
    })
  }

  return {
    get connected() {
      return Boolean(socket)
    },
    start() {
      stopping = false
      unsubscribe = driver.onEvent?.(broadcast) ?? null
      dial()
    },
    stop() {
      stopping = true
      if (timer) clearTimeout(timer)
      timer = null
      if (typeof unsubscribe === 'function') unsubscribe()
      unsubscribe = null
      const current = socket
      socket = null
      try {
        current?.destroy()
      } catch {
        /* already gone */
      }
    },
  }
}
