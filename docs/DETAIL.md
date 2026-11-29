# QQ 协议端（dsh-onebot11-qqbridge）

把 QQ 变成一个 OneBot 11 端点，装在 DSH 里直接管。

## 它做什么

- 在**独立子进程**里加载 QQ 原生内核（`wrapper.node`），不注入、不改 QQ 客户端；
- 扫码登录：二维码既渲染在终端字符画里，也直接显示在设置卡片中，过期自动刷新；
- 对上层提供 OneBot 11：**HTTP**（`POST /<action>` 与 `{action,params}` 两种形式）和 **正向 WebSocket**（连上即推送事件、同时接受动作）；
- 设置页里有一个终端卡片，显示和 CMD 一样的输出，可启动/停止/刷新内核。

## 配置

| 字段 | 说明 |
|---|---|
| `wrapperPath` | **不必手填**：留空时自动探测（官方 QQ 安装目录、便携内核目录、`QQBRIDGE_WRAPPER_ROOTS`），也接受 `<QQ安装目录>\...\wrapper.node` |
| `dataDir` | 可选，内核数据目录，默认 `$DSH_HOME/qqbridge-core` |
| `httpPort` | 可选，默认 `6700`；被占用时依次退避到 `6701`、`6703` |
| `nodePath` | 可选；留空时优先用内核旁边的 `node.exe`、系统 Node，最后自动下载便携 Node |
| `autoStart` | 可选，装好后自动起内核，默认关闭 |
| `hideEnvironment` | 可选，默认开；终端和卡片里把本机路径显示成 `<wrapper.node>` / `<data>` 等 |

## 使用

1. 设置 → **QQ 协议端** → 点「启动内核」；
2. 手机 QQ 扫卡片里的二维码；
3. 登录后终端显示 `内核就绪`，OneBot 在 `http://127.0.0.1:6700/`（实际端口以卡片为准）；
4. 包一（`dsh-onebot11-backend`）的自动发现会扫 `6700 / 6701 / 6703`，优先走 WebSocket。

## 边界（当前版本）

- 已真机验证：登录、session 初始化、**收消息 → OneBot 事件**；
- 已实现但**尚未真机验证**：发文本消息（`sendMsg` 的 peer/元素形状）、多数群管理/查询动作（内核调用形状是推断的，见 `docs/COVERAGE.md`）；
- 不支持：图片/语音/At 等富媒体消息段（返回 `1404`，不假装成功）、群文件、群头衔、QQ 空间等需要 OIDB/私有协议的动作（同样 `1404`）；
- 只支持文本消息段；事件经 WebSocket 推送，HTTP 不提供事件流。

## 依赖

- 需要能加载 `wrapper.node` 的普通 Node（不是 Electron 自带的 Node）；
- 本包不包含、不分发任何 QQ/NapCat 二进制。
