# OneBot 11 × QQ 内核覆盖盘点

> 依据：`baselines/napcat-shell-9.9.31.json`（89 个内核类、方法面快照）+
> `dsh-onebot11-backend/src/core/protocol.js`（OneBot 11 标准动作表）。
> 自动候选表在 `baselines/onebot-kernel-candidates.md`，本文是人工核对后的版本。

图例：✅ 内核有直接方法 · ⚠️ 需要消息元素或包解码 · ❓ 待确认/可能要走 OIDB

## 一、动作（actions）

### 元信息

| OneBot | 内核 | 状态 |
|---|---|---|
| `get_login_info` | 登录回调的 uin/uid（自身状态） | ✅ |
| `get_status` | 自身在线状态 | ✅ |
| `get_version_info` | 应用自报 | ✅ |
| `get_self_info` | `ProfileService.getCoreInfo` / `getUserDetailInfo(自己)` | ✅ |
| `can_send_image` | QQ 支持图片 | ✅ |
| `can_send_record` | QQ 支持语音（需 silk 编码链路） | ✅ |
| `get_cookies` | `TicketService`（未展开） | ❓ |
| `get_csrf_token` | `TicketService`（未展开） | ❓ |

### 消息

| OneBot | 内核 | 状态 |
|---|---|---|
| `send_private_msg` | `MsgService.sendMsg` | ✅ |
| `send_group_msg` | `MsgService.sendMsg` | ✅ |
| `send_msg` | `MsgService.sendMsg` | ✅ |
| `get_msg` | `getSingleMsg` / `getMsgsByMsgId` | ✅ |
| `delete_msg` | `recallMsg` | ✅ |
| `get_forward_msg` | `getMultiMsg` | ✅ |
| `send_like` | `ProfileLikeService.setBuddyProfileLike` | ✅ |
| `mark_msg_as_read` | `setMsgRead` | ✅ |
| `set_msg_emoji_like` | `setMsgEmojiLikes` | ✅ |

### 好友 / 陌生人

| OneBot | 内核 | 状态 |
|---|---|---|
| `get_friend_list` | `BuddyService.getBuddyList` | ✅ |
| `get_stranger_info` | `ProfileService.getUserDetailInfoByUin` | ✅ |
| `send_profile_like` | `ProfileLikeService.setBuddyProfileLike` | ✅ |
| `delete_friend` | `BuddyService.delBuddy` | ✅ |
| `send_friend_nudge` | 无直接方法；走消息元素（nudge） | ⚠️ |
| `get_unidirectional_friend_list` | 未找到直接方法 | ❓ |

### 群

| OneBot | 内核 | 状态 |
|---|---|---|
| `get_group_info` | `GroupService.getGroupDetailInfo` / `getGroupAllInfo` | ✅ |
| `get_group_list` | `getGroupList` | ✅ |
| `get_group_member_info` | `getMemberInfo` | ✅ |
| `get_group_member_list` | `getAllMemberList` | ✅ |
| `get_group_honor_info` | `getGroupHonorList` | ✅ |
| `get_group_system_msg` | `getSingleScreenNotifies` / `fetchGroupNotify` | ✅ |
| `get_essence_msg_list` | `fetchGroupEssenceList` / `getGroupLatestEssenceList` | ✅ |
| `send_group_notice` | `publishGroupBulletin` | ✅ |
| `get_group_notice` | `getGroupBulletinList` | ✅ |
| `delete_essence_msg` | `removeGroupEssence` | ✅ |
| `set_essence_msg` | `addGroupEssence` | ✅ |
| `get_group_at_all_remain` | `getGroupRemainAtTimes` | ✅ |
| `set_group_name` | `modifyGroupName` | ✅ |
| `set_group_card` | `modifyMemberCardName` | ✅ |
| `set_group_ban` | `setMemberShutUp` | ✅ |
| `set_group_whole_ban` | `setGroupShutUp` | ✅ |
| `set_group_admin` | `modifyMemberRole` | ✅ |
| `set_group_leave` | `quitGroup` | ✅ |
| `set_group_kick` | `kickMember` | ✅ |
| `get_group_shut_list` | `getGroupShutUpMemberList` | ✅ |
| `get_group_ignore_add_request` | `groupBlacklistGetAllApply` | ✅ |
| `get_group_info_ex` | `getGroupExt0xEF0Info` | ✅ |
| `get_group_detail_info` | `getGroupDetailInfo` | ✅ |
| `set_group_add_option` | `setRcvJoinVerifyMsg`（候选） | ⚠️ |
| `set_group_special_title` | 未找到直接方法（可能 OIDB 0x8FC） | ❓ |
| `set_group_portrait` | 只有 `getGroupPortrait`，设置未找到 | ❓ |
| `get_group_ignored_notifies` | 未找到直接方法 | ❓ |

### 群文件（整组都缺内核直连）

| OneBot | 现状 |
|---|---|
| `get_group_file_system_info` / `get_group_root_files` / `get_group_files_by_folder` / `get_group_file_url` / `upload_group_file` / `delete_group_file` / `create_group_file_folder` / `delete_group_file_folder` | `FileAssistantService` 是"文件助手"，不是群文件；NapCat 走 **OIDB 包**（`GroupFileService`） |

### 媒体

| OneBot | 内核 | 状态 |
|---|---|---|
| `get_image` / `get_record` / `get_file` | `MsgService.downloadRichMedia` / `getRichMediaElement` | ✅ |
| `upload_private_file` / `download_file` | 文件助手 + 发送元素（Highway） | ⚠️ |

### 请求 / 历史 / 其他

| OneBot | 内核 | 状态 |
|---|---|---|
| `set_friend_add_request` | `BuddyService.approvalFriendRequest` | ✅ |
| `set_group_add_request` | `GroupService.operateSysNotify` | ✅ |
| `get_group_msg_history` / `get_friend_msg_history` | `MsgService.getMsgs` / `getMsgsBySeqAndCount` | ✅ |
| `get_recent_contact` | `RecentContactService.getRecentContactList` | ✅ |
| `send_poke` / `friend_poke` / `group_poke` | 无直接方法；消息元素 | ⚠️ |
| `get_robot_uin_range` | `RobotService.getRobotUinRange` | ✅ |
| `set_online_status` | `MsgService.setStatus` | ✅ |
| `get_profile_like` | `ProfileLikeService.getBuddyProfileLike` | ✅ |
| `set_input_status` | `MsgService.sendShowInputStatusReq` | ✅ |
| `set_qq_profile` | `ProfileService.modifySelfProfile` / `setNickName` | ✅ |
| `set_qq_avatar` | `ProfileService.setHeader`（待确认） | ⚠️ |
| `get_online_clients` | `MsgService.getOnLineDev` | ✅ |

## 二、事件（events）

| OneBot 事件 | 内核回调 | 状态 |
|---|---|---|
| `message.private` / `message.group` | `onRecvMsg` | ✅ |
| `message_sent` | `onAddSendMsg` | ✅ |
| `notice.group_recall` / `friend_recall` | `onMsgRecall` | ✅ |
| `notice.group_increase` / `decrease` | `onMemberListChange` / `onMemberInfoChange` | ✅ |
| `notice.group_admin` | `onMemberInfoChange` | ✅ |
| `notice.group_ban` | `onShutUpMemberListChanged` / `onMemberInfoChange` | ✅ |
| `notice.group_card` | `onMemberInfoChange` | ✅ |
| `notice.group_upload` | `onGroupFileInfoAdd` | ✅ |
| `notice.group_notice` | `onGroupBulletinChange` / `onGroupNotifiesUpdated` | ✅ |
| `notice.friend_add` | `onBuddyReqChange` | ✅ |
| `request.friend` | `onBuddyReqChange` | ✅ |
| `request.group` | `onGroupNotifiesUpdated` / `onJoinGroupNotify` | ✅ |
| `notice.essence` | `onGroupBulletinChange`（候选） | ⚠️ |
| `notice.poke` | `onRecvSysMsg` 解码 | ⚠️ |
| `notice.lucky_king` / `notice.honor` | `onRecvSysMsg` 解码 / OIDB | ⚠️ |
| `notice.group_msg_emoji_like` | `onRecvSysMsg` 解码（`trpc.msg.olpush.MsgPush`） | ⚠️ |
| `notice.offline_file` | `onRecvOnlineFileMsg` / `onNewOfflineFileList` | ✅ |
| `meta_event.heartbeat` | 自建定时器 | ✅ |

## 三、统计

| 分类 | 数量 |
|---|---|
| ✅ 内核直接可用 | 约 45 |
| ⚠️ 元素/包解码 | 约 12 |
| ❓ 待确认（可能 OIDB） | 约 9 |
| 群文件整组（OIDB） | 8 |

## 四、实现顺序建议

1. ✅ 组：消息收发、群资料/成员、禁言/踢人/名片/公告、精华、好友列表、历史、已读、点赞、表情回应；
2. ⚠️ 组：poke（元素）、头像/二维码类；
3. ❓/OIDB 组：群文件、特殊头衔、单向好友——这些要么补 OIDB 编解码，要么暂不支持并明确报错。
