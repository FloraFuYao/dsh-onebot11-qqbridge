import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { patch, patchStatus, unpatch } from '../src/launcher/patch.js'

function makeFixture({ main = './application.asar/app_launcher/index.js' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbridge-'))
  const appDir = path.join(root, 'resources', 'app')
  fs.mkdirSync(appDir, { recursive: true })
  fs.writeFileSync(
    path.join(appDir, 'package.json'),
    `${JSON.stringify({ name: 'qq-chat', version: '9.9.36-53644', main }, null, 2)}\n`,
  )
  return { root, appDir }
}

test('patch is reversible and keeps a backup', () => {
  const { root, appDir } = makeFixture()
  try {
    const statusBefore = patchStatus(root)
    assert.equal(statusBefore.patched, false)
    assert.equal(statusBefore.packageMain, './application.asar/app_launcher/index.js')

    const result = patch(root)
    assert.equal(result.already, false)
    assert.equal(result.originalMain, './application.asar/app_launcher/index.js')

    const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))
    assert.equal(pkg.main, './qqbridge.boot.cjs')
    assert.ok(fs.existsSync(path.join(appDir, 'qqbridge.boot.cjs')))
    assert.ok(fs.existsSync(path.join(appDir, 'qqbridge', 'runtime.cjs')))
    assert.ok(fs.existsSync(path.join(appDir, '.qqbridge.json')))
    assert.ok(fs.existsSync(path.join(appDir, '.qqbridge.package.json.bak')))

    const boot = fs.readFileSync(path.join(appDir, 'qqbridge.boot.cjs'), 'utf8')
    assert.match(boot, /application\.asar\/app_launcher\/index\.js/)
    assert.match(boot, /qqbridge\/runtime\.cjs/)

    const patched = patch(root)
    assert.equal(patched.already, true)

    const undone = unpatch(root)
    assert.equal(undone.patched, false)
    const restored = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))
    assert.equal(restored.main, './application.asar/app_launcher/index.js')
    assert.ok(!fs.existsSync(path.join(appDir, 'qqbridge.boot.cjs')))
    assert.ok(!fs.existsSync(path.join(appDir, '.qqbridge.json')))
    assert.ok(!fs.existsSync(path.join(appDir, '.qqbridge.package.json.bak')))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('refuses to overwrite another protocol endpoint patch', () => {
  const { root } = makeFixture({ main: './loadNapCat.js' })
  try {
    assert.throws(() => patch(root), /别的协议端/)
    const status = patchStatus(root)
    assert.equal(status.patched, false)
    assert.equal(status.conflicts.length, 1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('unpatch without a manifest is a no-op', () => {
  const { root } = makeFixture()
  try {
    const result = unpatch(root)
    assert.equal(result.patched, false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
