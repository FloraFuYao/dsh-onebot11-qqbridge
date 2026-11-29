/**
 * In-process fake driver: the whole pipeline (actions, events, OneBot HTTP) can
 * be exercised without QQ. Also used by the test suite.
 */

import { BridgeError, ErrorCode } from '../bridge/protocol.js'

export function createFakeDriver({ selfId = 10001, nickname = 'qqbridge-fake' } = {}) {
  let nextMessageId = 10_000
  const listeners = new Set()
  const calls = []

  const driver = {
    kind: 'fake',
    connected: true,
    selfId,
    calls,

    async call(action, params = {}) {
      calls.push({ action, params })
      switch (action) {
        case 'get_login_info':
          return { user_id: selfId, nickname }
        case 'get_status':
          return { online: true, good: true }
        case 'send_private_msg':
        case 'send_group_msg':
          return { message_id: ++nextMessageId }
        case 'get_group_list':
          return [{ group_id: 100200, group_name: '测试群', member_count: 3 }]
        case 'get_friend_list':
          return [{ user_id: 100002, nickname: '测试好友' }]
        case 'can_send_image':
          return { yes: true }
        case 'can_send_record':
          return { yes: false }
        default:
          throw new BridgeError(ErrorCode.unsupported, `unsupported action: ${action}`)
      }
    },

    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    /** Emit an internal QQ event (before OneBot conversion). */
    emit(event) {
      for (const listener of listeners) {
        try {
          listener(event)
        } catch {
          /* a broken listener must not break the driver */
        }
      }
    },

    emitMessage({ scene = 'private', userId = 100002, groupId = null, message = [{ type: 'text', data: { text: 'hello' } }] } = {}) {
      const event = {
        type: 'qq.message',
        scene,
        selfId,
        userId,
        groupId,
        messageId: ++nextMessageId,
        time: Math.floor(Date.now() / 1000),
        message,
      }
      driver.emit(event)
      return event
    },

    close() {
      listeners.clear()
    },
  }

  return driver
}
