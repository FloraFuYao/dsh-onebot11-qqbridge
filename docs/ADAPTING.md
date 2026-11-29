# 适配新版 QQ · 维护手册

> 目标：QQ 每次更新后，用一份可重复的检查清单定位"哪里坏了"，而不是靠感觉重启试错。
> 本文只写流程和工具；NapCat / SnowCat 的源码不在本仓库里分发（许可证限制，见文末）。

## 0. 先分清三层

| 层 | 归属 | 会随 QQ 版本变的东西 |
|---|---|---|
| QQ 内核 | 腾讯（`wrapper.node` / `QQNT.dll`） | 导出方法、监听器回调名、协议包偏移、版本元数据 |
| 协议端胶水 | 我们的源码（NapCat 系 fork 或自写） | 调用内核的写法、事件转换、OneBot 层 |
| 上层应用 | DSH / 其它 | 基本不变（只要 OneBot 11 不变） |

适配的工作量几乎全在第二层：把"内核变了"翻译成"胶水层要改哪几行"。

## 1. 适配点清单（按升级时的检查顺序）

### ① 版本元数据

QQ 装在哪、当前跑哪个 build，读这两处：

```
<QQ>/versions/config.json          → curVersion / baseVersion / buildId
<QQ>/versions/<ver>/resources/app/package.json → version / buildVersion
```

登录时需要 `(appid, qua)`，它们按 build 分配，没有公开接口，只能记录：

```js
VERSION_TABLE = {
  '9.9.36-53644': { appid: 537391628, qua: 'V1_WIN_NQ_9.9.36_53644_GW_B' },
  '9.9.37-54276': { appid: 537403570, qua: 'V1_WIN_NQ_9.9.37_54276_GW_B' },
}
```

新版本没有条目时，`qqbridge check` 会明确报 `appid: UNKNOWN`。补条目后再登录，不要拿旧 appid 硬试。

### ② 内核 API 面

```bash
# 升级前（旧版本内核）
node src/cli.js surface --core "<旧>/wrapper.node" --out baselines/<旧版本>.json

# 升级后
node src/cli.js surface --core "<新>/wrapper.node" --out baselines/<新版本>.json
node src/cli.js diff --baseline baselines/<旧版本>.json --current baselines/<新版本>.json
```

输出会给出：类被删、方法被删、方法新增、以及"相似度 ≥ 0.7 的疑似改名"。
疑似改名就是胶水层要改的地方——不处理就会出现"事件静默丢失"（NapCat 的 Proxy 层会打
`has no method` 日志然后继续跑，这是最难查的一类回归）。

已记录的一次真实差异（9.9.37，来自 SnowCat 的移植记录）：

| 9.9.37 新名 | 旧名 |
|---|---|
| onGroupAllInfoListChange | onGroupAllInfoChange |
| onGroupDetailInfoListChange | onGroupDetailInfoChange |
| onGroupNotifiesUpdatedV2 | onGroupNotifiesUpdated |
| onGroupNotifiesUnreadCountUpdatedV2 | onGroupNotifiesUnreadCountUpdated |
| onNtMsgSyncContactUnread | onNtMsgSyncEnd |

### ③ 协议包后端偏移（只有用 Packet 发包时才需要）

`napi2native.json` 按版本记录 `QQNT.dll` 里 SSO send/recv 函数的偏移：

```json
{ "9.9.37-54395-x64": { "send": "C5927F", "recv": "24CC2B5" } }
```

新版本缺条目时报"不支持当前QQ版本架构"。定位方法：在目标版本 `QQNT.dll` 里找 SSO 收发函数
（IDA / x64dbg），把文件偏移补进表。**这是唯一无法自动化的适配点。**

### ④ 启动通道

- 9.9.22 及更早：改 `resources/app/package.json` 的 `main` 可用。
- 9.9.36+：`application.json` 带 RSA 签名表覆盖 `application.asar / major.node / package.json / wrapper.node`，改文件直接"文件已损坏"。
- 9.9.37：launcher 硬编码 `asar/app_launcher/index.js`，`main` 失效。

所以新版本的注入只能走：**BootHook DLL**（NapCat 系）、**DLL 侧加载 + V8 编译 hook**（SnowCat 的 winmm-v8）、
或**无头内核**（不经 QQ 客户端，直接 Node 加载 `wrapper.node`）。

### ⑤ 环境坑：坏掉的 dbghelp / dbgeng

`resources/app` 自带的 `dbghelp.dll` / `dbgeng.dll` 可能无法加载（错误 193），连锁导致
`LightQuic.dll`、`broadcast_ipc.dll`、`wrapper.node` 加载失败。处理：把这两个文件改名禁用，
改走系统版本（SnowCat 的启动器里就是这么做的）。

## 2. 升级流程（照抄即可）

1. `qqbridge check --qq "<QQ 目录>"` —— 确认新版本号；没有 appid/qua 就先补表。
2. 用旧版本内核 `surface` 出基线（如果还没有）。
3. 用新版本内核 `surface`，再 `diff` —— 得到删除/改名清单。
4. 按清单改胶水层：监听器改名、方法签名、返回值结构。
5. 如果用了 Packet 发包：补 `napi2native.json` 的偏移条目。
6. 冒烟：
   - 初始化（无登录）不报错；
   - 二维码能出；
   - 登录后 `get_login_info` 正确；
   - 私聊发一条、群里发一条；
   - 收到别人一条消息，事件字段完整；
   - 群列表 / 好友列表能取。
7. 把新版本号、appid、qua、diff 结果记进 `baselines/` 和本文的差异表。

## 3. 许可证边界

NapCat 系源码（含 `SnowCatQQ-main`）的许可证写明：

- 允许带完整许可证再分发；
- **修改后的代码不得公开发布**；
- 禁止商用。

所以：**自己维护 fork 可以，公开仓库不行**。本仓库只包含我们自己写的适配工具（MIT），不含 NapCat 代码。
如果将来要公开分发协议端本体，需要 NapCat 作者授权，或者改成从零实现的胶水层。
