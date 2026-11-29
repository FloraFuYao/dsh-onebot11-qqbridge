# dsh-onebot11-qqbridge

**把 QQ 变成 DSH 里的一个 OneBot 11 端点。** 无头加载 QQ 原生内核，对外提供 HTTP + WebSocket；扫码登录、自动探测内核与 Node、端口冲突自动退避。

- 包名 / 仓库名：`dsh-onebot11-qqbridge`
- CLI 命令：`qqbridge`
- 许可证：MIT

## 它怎么工作

```
DSH 宿主（Electron）
  └─ 插件 qqbridge-core
       └─ spawn 一个普通 node 子进程
            └─ 加载 wrapper.node（QQ 原生内核）
                 ├─ 登录 / session / 消息事件
                 └─ OneBot 11 服务端（HTTP + 正向 WebSocket）
                      ▲
                      │ 127.0.0.1:6700（或 6701 / 6703）
                dsh-onebot11-backend（包一）自动发现并接入
```

- 内核跑在**独立子进程**里，插件或协议层崩了不会带走 QQ 客户端；
- 不注入、不改 QQ 安装目录；
- 设置页有终端卡片：二维码图片、实时日志、启动/停止/刷新。

## 能力

| 项 | 状态 |
|---|---|
| 扫码登录、session 初始化 | 真机验证 |
| 收消息 → OneBot 11 事件（群/私聊、文本/at/face/图片/回复等元素） | 真机验证 |
| 发文本消息 | 已真机验证 |
| 群资料/成员/禁言/踢人/公告/精华/撤回/已读/点赞/表情回应等 | 已实现，内核调用形状待逐一真机校验 |
| 图片/语音/At 等富媒体**发送** | 不支持（明确返回 `1404`） |
| 群文件、群头衔、QQ 空间 | 不支持（需要 OIDB，返回 `1404`） |

## 安装

作为 DSH 插件（推荐）：

```bash
dsh plugin add dsh-onebot11-qqbridge
```

或在 DSH 的「设置 → 插件 → 添加插件」里选本地目录 / tgz。

独立使用（不装 DSH）：

```bash
node src/cli.js core --wrapper "<QQ安装目录>/.../wrapper.node" \
  --data ./data --http-port 6700
```

## 配置

| 字段 | 说明 |
|---|---|
| `wrapperPath` | 留空自动探测；也可填 `<QQ安装目录>/.../wrapper.node` |
| `dataDir` | 默认 `$DSH_HOME/qqbridge-core` |
| `httpPort` | 默认 `6700`，被占用依次退避 `6701`、`6703` |
| `nodePath` | 留空自动探测；都没有时自动下载便携 Node |
| `hideEnvironment` | 默认开，卡片与终端里隐藏本机路径 |

## 依赖

- Node.js **>= 20.11**（必须是普通 node，不能用 Electron 自带的 Node 加载内核）；
- `qrcode-terminal`：终端二维码；
- `ws`：OneBot 正向 WebSocket；
- 一个可加载的 `wrapper.node`：目前验证可用的是 NapCat Shell 提供的内核；官方 QQ 安装目录里的 `wrapper.node` 在普通 Node 下不会自注册（`DLL initialization routine failed`），需要等自研注入通道完成。

## 已知边界

- 只实现文本消息段，其余段类型明确报 `1404`，不假装成功；
- 事件只走 WebSocket；HTTP 只提供动作；
- 同一台机器同一端口只能有一个实例，多账户请用 6701 / 6703 或改端口。

## 许可

MIT。本仓库不包含、不分发任何 QQ / NapCat 二进制。

---

## 维护与归档

- **本仓库是一份底本（base snapshot）**：作者只提供这一次上传与更新，之后不再主动迭代；
- 欢迎社区直接 fork / 提 PR 日常维护，修 bug、加适配器、补文档都可以；
- 项目为 MIT，可自由修改与再分发；请保留原许可证与作者声明；
- 由 **DeepSeek v4.1 Flash** 创作。
