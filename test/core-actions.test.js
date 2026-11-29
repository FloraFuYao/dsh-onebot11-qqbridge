import assert from 'node:assert/strict'
import test from 'node:test'
import { runAction, segmentsToElements } from '../src/core/actions.js'

function fakeCtx(overrides = {}) {
  const sent = []
  return {
    self: { uin: '10001', uid: 'u_self', nickname: 'tester' },
    version: '0.0.1',
    logger: { warn() {} },
    sent,
    service: () => null,
    toUid: async (uin) => `u_${uin}`,
    send: async (peer, elements) => {
      sent.push({ peer, elements })
      return '999'
    },
    ...overrides,
  }
}

test('text segments become a kernel text element', () => {
  const expected = [{ elementType: 1, elementId: '', textElement: { content: 'hi', atType: 0, atUid: '', atTinyId: '', atNtUid: '' } }]
  assert.deepEqual(segmentsToElements([{ type: 'text', data: { text: 'hi' } }]), expected)
  assert.deepEqual(segmentsToElements('hi'), expected)
})

test('unsupported segments fail with 1404 instead of silently dropping content', () => {
  assert.throws(
    () => segmentsToElements([{ type: 'image', data: { file: 'x' } }]),
    (error) => error.code === 1404,
  )
})

test('send_group_msg sends to the group peer and returns the message id', async () => {
  const ctx = fakeCtx()
  const data = await runAction(ctx, 'send_group_msg', { group_id: '90001', message: 'hi' })
  assert.equal(data.message_id, 999)
  assert.equal(ctx.sent.length, 1)
  assert.equal(ctx.sent[0].peer.chatType, 2)
  assert.equal(ctx.sent[0].peer.peerUid, '90001')
})

test('send_private_msg resolves the uin to a uid first', async () => {
  const ctx = fakeCtx()
  await runAction(ctx, 'send_private_msg', { user_id: '100001', message: 'hi' })
  assert.equal(ctx.sent[0].peer.chatType, 1)
  assert.equal(ctx.sent[0].peer.peerUid, 'u_100001')
})

test('get_login_info and get_status answer locally', async () => {
  const ctx = fakeCtx()
  assert.deepEqual(await runAction(ctx, 'get_login_info'), { user_id: 10001, nickname: 'tester' })
  assert.deepEqual(await runAction(ctx, 'get_status'), { online: true, good: true })
})

test('unknown actions throw 1404', async () => {
  await assert.rejects(() => runAction(fakeCtx(), 'nope'), (error) => error.code === 1404)
})
