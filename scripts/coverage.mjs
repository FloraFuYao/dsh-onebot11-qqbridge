/**
 * OneBot 11 action -> QQ kernel API coverage inventory.
 *
 * Reads the OneBot vocabulary from the sibling backend package and the kernel
 * surface baseline, then scores candidate kernel methods by shared name tokens.
 * The result is a review table, not a runtime mapping: every row still needs a
 * human (or a real call) to confirm semantics.
 */

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const ROOT = path.resolve(HERE, '..')
const surfacePath = path.join(ROOT, 'baselines', 'napcat-shell-9.9.31.json')
const protocolPath =
  process.env.ONEBOT11_PROTOCOL_PATH ??
  new URL('../../dsh-OneBot11-backend/src/core/protocol.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

const surface = JSON.parse(fs.readFileSync(surfacePath, 'utf8'))
const protocol = await import(pathToFileURL(protocolPath).href)
const actions = [...protocol.STANDARD_ACTIONS]

const methodIndex = []
for (const [className, entry] of Object.entries(surface.classes)) {
  for (const method of entry.proto ?? []) {
    methodIndex.push({ className, method })
  }
  for (const method of entry.static ?? []) {
    methodIndex.push({ className, method })
  }
}

function tokens(name) {
  return name
    .replace(/^(get|set|send|add|del|delete|remove|create|query|fetch|update|recall|kick|ban|upload|download|mark|move|rename|invite|join|leave|handle|check)/, (m) => `${m} `)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-\s]+/g, ' ')
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
}

const ACTION_HINTS = {
  get_login_info: [/self/i, /login/i, /profile/i],
  get_status: [/status/i, /online/i],
  get_version_info: [/version/i],
  can_send_image: [/image/i],
  can_send_record: [/record|ptt|voice/i],
  get_cookies: [/cookie/i],
  get_csrf_token: [/csrf/i, /token/i],
  send_private_msg: [/sendmsg/i, /send.*msg/i],
  send_group_msg: [/sendmsg/i],
  send_msg: [/sendmsg/i],
  get_msg: [/get.*msg/i, /singlemsg/i],
  delete_msg: [/recall/i, /delete.*msg/i],
  get_forward_msg: [/forward/i, /multi.*msg/i],
  send_like: [/like/i],
  mark_msg_as_read: [/read/i],
  set_msg_emoji_like: [/emoji.*like/i, /reaction/i],
  get_friend_list: [/buddy/i, /friend/i],
  get_stranger_info: [/stranger/i, /profile|detail/i],
  send_friend_nudge: [/nudge|poke/i],
  send_profile_like: [/profile.*like|like.*profile/i],
  get_group_info: [/groupinfo/i, /group.*info/i],
  get_group_list: [/grouplist/i, /group.*list/i],
  get_group_member_info: [/groupmember/i, /member.*info/i],
  get_group_member_list: [/groupmember/i, /member.*list/i],
  get_group_honor_info: [/honor/i],
  get_group_system_msg: [/notify|system/i, /group.*notif/i],
  get_essence_msg_list: [/essence/i],
  send_group_notice: [/notice/i],
  get_group_notice: [/notice/i],
  delete_essence_msg: [/essence/i],
  set_essence_msg: [/essence/i],
  get_group_at_all_remain: [/atall|at_all/i, /remain/i],
  set_group_name: [/groupname/i, /group.*name/i],
  set_group_card: [/card/i, /member.*name/i],
  set_group_special_title: [/title/i],
  set_group_ban: [/ban|mute/i],
  set_group_whole_ban: [/whole.*ban|all.*mute/i],
  set_group_admin: [/admin/i],
  set_group_leave: [/leave|quit/i, /group/i],
  set_group_kick: [/kick/i],
  set_group_portrait: [/portrait|avatar/i],
  get_image: [/image|pic/i, /file/i],
  get_record: [/record|ptt|voice/i, /file/i],
  get_file: [/file/i],
  get_group_file_system_info: [/group.*file|file.*system/i],
  get_group_root_files: [/group.*file|file.*list/i],
  get_group_files_by_folder: [/group.*file|folder/i],
  get_group_file_url: [/group.*file|file.*url/i],
  upload_group_file: [/upload/i, /group.*file/i],
  delete_group_file: [/delete.*file|file.*delete/i],
  create_group_file_folder: [/folder|create/i, /file/i],
  delete_group_file_folder: [/folder|delete/i],
  upload_private_file: [/upload/i, /private.*file/i],
  download_file: [/download/i],
  set_friend_add_request: [/friend.*request|add.*buddy|buddy.*add/i],
  set_group_add_request: [/group.*request|join.*group|group.*add/i],
  get_group_msg_history: [/msg.*history|history.*msg/i, /getmsgs/i],
  get_friend_msg_history: [/msg.*history|history.*msg/i, /getmsgs/i],
  get_recent_contact: [/recent/i, /contact/i],
  send_poke: [/nudge|poke/i],
  friend_poke: [/nudge|poke/i],
  group_poke: [/nudge|poke/i],
  get_robot_uin_range: [/robot/i],
  set_online_status: [/status/i],
  get_profile_like: [/profile.*like|like.*profile/i],
  set_input_status: [/input.*status|typing/i],
  get_group_info_ex: [/groupinfo|group.*info/i],
  delete_friend: [/delete.*buddy|buddy.*delete|del.*friend/i],
  get_unidirectional_friend_list: [/unidirectional|oneway/i],
  get_group_shut_list: [/shut|ban|mute/i],
  get_group_ignore_add_request: [/ignore|request/i],
  get_group_ignored_notifies: [/ignore|notify/i],
  set_group_add_option: [/option/i],
  get_group_detail_info: [/groupdetail|group.*detail/i],
  set_qq_profile: [/profile/i],
  set_qq_avatar: [/avatar/i],
  get_online_clients: [/onlinedev|online.*device|online.*client/i],
}

function score(action, item) {
  const hints = ACTION_HINTS[action]
  let scoreValue = 0
  const methodLower = item.method.toLowerCase()
  if (hints) {
    for (const hint of hints) if (hint.test(methodLower)) scoreValue += 3
  }
  const a = new Set(tokens(action))
  const b = new Set(tokens(item.method))
  for (const token of a) if (b.has(token)) scoreValue += 1
  return scoreValue
}

const rows = []
for (const action of actions) {
  const ranked = methodIndex
    .map((item) => ({ ...item, score: score(action, item) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
  rows.push({ action, candidates: ranked })
}

const lines = ['| OneBot action | kernel candidates |', '|---|---|']
for (const row of rows) {
  const cells = row.candidates.length
    ? row.candidates.map((c) => `${c.className.replace(/^NodeI/, '').replace(/Service$/, '')}.${c.method} (${c.score})`).join('<br>')
    : '—'
  lines.push(`| \`${row.action}\` | ${cells} |`)
}

const outDir = path.join(ROOT, 'docs')
fs.mkdirSync(outDir, { recursive: true })
const reportPath = path.join(ROOT, 'baselines', 'onebot-kernel-candidates.md')
fs.mkdirSync(path.dirname(reportPath), { recursive: true })
fs.writeFileSync(reportPath, lines.join('\n') + '\n', 'utf8')
fs.writeFileSync(path.join(ROOT, 'baselines', 'onebot-kernel-candidates.json'), JSON.stringify(rows, null, 2), 'utf8')

console.log(`actions=${actions.length} with-candidates=${rows.filter((r) => r.candidates.length).length}`)
console.log(`written: ${reportPath}`)
for (const row of rows.slice(0, 10)) {
  console.log(row.action, '->', row.candidates[0] ? `${row.candidates[0].className}.${row.candidates[0].method}` : '—')
}
