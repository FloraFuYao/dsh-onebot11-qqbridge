import assert from 'node:assert/strict'
import test from 'node:test'
import { elementToSegments, toOneBotEvent } from '../src/core/events.js'

test('text, at and face elements become OneBot segments', () => {
  const segments = elementToSegments({
    textElement: { content: '你好', atType: 0, atNtUid: '' },
  })
  assert.deepEqual(segments, [{ type: 'text', data: { text: '你好' } }])

  const at = elementToSegments({ textElement: { content: ' 在吗', atType: 2, atNtUid: 'u_abc' } })
  assert.deepEqual(at[0], { type: 'at', data: { qq: 'u_abc' } })
  assert.deepEqual(at[1], { type: 'text', data: { text: '在吗' } })

  assert.deepEqual(elementToSegments({ faceElement: { faceIndex: 178 } }), [{ type: 'face', data: { id: '178' } }])
})

test('a group message becomes a OneBot group event with resolved sender', async () => {
  const message = {
    msgId: '7713469096128816564',
    chatType: 2,
    msgTime: '1795244963',
    peerUid: '90001',
    senderUid: 'u_8qGtel5jCtETV5voZc5AZQ',
    elements: [{ textElement: { content: 'hello', atType: 0, atNtUid: '' } }],
  }
  const event = await toOneBotEvent(message, {
    selfId: '10001',
    resolveUin: async () => '10002',
  })
  assert.equal(event.post_type, 'message')
  assert.equal(event.message_type, 'group')
  assert.equal(event.group_id, 90001)
  assert.equal(event.user_id, 10002)
  assert.equal(event.message_id, 7713469096128816564)
  assert.equal(event.raw_message, 'hello')
  assert.equal(event.self_id, 10001)
})

test('a private message keeps its direction and falls back to the uid', async () => {
  const message = {
    msgId: '123',
    chatType: 1,
    msgTime: '1795244963',
    peerUid: 'u_friend',
    senderUid: 'u_friend',
    elements: [{ textElement: { content: 'hi', atType: 0, atNtUid: '' } }],
  }
  const event = await toOneBotEvent(message, { selfId: '1', resolveUin: async () => '' })
  assert.equal(event.message_type, 'private')
  assert.equal(event.user_id, 0, 'a non-numeric uid cannot be a OneBot user_id')
})

test('unknown chat types are ignored instead of emitting half events', async () => {
  assert.equal(await toOneBotEvent({ chatType: 99, elements: [] }, { selfId: '1' }), null)
  assert.equal(await toOneBotEvent(null, { selfId: '1' }), null)
})
