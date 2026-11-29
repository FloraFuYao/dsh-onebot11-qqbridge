/**
 * OneBot 11 endpoint: HTTP actions + forward WebSocket.
 *
 * Both transports share one `dispatch` path. HTTP accepts the classic
 * `POST /<action>` form as well as `{action,params}` bodies, because the DSH
 * backend probes with the former. WebSocket is what the backend prefers: it
 * carries events as well as actions.
 */

import http from 'node:http'
import { WebSocketServer } from 'ws'
import { BridgeError, ErrorCode } from '../bridge/protocol.js'

const MAX_BODY_BYTES = 8 * 1024 * 1024

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function tokenFromRequest(req, url) {
  const header = req.headers.authorization ?? ''
  if (header.startsWith('Bearer ')) return header.slice(7)
  if (header.startsWith('Token ')) return header.slice(6)
  return url.searchParams.get('access_token') ?? ''
}

function authorize(req, url, token) {
  if (!token) return true
  return tokenFromRequest(req, url) === token
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new BridgeError(ErrorCode.badRequest, 'request body too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function createOneBotServer({
  driver,
  host = '127.0.0.1',
  port = 0,
  token = '',
  logger = null,
  appVersion = '0.0.0',
  integration = null,
} = {}) {
  let server = null
  let wss = null
  const clients = new Set()

  async function dispatch(action, params) {
    if (action === 'get_version_info') {
      return { app_name: 'qqbridge', app_version: appVersion, protocol_version: 'v11', version: 'v11' }
    }
    if (action === 'get_status') {
      const base = { online: Boolean(driver.connected), good: Boolean(driver.connected) }
      if (!driver.connected) return base
      try {
        const status = await driver.call('get_status', params)
        return { ...base, ...(status ?? {}) }
      } catch {
        return base
      }
    }
    return driver.call(action, params)
  }

  const broadcast = (event) => {
    if (!clients.size) return
    const text = JSON.stringify(event)
    for (const socket of clients) {
      if (socket.readyState === 1) {
        try {
          socket.send(text)
        } catch {
          /* a dead socket is removed by its close handler */
        }
      }
    }
  }

  const offEvent = typeof driver.onEvent === 'function' ? driver.onEvent(broadcast) : null

  async function handle(req, res) {
    let url
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
    } catch {
      sendJson(res, 400, { status: 'failed', retcode: ErrorCode.badRequest, data: null })
      return
    }

    if (req.method === 'GET' && url.pathname === '/integration') {
      const payload = typeof integration === 'function' ? integration() : integration
      sendJson(res, 200, { ...(payload ?? {}), online: Boolean(driver.connected) })
      return
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      sendJson(res, 200, {
        app: 'qqbridge',
        version: appVersion,
        protocol: 'onebot11',
        online: Boolean(driver.connected),
      })
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'GET, POST' })
      res.end()
      return
    }
    if (!authorize(req, url, token)) {
      sendJson(res, 401, { status: 'failed', retcode: ErrorCode.forbidden, data: null })
      return
    }

    let payload
    try {
      payload = JSON.parse((await readBody(req)) || '{}')
    } catch (error) {
      sendJson(res, 400, {
        status: 'failed',
        retcode: error instanceof BridgeError ? error.code : ErrorCode.badRequest,
        data: null,
        message: error.message,
      })
      return
    }

    // OneBot 11 clients use both shapes: `{action}` bodies and `POST /<action>`.
    const pathAction = url.pathname.replace(/^\/+|\/+$/g, '')
    const action = typeof payload?.action === 'string' && payload.action ? payload.action : pathAction || undefined
    const echo = payload?.echo ?? null
    if (typeof action !== 'string' || !action) {
      sendJson(res, 400, { status: 'failed', retcode: ErrorCode.badRequest, data: null, echo })
      return
    }
    const params = payload.params && typeof payload.params === 'object' ? payload.params : payload

    try {
      const data = await dispatch(action, params)
      sendJson(res, 200, { status: 'ok', retcode: 0, data: data ?? null, echo })
    } catch (error) {
      const retcode = error instanceof BridgeError ? error.retcode : ErrorCode.internal
      if (!(error instanceof BridgeError)) logger?.warn?.(`action ${action} failed: ${error.message}`)
      sendJson(res, 200, { status: 'failed', retcode, data: null, echo, message: error.message })
    }
  }

  function attachSocket(socket) {
    clients.add(socket)
    const selfId = Number(driver.self?.uin) || 0
    socket.send(
      JSON.stringify({
        time: Math.floor(Date.now() / 1000),
        self_id: selfId,
        post_type: 'meta_event',
        meta_event_type: 'lifecycle',
        sub_type: 'connect',
      }),
    )
    socket.on('message', async (raw) => {
      let payload
      try {
        payload = JSON.parse(raw.toString())
      } catch {
        return
      }
      const action = payload?.action
      const echo = payload?.echo ?? null
      if (typeof action !== 'string' || !action) return
      const params = payload.params && typeof payload.params === 'object' ? payload.params : {}
      try {
        const data = await dispatch(action, params)
        socket.send(JSON.stringify({ status: 'ok', retcode: 0, data: data ?? null, echo }))
      } catch (error) {
        socket.send(
          JSON.stringify({
            status: 'failed',
            retcode: error instanceof BridgeError ? error.retcode : ErrorCode.internal,
            data: null,
            echo,
            message: error.message,
          }),
        )
      }
    })
    socket.on('close', () => clients.delete(socket))
    socket.on('error', () => clients.delete(socket))
  }

  return {
    get address() {
      const info = server?.address()
      return info && typeof info === 'object' ? `${info.address}:${info.port}` : null
    },
    async start() {
      if (server) return { port: server.address().port }
      server = http.createServer((req, res) => {
        handle(req, res).catch((error) => {
          logger?.error?.(`http handler failed: ${error.message}`)
          if (!res.headersSent) sendJson(res, 500, { status: 'failed', retcode: ErrorCode.internal, data: null })
        })
      })
      wss = new WebSocketServer({ noServer: true })
      server.on('upgrade', (req, socket, head) => {
        let url
        try {
          url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
        } catch {
          socket.destroy()
          return
        }
        if (!authorize(req, url, token)) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
          socket.destroy()
          return
        }
        wss.handleUpgrade(req, socket, head, (ws) => attachSocket(ws))
      })
      await new Promise((resolve, reject) => {
        const fallbacks = [port, 6701, 6703].filter((value, index, all) => all.indexOf(value) === index)
        let index = 0
        const listen = () => {
          const candidate = fallbacks[index]
          const onError = (error) => {
            if (error?.code === 'EADDRINUSE' && index < fallbacks.length - 1) {
              index += 1
              logger?.warn?.(`port ${candidate} busy, trying ${fallbacks[index]}`)
              server.off('error', onError)
              listen()
              return
            }
            server.off('error', onError)
            reject(error)
          }
          server.once('error', onError)
          server.listen(candidate, host, () => {
            server.off('error', onError)
            resolve()
          })
        }
        listen()
      })
      return { port: server.address().port }
    },
    async stop() {
      offEvent?.()
      for (const socket of clients) {
        try {
          socket.terminate()
        } catch {
          /* already gone */
        }
      }
      clients.clear()
      wss?.close()
      wss = null
      const current = server
      server = null
      if (!current) return
      await new Promise((resolve) => current.close(() => resolve()))
    },
  }
}
