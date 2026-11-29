import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import test from 'node:test'
import { BridgeServer } from '../src/bridge/server.js'

const require = createRequire(import.meta.url)
const runtime = require('../src/launcher/injected/runtime.cjs')

test('injected runtime handshakes, answers actions and fails unknown ones loudly', async (t) => {
  const server = new BridgeServer({ port: 0, token: 'runtime-token' })
  await server.start()
  t.after(() => server.stop())

  const ready = once(server, 'ready')
  const handle = runtime.start({
    session: { host: '127.0.0.1', port: server.port, token: 'runtime-token' },
  })
  assert.ok(handle, 'runtime.start returns a handle when a session exists')
  await ready

  const info = await server.call('qqbridge.info')
  assert.equal(info.pid, process.pid)

  const probe = await server.call('qqbridge.probe')
  assert.ok(probe.versions.node)
  assert.equal(typeof probe.moduleCount, 'number')

  await assert.rejects(
    () => server.call('get_login_info'),
    (error) => error.code === 1404,
  )

  handle.close()
})

test('injected runtime stays out of the way without a session', () => {
  const handle = runtime.start({ session: null })
  assert.equal(handle, null)
})
