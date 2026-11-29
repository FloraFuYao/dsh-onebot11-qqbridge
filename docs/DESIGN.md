# 设计 · qqbridge

> 状态：M0 骨架（2026-11-29）。本文记录为什么这样切、以及每一步的验收标准。

## 1. 目标与非目标

**目标**

- 一个自己维护的 QQ 协议端：连 QQNT、收事件、调动作、说标准 OneBot 11。
- 核心可测：不装 QQ、不登录账号也能跑通桥接、动作层和补丁逻辑。
- 可替换：QQ 能力层按“动作”切片，做一块验一块，不阻塞上层。
- 干净重写：不复制 NapCat / LLOneBot / SnowCat 的代码，MIT 许可，可以公开。

**非目标（至少现在）**

- 复刻 NapCat 的 300+ 动作与 WebUI。
- 从零实现网络协议登录（Lagrange 路线）——签名服务是独立难题。
- 做成 DSH 插件内核。DSH 侧只需要 OneBot 11，协议端保持独立进程。

## 2. 与 DSH 的关系

现有链路：

```
DSH 会话/工具
  dsh-onebot11-extension（应用层：人设/工具/开关）
    dsh-onebot11-backend（通道层：多后端、能力表、门面）
      OneBot 11（HTTP + 反向 WS）
        NapCat / SnowCat / LLOneBot …
```

本项目的定位是替换最下面那一格。因为分界线就是标准 OneBot 11，**DSH 的两个包一行都不用改**：
把 `backends` 里那条的 `transport` 指到 qqbridge 的 HTTP/WS 地址即可。

以后若想要“在 DSH 里装一个包，就能启停协议端、看状态”，再加一个薄 bundle：

- `package.json` 声明 `dsh.bundle`，`cordis.patch.yml` 插入一行 Host 插件；
- Host 插件只管 spawn/停止 `qqbridge` 进程、暴露 `settings.section` 卡片和一个状态工具；
- 协议端仍然是独立进程，DSH 崩了不影响 QQ，反之亦然。

## 3. 三层与进程模型

| 层 | 位置 | 职责 | 依赖 |
|---|---|---|---|
| 注入侧（injected） | QQ 主进程 | 加载原始入口、连旁挂进程、把动作翻译成 QQ 内部调用、把 QQ 事件推出去 | 零依赖，CJS，只能读 |
| 桥接（bridge） | 旁挂进程 | 鉴权、请求/响应配对、事件分发、断线处理 | Node 内置 |
| 协议层（onebot） | 旁挂进程 | OneBot 11 HTTP/WS、消息段、事件构造、鉴权 | Node 内置 |

注入侧原则上只做「翻译」，不做业务：配置、日志、重试、限流、消息段都在进程外。
这样注入侧的代码量可以压在几百行，QQ 升级时改动面最小。

### 进程边界

- 传输：`127.0.0.1` 上的 TCP，NDJSON（一行一个 JSON），不用 WS。
  原因：注入侧拿不到 `ws` 模块；Node 内置的 `WebSocket` 在 QQ 的 Electron 版本里不保证存在。
- 鉴权：启动时旁挂进程生成一次性 token，写进 `~/.qqbridge/session.json`；注入侧读它并放进 `hello`。
- 生命周期：旁挂进程先起、后写 session；QQ 后起、读 session 连接。
  连接失败时注入侧重试几次就放弃，**绝不阻塞 QQ 启动**。

## 4. 注入方案

QQNT 的 `resources/app/package.json` 里 `main` 指向 `./application.asar/app_launcher/index.js`。
把它改成我们的 `./qqbridge.boot.cjs`，boot 里先 `require` 原始入口、再启动运行时，是改动面最小的做法：

- 不用 DLL，不用改 asar，不用管代码签名；
- 卸载 = 还原 `package.json` + 删两个文件；
- 备份与清单都落在 QQ 安装目录，`doctor` 能看见。

风险与对策：

| 风险 | 对策 |
|---|---|
| QQ 启动器校验 `main` 或 asar 完整性 | 首次真机验证；失败就退回 DLL 代理（winmm 之类）作为第二方案 |
| QQ 升级覆盖 `package.json` | 补丁带版本号与清单，`doctor` 检测“补丁存在但版本已变”，提示重打 |
| 用户目录无写权限 | `patch` 前做写测试，失败给明确错误；不做提权 |
| 别家补丁（NapCat 的 `loadNapCat.js`）已存在 | 检测到就拒绝，除非 `--force`；卸载只还原我们自己的清单 |

## 5. 桥接协议（v1）

一行一个 JSON。注入侧 → 旁挂：

```json
{"t":"hello","v":1,"token":"…","pid":1234,"versions":{"node":"…","electron":"…"}}
{"t":"res","id":7,"ok":true,"data":{…}}
{"t":"res","id":7,"ok":false,"code":1404,"message":"unsupported action"}
{"t":"event","event":{"type":"qq.message", …}}
```

旁挂 → 注入侧：

```json
{"t":"welcome","v":1,"server":"qqbridge","time":1790000000000}
{"t":"req","id":7,"action":"send_private_msg","params":{…}}
{"t":"ping","id":9}
```

约束：

- 第一帧必须是 `hello`，否则断开；token 不匹配也断开。
- `id` 由旁挂进程单调递增；超时默认 15s。
- 事件不保证顺序以外的任何语义，由协议层负责转换成 OneBot 事件。

## 6. 路线图

| 里程碑 | 内容 | 验收 |
|---|---|---|
| **M0**（完成） | 桥接协议、可逆补丁、注入运行时骨架、OneBot 11 HTTP 动作层、fake 驱动 | `npm test` 12 个用例全绿；`run --fake` 用 curl 调通 `get_status` / `send_private_msg` |
| **M1** | 真机注入验证：在 QQ 副本上打补丁、启动、看到 `welcome` 与 `qqbridge.probe` | 不改用户现有 QQ；能证明 boot 在 QQ 主进程里跑起来 |
| **M2** | 登录信息与收消息：找到 NT 侧会话/消息入口，先只读 | `get_login_info` 返回真实账号；用户发一条消息，旁挂进程收到事件 |
| **M3** | 发消息：文本 → 图片 → @/引用 | 私聊、群聊各发一条；消息段与 CQ 码互转通过测试 |
| **M4** | 常用动作：撤回、禁言、群名片、群公告、好友/群列表 | 每个动作有集成测试；不支持的动作明确回 1404 |
| **M5** | OneBot 11 WS：正向、反向、事件上报 | DSH 通道直接连上，不需要改 DSH 代码 |

M1 是真机分水岭：只有它过了，后面的能力层才有意义。

## 7. 安全与边界

- 只监听 `127.0.0.1`，token 必须非空才允许非本机监听（以后做）。
- 注入侧不落盘、不读配置、不打印账号信息；日志全在旁挂进程。
- 不实现绕过风控的能力；不内置账号、群号、token。
- 文档与代码不承诺“账号安全”，只承诺“不把凭据写进仓库”。

## 8. 许可

MIT。第三方依赖为零（注入侧与服务端都是 Node 内置模块）。
