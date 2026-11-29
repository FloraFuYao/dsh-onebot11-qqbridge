import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  announceEndpoint,
  discoverEndpoint,
  PROTOCOL_SYMBOL,
  readEndpoint,
  removeEndpoint,
  writeEndpoint,
} from '../src/integration/endpoint.js'
import { createOneBotServer } from '../src/onebot/server.js'
import { createFakeDriver } from '../src/driver/fake.js'

const sample = {
  source: 'qqbridge',
  version: '0.0.1',
  onebot: { transport: 'http', url: 'http://127.0.0.1:6701/', token: '' },
  http: { host: '127.0.0.1', port: 6701, token: '' },
  pid: 1234,
  startedAt: 1790000000000,
}

test('endpoint file round-trips and is removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbridge-ep-'))
  const file = path.join(dir, 'endpoint.json')
  try {
    writeEndpoint(sample, file)
    const read = readEndpoint(file)
    assert.equal(read.source, 'qqbridge')
    assert.equal(read.onebot.url, sample.onebot.url)
    assert.equal(read.status, undefined, 'functions are not serialized')

    removeEndpoint(file)
    assert.equal(readEndpoint(file), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('in-process announcement wins over the file and can be withdrawn', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbridge-ep-'))
  const previous = globalThis[PROTOCOL_SYMBOL]
  try {
    writeEndpoint({ ...sample, source: 'qqbridge' }, path.join(dir, 'endpoint.json'))
    const live = { ...sample, source: 'qqbridge', version: 'live' }
    const withdraw = announceEndpoint(live)
    assert.equal(discoverEndpoint().version, 'live')
    withdraw()
    assert.equal(globalThis[PROTOCOL_SYMBOL], previous)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /integration publishes where to dial', async (t) => {
  const server = createOneBotServer({
    driver: createFakeDriver(),
    port: 0,
    integration: () => sample,
  })
  const { port } = await server.start()
  t.after(() => server.stop())

  const response = await fetch(`http://127.0.0.1:${port}/integration`)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.source, 'qqbridge')
  assert.equal(body.onebot.transport, 'http')
  assert.equal(body.online, true)
})
