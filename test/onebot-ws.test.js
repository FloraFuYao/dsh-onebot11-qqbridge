/**
 * OneBot 11 WS transport tests: event conversion, dispatch fallback, and a live
 * round trip over a real socket (handshake → action → event push).
 */

import assert from 'node:assert/strict'
import net from 'node:net'
import test from 'node:test'

import { createDispatcher, toOneBotEvent } from '../src/onebot/dispatch.js'
import { createWsServer } from '../src/onebot/ws.js'
import { createFakeDriver } from '../src/driver/fake.js'

test('toOneBotEvent turns a private message into a OneBot event', () => {
  const event = toOneBotEvent(
    { type: 'qq.message', scene: 'private', selfId: 1, userId: 2, messageId: 3, time: 1700000000, message: [{ type: 'text', data: { text: 'hi' } }] },
    { selfId: 1 },
  )
  assert.equal(event.post_type, 'message')
  assert.equal(event.message_type, 'private')
  assert.equal(event.user_id, 2)
  assert.equal(event.raw_message, 'hi')
  assert.equal(event.self_id, 1)
})

test('toOneBotEvent adds group_id and group message_type', () => {
  const event = toOneBotEvent(
    { type: 'qq.message', scene: 'group', selfId: 1, userId: 2, groupId: 99, messageId: 3, message: [{ type: 'text', data: { text: 'yo' } }] },
    { selfId: 1 },
  )
  assert.equal(event.message_type, 'group')
  assert.equal(event.group_id, 99)
  assert.equal(event.sub_type, 'normal')
})

test('toOneBotEvent ignores events it does not model', () => {
  assert.equal(toOneBotEvent({ type: 'qq.probe' }), null)
  assert.equal(toOneBotEvent(null), null)
})

test('dispatcher answers get_status without the driver', async () => {
  const dispatcher = createDispatcher({ driver: { connected: false, call: async () => ({}) } })
  const result = await dispatcher.call('get_status')
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.data, { online: false, good: false })
})

/** Minimal WS client: unmasked frames are accepted by our parser. */
function connectClient(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      const key = Buffer.from('0123456789abcdef').toString('base64')
      socket.write(
        [
          'GET / HTTP/1.1',
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n'),
      )
    })
    let handshake = Buffer.alloc(0)
    let upgraded = false
    let buffer = Buffer.alloc(0)
    const onText = []
    socket.on('data', (chunk) => {
      if (!upgraded) {
        handshake = Buffer.concat([handshake, chunk])
        const end = handshake.indexOf('\r\n\r\n')
        if (end < 0) return
        const head = handshake.subarray(0, end).toString('latin1')
        if (!/^HTTP\/1\.1 101/.test(head)) {
          reject(new Error(`handshake failed: ${head.split('\r\n')[0]}`))
          return
        }
        upgraded = true
        buffer = handshake.subarray(end + 4)
        handshake = Buffer.alloc(0)
        resolve({ socket, onText, send, next })
        if (buffer.length) drain()
        return
      }
      buffer = Buffer.concat([buffer, chunk])
      drain()
    })
    socket.on('error', reject)

    const pending = []
    function next(timeoutMs = 3000) {
      return new Promise((res, rej) => {
        const entry = { res, rej }
        pending.push(entry)
        const timer = setTimeout(() => rej(new Error('ws frame timeout')), timeoutMs)
        entry.timer = timer
      })
    }
    function send(text) {
      const payload = Buffer.from(text, 'utf8')
      const header = [0x81]
      if (payload.length < 126) header.push(payload.length)
      else header.push(126, (payload.length >> 8) & 0xff, payload.length & 0xff)
      socket.write(Buffer.concat([Buffer.from(header), payload]))
    }
    function drain() {
      for (;;) {
        if (buffer.length < 2) return
        let length = buffer[1] & 0x7f
        let offset = 2
        if (length === 126) {
          if (buffer.length < 4) return
          length = buffer.readUInt16BE(2)
          offset = 4
        }
        if (buffer.length < offset + length) return
        const payload = buffer.subarray(offset, offset + length).toString('utf8')
        buffer = buffer.subarray(offset + length)
        onText.push(payload)
        const entry = pending.shift()
        if (entry) {
          clearTimeout(entry.timer)
          try {
            entry.res(JSON.parse(payload))
          } catch (error) {
            entry.rej(error)
          }
        }
      }
    }
  })
}

test('ws server answers actions and pushes events', async () => {
  const driver = createFakeDriver({ selfId: 10001 })
  const server = createWsServer({ driver, selfId: 10001, heartbeatMs: 0 })
  const { port } = await server.start()
  const client = await connectClient(port)

  client.send(JSON.stringify({ action: 'get_status', params: {}, echo: 'a1' }))
  const status = await client.next()
  assert.equal(status.retcode, 0)
  assert.equal(status.echo, 'a1')
  assert.equal(status.data.online, true)

  client.send(JSON.stringify({ action: 'nope', params: {}, echo: 'a2' }))
  const failure = await client.next()
  assert.equal(failure.status, 'failed')
  assert.ok(failure.retcode > 0)

  driver.emitMessage({ scene: 'private', userId: 100002, message: [{ type: 'text', data: { text: '事件来了' } }] })
  const event = await client.next()
  assert.equal(event.post_type, 'message')
  assert.equal(event.raw_message, '事件来了')
  assert.equal(event.self_id, 10001)

  client.socket.destroy()
  await server.stop()
  driver.close()
})

test('ws server refuses a wrong token', async () => {
  const driver = createFakeDriver()
  const server = createWsServer({ driver, token: 'secret', heartbeatMs: 0 })
  const { port } = await server.start()
  await assert.rejects(() => connectClient(port))
  await server.stop()
  driver.close()
})
