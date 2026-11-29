import assert from 'node:assert/strict'
import net from 'node:net'
import { once } from 'node:events'
import test from 'node:test'
import { BridgeServer } from '../src/bridge/server.js'
import { createFrameReader, encodeFrame } from '../src/bridge/protocol.js'

const TOKEN = 'test-token'

async function connectClient(port, { token = TOKEN, onRequest = null } = {}) {
  const socket = net.connect({ host: '127.0.0.1', port })
  socket.setEncoding('utf8')
  const frames = []
  const waiters = []
  const push = createFrameReader({
    onFrame(frame) {
      frames.push(frame)
      if (frame.t === 'req' && onRequest) onRequest(frame)
      for (const waiter of [...waiters]) {
        if (waiter.match(frame)) {
          waiters.splice(waiters.indexOf(waiter), 1)
          waiter.resolve(frame)
        }
      }
    },
  })
  socket.on('data', (chunk) => push(chunk))
  await once(socket, 'connect')
  socket.write(encodeFrame({ t: 'hello', v: 1, token, pid: 4321, versions: { node: '20.0.0' } }))
  return {
    socket,
    frames,
    next(match, timeoutMs = 2000) {
      return new Promise((resolve, reject) => {
        const waiter = { match, resolve }
        waiters.push(waiter)
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error('timeout waiting for frame'))
        }, timeoutMs)
        timer.unref()
      })
    },
  }
}

test('handshake, request round trip and event fan-out', async (t) => {
  const server = new BridgeServer({ port: 0, token: TOKEN })
  await server.start()
  t.after(() => server.stop())

  let client
  client = await connectClient(server.port, {
    onRequest: (frame) => {
      client.socket.write(encodeFrame({ t: 'res', id: frame.id, ok: true, data: { action: frame.action, params: frame.params } }))
    },
  })
  const welcome = await client.next((frame) => frame.t === 'welcome')
  assert.equal(welcome.v, 1)
  assert.equal(server.connected, true)
  assert.equal(server.clientInfo.pid, 4321)

  const data = await server.call('qqbridge.ping', { hello: 'world' })
  assert.deepEqual(data, { action: 'qqbridge.ping', params: { hello: 'world' } })

  const eventPromise = once(server, 'event')
  client.socket.write(encodeFrame({ t: 'event', event: { type: 'qq.message', messageId: 1 } }))
  const [event] = await eventPromise
  assert.equal(event.type, 'qq.message')

  client.socket.destroy()
  await once(server, 'close')
  await assert.rejects(() => server.call('qqbridge.ping'), (error) => error.code === 1100)
})

test('hello with a bad token is rejected', async (t) => {
  const server = new BridgeServer({ port: 0, token: TOKEN })
  await server.start()
  t.after(() => server.stop())

  const socket = net.connect({ host: '127.0.0.1', port: server.port })
  socket.setEncoding('utf8')
  socket.resume()
  const closed = once(socket, 'close')
  await once(socket, 'connect')
  socket.write(encodeFrame({ t: 'hello', v: 1, token: 'wrong', pid: 1 }))
  await Promise.race([
    closed,
    new Promise((_, reject) => setTimeout(() => reject(new Error('socket did not close')), 3000)),
  ])
  assert.equal(server.connected, false)
})

test('call without a client rejects instead of hanging', async (t) => {
  const server = new BridgeServer({ port: 0, token: TOKEN })
  await server.start()
  t.after(() => server.stop())
  await assert.rejects(() => server.call('qqbridge.ping'), (error) => error.code === 1100)
})
