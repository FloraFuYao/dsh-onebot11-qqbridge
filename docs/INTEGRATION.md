# 三插件联动契约 · dsh-onebot11.protocol

> 目标：协议端（qqbridge）、通道（`dsh-onebot11-backend`）、应用（`dsh-onebot11-extension`）三者
> 互不 import，只靠一份很小的契约发现彼此。包一 ↔ 包二已经用 `onebot11Layer` 这么做，协议端沿用同一套思路。

## 1. 发现面

| 场景 | 位置 | 谁读 |
|---|---|---|
| 同进程（qqbridge 作为 DSH bundle 运行） | `globalThis[Symbol.for('dsh-onebot11.protocol')]` | 包一 |
| 跨进程（qqbridge 独立运行） | `~/.qqbridge/endpoint.json` | 包一 |
| 远端/调试 | `GET http://<host>:<port>/integration` | 任何客户端 |

三者内容一致，都是：

```json
{
  "source": "qqbridge",
  "version": "0.1.0",
  "onebot": {
    "transport": "ws",
    "url": "ws://127.0.0.1:6701/",
    "token": ""
  },
  "http": { "host": "127.0.0.1", "port": 6701, "token": "" },
  "pid": 12345,
  "startedAt": 1790000000000
}
```

- `onebot` 是给**通道**用的：它按这个 URL 建正向 WS，动作出、事件回。
- `http` 是给**诊断/调试**用的：同一服务的 HTTP 面，带 `GET /integration`。
- `token` 为空表示本机免鉴权；跨机时必须非空。

## 2. 生命周期

1. 协议端开始监听后写 `endpoint.json`（原子写：临时文件 + rename）。
2. 协议端正常退出时删除该文件；崩溃留下的陈旧文件由读方用 `pid` + 端口探测判断。
3. 同进程模式下，bundle 的 `apply()` 里调 `announceEndpoint(...)`，`ctx.effect` 清理时撤销。

## 3. 包一怎么接

建议在自动发现里加一条**最高优先级**的来源：

```
先看 globalThis[Symbol.for('dsh-onebot11.protocol')]
再看 ~/.qqbridge/endpoint.json（pid 活着、端口可连）
最后才是原来的 20 秒端口扫描
```

读到的 `onebot.url` 直接当 `transport: { type: 'ws', url }` 用；不需要任何 qqbridge 专属代码。
这样任何第三方协议端只要实现这份契约就能被自动发现，而不是只有 qqbridge 能接。

## 4. 包二怎么接

包二不直接读这个契约；它通过包一的 `onebot11Layer` 拿连接，跟现在一样。
如果要在设置页显示“协议端是谁”，读包一 `status().targets[].adapter` 即可。

## 5. 反向：协议端需要知道上层吗

不需要。协议端只认 OneBot 11；它不知道 DSH 的存在，也照样能被别的客户端用。
联动是**单向发现**：上层找协议端，协议端不依赖上层。

## 6. 兼容性

- 契约版本跟着 `source` 走，不做版本协商；新增字段只加不改，读方忽略未知字段。
- 不允许把账号、群号、密码写进 `endpoint.json`；token 只放访问令牌。
