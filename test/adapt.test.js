import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { captureSurface } from '../src/adapt/surface.js'
import { diffSurfaces, suggestRenames } from '../src/adapt/diff.js'
import { readQQVersion, resolveVersion, VERSION_TABLE } from '../src/adapt/version.js'

const FIXTURE_A = path.join(import.meta.dirname, 'fixtures', 'core-a.cjs')
const FIXTURE_B = path.join(import.meta.dirname, 'fixtures', 'core-b.cjs')

test('captureSurface lists classes and their methods', () => {
  const surface = captureSurface(FIXTURE_A)
  assert.ok(surface.exports.includes('NodeIKernelMsgService'))
  const msg = surface.classes.NodeIKernelMsgService
  assert.ok(msg.proto.includes('sendMsg'))
  assert.ok(msg.proto.includes('addKernelMsgListener'))
  assert.ok(!msg.proto.includes('constructor'))
})

test('diff reports removed methods and suggests renames', () => {
  const before = captureSurface(FIXTURE_A)
  const after = captureSurface(FIXTURE_B)
  const report = diffSurfaces(before, after)

  assert.equal(report.ok, false)
  assert.ok(report.methods.removed.includes('NodeIKernelMsgService.getMsgs'))
  assert.ok(report.methods.removed.includes('NodeIKernelLoginService.getQRCodePicture'))
  assert.ok(report.methods.added.includes('NodeIKernelMsgService.sendMsgV2'))

  const rename = report.suggestions.find(
    (entry) => entry.class === 'NodeIKernelLoginService' && entry.from === 'getQRCodePicture',
  )
  assert.ok(rename, 'expected a rename suggestion for getQRCodePicture')
  assert.equal(rename.to, 'getQRCodePictureV2')
})

test('suggestRenames stays quiet when nothing is close', () => {
  assert.deepEqual(suggestRenames(['alpha'], ['completelyDifferent']), [])
})

test('version metadata is read from the client and resolved against the table', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbridge-ver-'))
  try {
    const appDir = path.join(root, 'versions', '9.9.99-12345', 'resources', 'app')
    fs.mkdirSync(appDir, { recursive: true })
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'qq-chat', version: '9.9.99-12345', buildVersion: '12345' }),
    )
    fs.writeFileSync(
      path.join(root, 'versions', 'config.json'),
      JSON.stringify({ curVersion: '9.9.99-12345', baseVersion: '9.9.90-10000' }),
    )

    const info = readQQVersion(appDir)
    assert.equal(info.fullVersion, '9.9.99-12345')
    assert.equal(info.curVersion, '9.9.99-12345')

    const resolved = resolveVersion(appDir)
    assert.equal(resolved.source, 'derived')
    assert.equal(resolved.appid, null)
    assert.match(resolved.qua, /^V1_WIN_NQ_9\.9\.99_12345_GW_B$/)

    assert.equal(VERSION_TABLE['9.9.36-53644'].appid, 537391628)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
