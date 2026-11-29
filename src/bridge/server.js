/**
 * Sidecar side of the bridge: one authenticated TCP client (the QQ process),
 * request/response pairing, and event fan-out.
 */

import { EventEmitter } from 'node:events'
import net from 'node:net'
import {
  BridgeError,
  ErrorCode,
  createFrameReader,
  encodeFrame,
  eventFrame,
  requestFrame,
  responseFrame,
  welcomeFrame,
} from './protocol.js'

const HANDSHAKE_TIMEOUT_MS = 10_000

export class BridgeServer extends EventEmitter {
  #server = null
  #client = null
  #seq = 0
  #pending = new Map()
  #stopping = false

  constructor({ host = '127.0.0.1', port = 0, token = '', logger = null, requestTimeoutMs = 15_000 } = {}) {
    super()
    this.host = host
    this.port = port
    this.token = token
    this.logger = logger
    this.requestTimeoutMs = requestTimeoutMs
  }

  get address() {
    const info = this.#server?.address()
    return info && typeof info === 'object' ? `${info.address}:${info.port}` : null
  }

  get connected() {
    return Boolean(this.#client?.ready)
  }

  get clientInfo() {
    return this.#client?.info ?? null
  }

  async start() {
    if (this.#server) return { port: this.#server.address().port }
    this.#stopping = false
    this.#server = net.createServer((socket) => this.#attach(socket))
    this.#server.on('error', (error) => {
      this.logger?.error?.(`bridge server error: ${error.message}`)
      this.emit('error', error)
    })
    await new Promise((resolve, reject) => {
      this.#server.once('error', reject)
      this.#server.listen(this.port, this.host, () => {
        this.#server.off('error', reject)
        resolve()
      })
    })
    this.port = this.#server.address().port
    this.logger?.debug?.(`bridge listening on ${this.host}:${this.port}`)
    return { port: this.port }
  }

  async stop() {
    this.#stopping = true
    this.#failPending(new BridgeError(ErrorCode.notConnected, 'bridge stopped'))
    this.#client?.socket.destroy()
    this.#client = null
    const server = this.#server
    this.#server = null
    if (!server) return
    await new Promise((resolve) => server.close(() => resolve()))
  }

  /**
   * Send one action to the QQ side and resolve with its `data`.
   * @returns {Promise<unknown>}
   */
  call(action, params = {}, { timeoutMs = this.requestTimeoutMs } = {}) {
    const client = this.#client
    if (!client?.ready) {
      return Promise.reject(new BridgeError(ErrorCode.notConnected, 'QQ 端未连接（先启动打了补丁的 QQ）'))
    }
    const id = ++this.#seq
    const frame = requestFrame(id, action, params)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new BridgeError(ErrorCode.timeout, `action ${action} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()
      this.#pending.set(id, { resolve, reject, timer, action })
      try {
        client.socket.write(encodeFrame(frame))
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(new BridgeError(ErrorCode.notConnected, `write failed: ${error.message}`))
      }
    })
  }

  #attach(socket) {
    socket.setNoDelay(true)
    if (this.#client) {
      // A second QQ is not something this design supports; refuse instead of
      // silently stealing the request queue.
      socket.end(encodeFrame({ t: 'error', code: ErrorCode.forbidden, message: 'already connected' }))
      return
    }
    const client = { socket, ready: false, info: null }
    this.#client = client

    const timer = setTimeout(() => {
      if (!client.ready) {
        this.logger?.warn?.('bridge handshake timed out')
        socket.destroy()
      }
    }, HANDSHAKE_TIMEOUT_MS)
    timer.unref?.()

    const reader = createFrameReader({
      onFrame: (frame) => this.#handle(client, frame),
      onError: (error) => this.logger?.warn?.(`bridge frame error: ${error.message}`),
    })

    socket.setEncoding('utf8')
    socket.on('data', (chunk) => reader(chunk))
    socket.on('error', (error) => this.logger?.warn?.(`bridge socket error: ${error.message}`))
    socket.on('close', () => {
      clearTimeout(timer)
      if (this.#client === client) this.#client = null
      if (client.ready) {
        this.logger?.warn?.('QQ 端断开')
        this.emit('close')
      }
      this.#failPending(new BridgeError(ErrorCode.notConnected, 'QQ 端断开'))
    })
  }

  #handle(client, frame) {
    if (!client.ready) {
      if (frame.t !== 'hello') {
        client.socket.destroy()
        return
      }
      if (this.token && frame.token !== this.token) {
        this.logger?.warn?.('bridge hello rejected: bad token')
        client.socket.end(encodeFrame({ t: 'error', code: ErrorCode.forbidden, message: 'bad token' }))
        return
      }
      client.ready = true
      client.info = { pid: frame.pid, versions: frame.versions, connectedAt: Date.now() }
      client.socket.write(encodeFrame(welcomeFrame()))
      this.logger?.info?.(`QQ 端已连接（pid ${frame.pid}）`)
      this.emit('ready', client.info)
      return
    }

    switch (frame.t) {
      case 'res': {
        const pending = this.#pending.get(frame.id)
        if (!pending) return
        this.#pending.delete(frame.id)
        clearTimeout(pending.timer)
        if (frame.ok) {
          pending.resolve(frame.data)
        } else {
          pending.reject(new BridgeError(frame.code ?? ErrorCode.internal, frame.message ?? 'action failed'))
        }
        return
      }
      case 'event':
        this.emit('event', frame.event)
        return
      case 'ping':
        client.socket.write(encodeFrame(responseFrame(frame.id, { pong: Date.now() })))
        return
      default:
        this.logger?.debug?.(`bridge: ignoring frame ${frame.t}`)
    }
  }

  #failPending(error) {
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer)
      this.#pending.delete(id)
      pending.reject(error)
    }
  }
}

export { eventFrame }
