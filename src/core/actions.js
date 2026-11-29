/**
 * OneBot 11 action table for the headless QQ core.
 *
 * Each entry lists one or more kernel call shapes. The kernel is not documented,
 * so `callFirst` tries the candidates in order and returns the first one that
 * does not throw. `verified: false` marks a shape that has not been confirmed on
 * a live session yet; the runtime logs those calls so the flag can be flipped.
 */

import { invoke, pickList } from './kernel.js'

const CHAT_PRIVATE = 1
const CHAT_GROUP = 2

function ok(data) {
  return { ok: true, data }
}

function fail(code, message) {
  return { ok: false, code, message }
}

/** Try several (service, method, args) shapes; return the first success. */
async function callFirst(ctx, candidates, { timeoutMs = 10_000 } = {}) {
  const errors = []
  for (const candidate of candidates) {
    const [service, method, args = []] = candidate
    const target = ctx.service(service)
    if (!target || typeof target[method] !== 'function') {
      errors.push(`${service}.${method}: missing`)
      continue
    }
    try {
      return await invoke(target, method, args, { timeoutMs })
    } catch (error) {
      errors.push(`${service}.${method}: ${error?.message ?? error}`)
    }
  }
  throw new Error(`all kernel shapes failed: ${errors.join(' | ')}`)
}

/** OneBot message segments -> kernel elements. Text only for now. */
export function segmentsToElements(message) {
  const segments = Array.isArray(message) ? message : [{ type: 'text', data: { text: String(message ?? '') } }]
  const elements = []
  for (const segment of segments) {
    if (segment?.type === 'text') {
      const text = String(segment.data?.text ?? '')
      if (text) {
        // The kernel's send path wants a typed element, not `{text:{str}}`:
        // `elementType: 1` is TEXT, `atType: 0` is ATTYPEUNKNOWN.
        elements.push({
          elementType: 1,
          elementId: '',
          textElement: { content: text, atType: 0, atUid: '', atTinyId: '', atNtUid: '' },
        })
      }
      continue
    }
    const error = new Error(`message segment not implemented yet: ${segment?.type}`)
    error.code = 1404
    throw error
  }
  if (!elements.length) {
    const error = new Error('empty message')
    error.code = 1400
    throw error
  }
  return elements
}

async function peerFor(ctx, params) {
  if (params.group_id !== undefined) {
    return { chatType: CHAT_GROUP, peerUid: String(params.group_id), guildId: '' }
  }
  if (params.user_id !== undefined) {
    const uid = await ctx.toUid(params.user_id)
    return { chatType: CHAT_PRIVATE, peerUid: uid, guildId: '' }
  }
  throw Object.assign(new Error('group_id or user_id required'), { code: 1400 })
}

async function sendMessage(ctx, params) {
  const peer = await peerFor(ctx, params)
  const elements = segmentsToElements(params.message)
  const messageId = await ctx.send(peer, elements)
  if (!messageId) throw new Error('send accepted but no message id came back')
  return ok({ message_id: Number(messageId) })
}

export const ACTIONS = {
  get_login_info: {
    verified: true,
    run: (ctx) => ok({ user_id: Number(ctx.self.uin), nickname: String(ctx.self.nickname ?? '') }),
  },
  get_status: {
    verified: true,
    run: (ctx) => ok({ online: true, good: true }),
  },
  get_version_info: {
    verified: true,
    run: (ctx) => ok({ app_name: 'qqbridge', app_version: ctx.version, protocol_version: 'v11', version: 'v11' }),
  },
  send_private_msg: { verified: true, run: sendMessage },
  send_group_msg: { verified: true, run: sendMessage },
  send_msg: { verified: true, run: sendMessage },

  get_msg: {
    verified: false,
    run: async (ctx, params) => {
      const peer = await peerFor(ctx, params)
      const result = await callFirst(ctx, [
        ['msg', 'getSingleMsg', [peer, [String(params.message_id)]]],
        ['msg', 'getMsgsByMsgId', [peer, [String(params.message_id)]]],
      ])
      const msg = Array.isArray(result?.msgList) ? result.msgList[0] : result
      return ok({ message_id: Number(msg?.msgId ?? params.message_id), message: [] })
    },
  },
  delete_msg: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [
        ['msg', 'recallMsg', [[String(params.message_id)]]],
        ['msg', 'recallMsg', [String(params.message_id)]],
        ['msg', 'deleteMsg', [String(params.message_id)]],
      ])
      return ok(null)
    },
  },
  mark_msg_as_read: {
    verified: false,
    run: async (ctx, params) => {
      const peer = await peerFor(ctx, params)
      await callFirst(ctx, [
        ['msg', 'setMsgRead', [peer]],
        ['msg', 'setMsgRead', [peer, [String(params.message_id ?? '')]]],
      ])
      return ok(null)
    },
  },
  set_msg_emoji_like: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [
        ['msg', 'setMsgEmojiLikes', [String(params.message_id), String(params.emoji_id ?? '128077'), 1]],
        ['msg', 'setMsgEmojiLikes', [[String(params.message_id)], String(params.emoji_id ?? '128077'), true]],
      ])
      return ok(null)
    },
  },

  get_friend_list: {
    verified: false,
    run: async (ctx) => {
      const result = await callFirst(ctx, [['buddy', 'getBuddyList', []]])
      const list = pickList(result, ['buddyList', 'list', 'data'])
      return ok(list.map((friend) => ({
        user_id: Number(friend.uin ?? friend.userUin ?? 0),
        nickname: String(friend.nick ?? friend.remark ?? ''),
        remark: String(friend.remark ?? ''),
      })))
    },
  },
  get_stranger_info: {
    verified: false,
    run: async (ctx, params) => {
      const result = await callFirst(ctx, [
        ['profile', 'getUserDetailInfoByUin', [String(params.user_id)]],
        ['profile', 'fetchUserDetailInfo', [String(params.user_id)]],
      ])
      return ok({
        user_id: Number(params.user_id),
        nickname: String(result?.nick ?? result?.nickName ?? ''),
        sex: String(result?.gender ?? result?.sex ?? 'unknown'),
        age: Number(result?.age ?? 0),
      })
    },
  },
  set_friend_add_request: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [
        ['buddy', 'approvalFriendRequest', [{
          reqId: String(params.flag),
          accept: Boolean(params.approve),
          remark: String(params.remark ?? ''),
        }]],
      ])
      return ok(null)
    },
  },

  get_group_list: {
    verified: false,
    run: async (ctx) => {
      const result = await callFirst(ctx, [['group', 'getGroupList', []]])
      const list = pickList(result, ['groupList', 'list', 'data'])
      return ok(list.map((group) => ({
        group_id: Number(group.groupCode ?? group.groupUin ?? group.groupId ?? 0),
        group_name: String(group.groupName ?? ''),
        member_count: Number(group.memberCount ?? 0),
        max_member_count: Number(group.maxMemberCount ?? 0),
      })))
    },
  },
  get_group_info: {
    verified: false,
    run: async (ctx, params) => {
      const result = await callFirst(ctx, [
        ['group', 'getGroupDetailInfo', [String(params.group_id)]],
        ['group', 'getGroupAllInfo', [String(params.group_id)]],
      ])
      return ok({
        group_id: Number(params.group_id),
        group_name: String(result?.groupName ?? result?.groupDetailInfo?.groupName ?? ''),
        member_count: Number(result?.memberCount ?? result?.groupDetailInfo?.memberCount ?? 0),
      })
    },
  },
  get_group_member_info: {
    verified: false,
    run: async (ctx, params) => {
      const uid = await ctx.toUid(params.user_id)
      const result = await callFirst(ctx, [
        ['group', 'getMemberInfo', [String(params.group_id), uid]],
        ['group', 'getMemberCommonInfo', [String(params.group_id), uid]],
      ])
      return ok({
        group_id: Number(params.group_id),
        user_id: Number(params.user_id),
        nickname: String(result?.nick ?? result?.nickName ?? ''),
        card: String(result?.cardName ?? result?.card ?? ''),
      })
    },
  },
  get_group_member_list: {
    verified: false,
    run: async (ctx, params) => {
      const result = await callFirst(ctx, [
        ['group', 'getAllMemberList', [String(params.group_id)]],
      ])
      const list = pickList(result, ['memberList', 'list', 'data'])
      return ok(list.map((member) => ({
        group_id: Number(params.group_id),
        user_id: Number(member.uin ?? 0),
        nickname: String(member.nick ?? ''),
        card: String(member.cardName ?? ''),
      })))
    },
  },
  get_group_honor_info: {
    verified: false,
    run: async (ctx, params) => {
      const result = await callFirst(ctx, [['group', 'getGroupHonorList', [String(params.group_id), String(params.type ?? 'all')]]])
      return ok(result ?? {})
    },
  },
  get_group_notice: {
    verified: false,
    run: async (ctx, params) => {
      const result = await callFirst(ctx, [
        ['group', 'getGroupBulletinList', [String(params.group_id)]],
        ['group', 'fetchGroupBulletin', [String(params.group_id)]],
      ])
      return ok(pickList(result, ['notices', 'list', 'data']))
    },
  },
  get_essence_msg_list: {
    verified: false,
    run: async (ctx, params) => {
      const result = await callFirst(ctx, [
        ['group', 'fetchGroupEssenceList', [String(params.group_id)]],
        ['group', 'getGroupLatestEssenceList', [String(params.group_id)]],
      ])
      return ok(pickList(result, ['msgList', 'list', 'data']))
    },
  },
  send_group_notice: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [
        ['group', 'publishGroupBulletin', [String(params.group_id), { content: String(params.content ?? '') }]],
        ['group', 'publishGroupBulletin', [String(params.group_id), String(params.content ?? '')]],
      ])
      return ok(null)
    },
  },
  set_group_admin: {
    verified: false,
    run: async (ctx, params) => {
      const uid = await ctx.toUid(params.user_id)
      await callFirst(ctx, [['group', 'modifyMemberRole', [String(params.group_id), uid, Boolean(params.enable)]]])
      return ok(null)
    },
  },
  set_group_ban: {
    verified: false,
    run: async (ctx, params) => {
      const uid = await ctx.toUid(params.user_id)
      const duration = Number(params.duration ?? 0)
      await callFirst(ctx, [['group', 'setMemberShutUp', [String(params.group_id), [{ memberUid: uid, memberUin: String(params.user_id), timeStamp: duration }]]]])
      return ok(null)
    },
  },
  set_group_card: {
    verified: false,
    run: async (ctx, params) => {
      const uid = await ctx.toUid(params.user_id)
      await callFirst(ctx, [['group', 'modifyMemberCardName', [String(params.group_id), uid, String(params.card ?? '')]]])
      return ok(null)
    },
  },
  set_group_kick: {
    verified: false,
    run: async (ctx, params) => {
      const uid = await ctx.toUid(params.user_id)
      await callFirst(ctx, [['group', 'kickMember', [String(params.group_id), [uid], Boolean(params.reject_add_request)]]])
      return ok(null)
    },
  },
  set_group_name: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [['group', 'modifyGroupName', [String(params.group_id), String(params.group_name ?? '')]]])
      return ok(null)
    },
  },
  set_group_whole_ban: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [['group', 'setGroupShutUp', [String(params.group_id), Boolean(params.enable)]]])
      return ok(null)
    },
  },
  set_group_add_request: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [
        ['group', 'operateSysNotify', [{
          operateType: params.approve ? 1 : 2,
          flag: String(params.flag),
          groupCode: String(params.group_id ?? ''),
          message: String(params.reason ?? ''),
        }]],
      ])
      return ok(null)
    },
  },
  get_recent_contact: {
    verified: false,
    run: async (ctx) => {
      const result = await callFirst(ctx, [['recent', 'getRecentContactList', []]])
      return ok(pickList(result, ['contacts', 'list', 'data']))
    },
  },
  get_online_clients: {
    verified: false,
    run: async (ctx) => {
      const result = await callFirst(ctx, [['msg', 'getOnLineDev', []]])
      return ok(pickList(result, ['devList', 'list', 'data']))
    },
  },
  set_online_status: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [['msg', 'setStatus', [Number(params.status ?? 10)]]])
      return ok(null)
    },
  },
  set_input_status: {
    verified: false,
    run: async (ctx, params) => {
      await callFirst(ctx, [['msg', 'sendShowInputStatusReq', [Number(params.status ?? 1)]]])
      return ok(null)
    },
  },
  get_robot_uin_range: {
    verified: false,
    run: async (ctx) => {
      const result = await callFirst(ctx, [['robot', 'getRobotUinRange', []]])
      return ok(result ?? {})
    },
  },
}

export async function runAction(ctx, action, params = {}) {
  const entry = ACTIONS[action]
  if (!entry) {
    throw Object.assign(new Error(`unsupported action: ${action}`), { code: 1404 })
  }
  if (!entry.verified) ctx.logger?.warn?.(`action ${action} uses an unverified kernel shape`)
  const result = await entry.run(ctx, params)
  if (!result.ok) throw Object.assign(new Error(result.message), { code: result.code })
  return result.data
}

export { fail }
