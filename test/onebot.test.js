import assert from 'node:assert/strict'
import test from 'node:test'
import { createOneBotServer } from '../src/onebot/server.js'
import { createFakeDriver } from '../src/driver/fake.js'

const TOKEN = 'http-token'

async function startServer(t, options = {}) {
  const driver = options.driver ?? createFakeDriver()
  const server = createOneBotServer({ driver, port: 0, token: options.token ?? TOKEN, appVersion: '0.0.1' })
  const { port } = await server.start()
  t.after(() => server.stop())
  const url = `http://127.0.0.1:${port}/`
  const call = async (body, { token = TOKEN } = {}) => {
    const headers = { 'content-type': 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  return { driver, server, url, call }
}

test('standard actions answer with OneBot 11 envelopes', async (t) => {
  const { call } = await startServer(t)

  const status = await call({ action: 'get_status', echo: 's1' })
  assert.equal(status.status, 200)
  assert.deepEqual(status.body.status, 'ok')
  assert.equal(status.body.retcode, 0)
  assert.equal(status.body.data.online, true)
  assert.equal(status.body.echo, 's1')

  const version = await call({ action: 'get_version_info' })
  assert.equal(version.body.data.app_name, 'qqbridge')
  assert.equal(version.body.data.protocol_version, 'v11')

  const login = await call({ action: 'get_login_info' })
  assert.equal(login.body.data.user_id, 10001)

  const sent = await call({ action: 'send_private_msg', params: { user_id: 100002, message: 'hi' } })
  assert.equal(sent.body.status, 'ok')
  assert.equal(typeof sent.body.data.message_id, 'number')
})

test('unknown actions map to retcode 1404 and do not throw', async (t) => {
  const { call } = await startServer(t)
  const result = await call({ action: 'definitely_not_an_action' })
  assert.equal(result.status, 200)
  assert.equal(result.body.status, 'failed')
  assert.equal(result.body.retcode, 1404)
})

test('token is enforced', async (t) => {
  const { call, url } = await startServer(t)
  const unauthorized = await call({ action: 'get_status' }, { token: null })
  assert.equal(unauthorized.status, 401)
  assert.equal(unauthorized.body.status, 'failed')

  const response = await fetch(url)
  assert.equal(response.status, 200)
  const info = await response.json()
  assert.equal(info.app, 'qqbridge')
})

test('bad JSON and missing action fail with 1400', async (t) => {
  const { url } = await startServer(t)
  const badJson = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: '{not json',
  })
  assert.equal(badJson.status, 400)
  assert.equal((await badJson.json()).retcode, 1400)

  const missing = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ params: {} }),
  })
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).retcode, 1400)
})
