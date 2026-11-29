/**
 * Shared action dispatch and QQ→OneBot event conversion.
 *
 * The HTTP endpoint and both WS transports must behave identically, so the
 * decision of "who answers this action" lives here and nowhere else.
 */

import { BridgeError, ErrorCode } from '../bridge/protocol.js'

/**
 * @param {{driver: any, appVersion?: string, logger?: any}} options
 */
export function createDispatcher({ driver, appVersion = '0.0.0', logger = null } = {}) {
  return {
    async dispatch(action, params = {}) {
      if (action === 'get_version_info') {
        return { app_name: 'qqbridge', app_version: appVersion, protocol_version: 'v11', version: 'v11' }
      }
      if (action === 'get_status') {
        const base = { online: Boolean(driver.connected), good: Boolean(driver.connected) }
        if (!driver.connected) return base
        try {
          const status = await driver.call('get_status', params)
          return { ...base, ...(status ?? {}) }
        } catch {
          return base
        }
      }
      return driver.call(action, params)
    },

    /** OneBot 11 envelope: always 200-shaped, failure carried by retcode. */
    async call(action, params) {
      try {
        const data = await this.dispatch(action, params)
        return { status: 'ok', retcode: 0, data: data ?? null }
      } catch (error) {
        const retcode = error instanceof BridgeError ? error.retcode : ErrorCode.internal
        if (!(error instanceof BridgeError)) logger?.warn?.(`action ${action} failed: ${error.message}`)
        return { status: 'failed', retcode, data: null, message: error.message }
      }
    },
  }
}

/** Pull plain text out of a OneBot message array (or a raw string). */
export function messageToText(message) {
  if (typeof message === 'string') return message
  if (!Array.isArray(message)) return ''
  const out = []
  for (const segment of message) {
    if (!segment || typeof segment !== 'object') continue
    if (segment.type === 'text') out.push(String(segment.data?.text ?? ''))
    else if (segment.type === 'at') out.push(`@${segment.data?.qq ?? ''}`)
  }
  return out.join('')
}

/**
 * Internal QQ event (driver.emit) → OneBot 11 event.
 * Returns null for anything we do not model yet, so callers can just skip it.
 */
export function toOneBotEvent(event, { selfId = 0 } = {}) {
  if (!event || typeof event !== 'object') return null
  if (event.type !== 'qq.message') return null

  const time = Number(event.time) || Math.floor(Date.now() / 1000)
  const message = Array.isArray(event.message) ? event.message : [{ type: 'text', data: { text: String(event.text ?? '') } }]
  const raw = messageToText(message)
  const base = {
    time,
    self_id: Number(event.selfId ?? selfId) || 0,
    post_type: 'message',
    message_id: Number(event.messageId) || 0,
    user_id: Number(event.userId) || 0,
    message,
    raw_message: raw,
    font: 0,
    sender: { user_id: Number(event.userId) || 0, nickname: String(event.nickname ?? event.userId ?? '') },
  }

  if (event.scene === 'group') {
    return {
      ...base,
      message_type: 'group',
      sub_type: 'normal',
      group_id: Number(event.groupId) || 0,
      anonymous: null,
    }
  }
  return { ...base, message_type: 'private', sub_type: 'friend' }
}
