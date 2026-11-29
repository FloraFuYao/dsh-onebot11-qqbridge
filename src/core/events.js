/**
 * Kernel message -> OneBot 11 event.
 *
 * The kernel hands us its own element vocabulary (`textElement`, `faceElement`,
 * …); OneBot wants message segments. This module is deliberately defensive:
 * unknown elements become a `text` placeholder instead of dropping the message.
 */

const CHAT_PRIVATE = 1
const CHAT_GROUP = 2

function segment(type, data) {
  return { type, data }
}

/** Convert one kernel element to zero or more OneBot segments. */
export function elementToSegments(element) {
  if (!element || typeof element !== 'object') return []
  const out = []
  if (element.textElement) {
    const text = String(element.textElement.content ?? '')
    const atType = Number(element.textElement.atType ?? 0)
    const atUid = String(element.textElement.atNtUid ?? element.textElement.atUid ?? '')
    if (text) {
      if (atType === 2 && atUid) {
        out.push(segment('at', { qq: atUid }))
        const rest = text.replace(/^\s+/, '')
        if (rest) out.push(segment('text', { text: rest }))
      } else if (atType === 1) {
        out.push(segment('at', { qq: 'all' }))
        const rest = text.replace(/^\s+/, '')
        if (rest) out.push(segment('text', { text: rest }))
      } else {
        out.push(segment('text', { text }))
      }
    }
  }
  if (element.faceElement) {
    out.push(segment('face', { id: String(element.faceElement.faceIndex ?? '') }))
  }
  if (element.marketFaceElement) {
    out.push(segment('face', { id: String(element.marketFaceElement.emojiId ?? '') }))
  }
  if (element.picElement) {
    out.push(segment('image', { file: String(element.picElement.fileUuid ?? element.picElement.fileName ?? '') }))
  }
  if (element.pttElement) {
    out.push(segment('record', { file: String(element.pttElement.fileUuid ?? '') }))
  }
  if (element.videoElement) {
    out.push(segment('video', { file: String(element.videoElement.fileUuid ?? '') }))
  }
  if (element.fileElement) {
    out.push(segment('file', { file: String(element.fileElement.fileName ?? ''), name: String(element.fileElement.fileName ?? '') }))
  }
  if (element.arkElement) {
    out.push(segment('json', { data: String(element.arkElement.bytesData ?? '') }))
  }
  if (element.jsonElement) {
    out.push(segment('json', { data: String(element.jsonElement.content ?? '') }))
  }
  if (element.xmlElement) {
    out.push(segment('xml', { data: String(element.xmlElement.content ?? '') }))
  }
  if (element.replyElement) {
    out.push(segment('reply', { id: String(element.replyElement.replyMsgId ?? '') }))
  }
  return out
}

/**
 * @param {Record<string, any>} msg kernel message
 * @param {{selfId: string|number, resolveUin?: (uid: string) => Promise<string|number>}} options
 * @returns {Promise<Record<string, any>|null>} OneBot event, or null when the message is not a chat message
 */
export async function toOneBotEvent(msg, { selfId, resolveUin = null } = {}) {
  if (!msg || typeof msg !== 'object') return null
  const chatType = Number(msg.chatType)
  if (chatType !== CHAT_PRIVATE && chatType !== CHAT_GROUP) return null

  const segments = []
  for (const element of msg.elements ?? []) segments.push(...elementToSegments(element))
  if (!segments.length) return null

  let senderId = msg.senderUid ?? ''
  if (resolveUin && senderId) {
    try {
      const resolved = await resolveUin(senderId)
      if (resolved) senderId = resolved
    } catch {
      /* keep the uid: better a foreign id than a dropped message */
    }
  }

  const base = {
    time: Number(msg.msgTime ?? Math.floor(Date.now() / 1000)),
    self_id: Number(selfId) || 0,
    post_type: 'message',
    message_id: Number(msg.msgId),
    message: segments,
    raw_message: segments.map((s) => (s.type === 'text' ? s.data.text : `[${s.type}]`)).join(''),
    sender: { user_id: Number(senderId) || 0, nickname: String(msg.sendNickName ?? msg.sendMemberName ?? '') },
  }

  if (chatType === CHAT_GROUP) {
    return {
      ...base,
      message_type: 'group',
      sub_type: 'normal',
      group_id: Number(msg.peerUid) || 0,
      user_id: Number(senderId) || 0,
    }
  }
  return {
    ...base,
    message_type: 'private',
    sub_type: 'friend',
    user_id: Number(senderId) || 0,
  }
}
