#!/usr/bin/env node
/**
 * qqbridge CLI.
 *
 *   run [--fake] [--config f] [--port n] [--http-port n]
 *   patch --app <QQ 路径> [--force]
 *   unpatch --app <QQ 路径>
 *   status --app <QQ 路径>
 *   doctor
 */

import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import qrcodeTerminal from 'qrcode-terminal'
import { loadConfig, readSession, removeSession, writeSession, SESSION_FILE, DEFAULT_CONFIG_FILE } from './core/config.js'
import { createLogger } from './core/log.js'
import { BridgeServer } from './bridge/server.js'
import { createBridgeDriver } from './driver/bridge.js'
import { createFakeDriver } from './driver/fake.js'
import { createOneBotServer } from './onebot/server.js'
import { createCoreDriver } from './driver/core.js'
import { QQCore } from './core/qq.js'
import { createWsClient, createWsServer } from './onebot/ws.js'
import { findQQInstalls, patch, patchStatus, resolveAppDir, unpatch } from './launcher/patch.js'
import { announceEndpoint, removeEndpoint, writeEndpoint } from './integration/endpoint.js'
import { captureSurface } from './adapt/surface.js'
import { diffSurfaces } from './adapt/diff.js'
import { describeVersion, resolveVersion } from './adapt/version.js'

const VERSION = '0.0.1'

function parseArgs(argv) {
  const args = { _: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[index + 1]
      if (!next || next.startsWith('--')) {
        args[key] = true
      } else {
        args[key] = next
        index += 1
      }
    } else {
      args._.push(token)
    }
  }
  return args
}

function numberOr(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function print(value) {
  process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`)
}

async function run(args) {
  const { config } = loadConfig(args.config)
  const logger = createLogger({ level: String(args.level ?? config.log.level) })
  const fake = Boolean(args.fake) || process.env.QQBRIDGE_FAKE === '1'
  const bridgePort = numberOr(args.port, config.bridge.port)
  const httpPort = numberOr(args['http-port'], config.onebot.http.port)

  let bridge = null
  let driver
  if (fake) {
    driver = createFakeDriver()
    logger.info('使用 fake 驱动（不连接 QQ）')
  } else {
    bridge = new BridgeServer({
      host: config.bridge.host,
      port: bridgePort,
      token: config.bridge.token,
      logger: logger.child('bridge'),
    })
    await bridge.start()
    driver = createBridgeDriver(bridge, { logger: logger.child('driver') })
    writeSession({
      host: config.bridge.host,
      port: bridge.port,
      token: config.bridge.token,
      pid: process.pid,
    })
    logger.info(`桥接监听 ${config.bridge.host}:${bridge.port}，等待 QQ 连接`)
    logger.info(`session 文件：${SESSION_FILE}`)
    if (!config.bridge.token) logger.warn('bridge.token 为空：本机任何进程都能连进来，建议设置 token')
  }

  let endpoint = null
  let withdraw = null
  const onebot = createOneBotServer({
    driver,
    host: config.onebot.http.host,
    port: httpPort,
    token: config.onebot.http.token,
    appVersion: VERSION,
    logger: logger.child('onebot'),
    integration: () => endpoint ?? {},
  })
  if (config.onebot.http.enabled) {
    const { port } = await onebot.start()
    logger.info(`OneBot 11 HTTP：http://${config.onebot.http.host}:${port}/`)
    if (!fake) {
      // Announce the endpoint so the channel package can discover it without a
      // port scan: in-process symbol + cross-process file + GET /integration.
      endpoint = {
        source: 'qqbridge',
        version: VERSION,
        onebot: {
          transport: 'http',
          url: `http://${config.onebot.http.host}:${port}/`,
          token: config.onebot.http.token,
        },
        http: {
          host: config.onebot.http.host,
          port,
          token: config.onebot.http.token,
        },
        pid: process.pid,
        startedAt: Date.now(),
      }
      writeEndpoint(endpoint)
      withdraw = announceEndpoint(endpoint)
      logger.info(`联动端点：~/.qqbridge/endpoint.json + GET /integration`)
    }
  }

  // ---- OneBot 11 WS：正向（我们听，消费方连进来）+ 反向（我们连出去）----
  const wsSelfId = Number(driver.selfId) || 0
  let wsServer = null
  let wsClient = null
  if (config.onebot.ws?.enabled) {
    try {
      wsServer = createWsServer({
        driver,
        host: config.onebot.ws.host,
        port: numberOr(args['ws-port'], config.onebot.ws.port),
        path: config.onebot.ws.path || '/',
        token: config.onebot.ws.token,
        selfId: wsSelfId,
        appVersion: VERSION,
        logger: logger.child('onebot-ws'),
        heartbeatMs: numberOr(config.onebot.ws.heartbeatMs, 30000),
      })
      const { port } = await wsServer.start()
      logger.info(`OneBot 11 WS（正向）：ws://${config.onebot.ws.host}:${port}${config.onebot.ws.path || '/'}`)
    } catch (error) {
      logger.warn(`OneBot 11 WS 没起来：${error.message}`)
      wsServer = null
    }
  }
  if (config.onebot.reverse?.enabled && config.onebot.reverse.url) {
    wsClient = createWsClient({
      driver,
      url: config.onebot.reverse.url,
      token: config.onebot.reverse.token,
      selfId: wsSelfId,
      appVersion: VERSION,
      logger: logger.child('onebot-reverse'),
      reconnectMs: numberOr(config.onebot.reverse.reconnectMs, 3000),
    })
    wsClient.start()
    logger.info(`OneBot 11 WS（反向）：连 ${config.onebot.reverse.url}`)
  }

  let stopping = false
  const shutdown = async (code = 0) => {
    if (stopping) return
    stopping = true
    logger.info('正在退出…')
    wsClient?.stop()
    await wsServer?.stop().catch(() => undefined)
    await onebot.stop().catch(() => undefined)
    await bridge?.stop().catch(() => undefined)
    if (!fake) {
      withdraw?.()
      removeEndpoint()
      removeSession()
    }
    process.exit(code)
  }
  process.on('SIGINT', () => void shutdown(0))
  process.on('SIGTERM', () => void shutdown(0))
}

function cmdPatch(args) {
  if (!args.app) throw new Error('用法：qqbridge patch --app <QQ.exe 或安装目录>')
  const result = patch(String(args.app), { force: Boolean(args.force) })
  if (result.already) {
    print(`已经打过补丁：${result.appDir}`)
    return
  }
  print(`补丁完成：${result.appDir}`)
  print(`  main -> ./qqbridge.boot.cjs（原：${result.originalMain}）`)
  print(`  备份：${result.backup}`)
  print('  撤销：qqbridge unpatch --app "<同一路径>"')
}

function cmdUnpatch(args) {
  if (!args.app) throw new Error('用法：qqbridge unpatch --app <QQ.exe 或安装目录>')
  const result = unpatch(String(args.app))
  print(result.patched === false && !result.restoredMain ? `没有找到补丁：${result.appDir}` : `已还原：${result.appDir}（main -> ${result.restoredMain}）`)
}

function cmdStatus(args) {
  if (!args.app) throw new Error('用法：qqbridge status --app <QQ.exe 或安装目录>')
  const status = patchStatus(String(args.app))
  print(status)
}

async function cmdCore(args) {
  const dataDir = path.resolve(String(args.data ?? path.join(process.cwd(), '.qqcore')))
  const wrapperPath = String(args.wrapper ?? '')
  if (!wrapperPath) throw new Error('用法：qqbridge core --wrapper <wrapper.node> [--data <dir>] [--http-port 6700]')
  const core = new QQCore({
    wrapperPath,
    dataDir,
    version: String(args.version ?? '9.9.36-53644'),
    appid: Number(args.appid ?? 537391628),
    qua: String(args.qua ?? 'V1_WIN_NQ_9.9.36_53644_GW_B'),
    logger: createLogger({ level: String(args.level ?? 'info') }),
  })
  const logger = core.logger
  core.on('qrcode', ({ png, url }) => {
    fs.mkdirSync(dataDir, { recursive: true })
    const file = path.join(dataDir, 'qrcode.png')
    fs.writeFileSync(file, png)
    logger.info(`登录二维码已保存：${file}`)
    if (url) {
      print('')
      print('用手机 QQ 扫描下面的二维码：')
      qrcodeTerminal.generate(url, { small: true }, (code) => print(code))
      print(url)
      print('')
    }
  })
  core.on('qr-scanned', () => logger.info('二维码已扫描，等待手机确认…'))
  core.on('ready', (self) => logger.info(`内核就绪：${self.uin} ${self.nickname}`))
  core.on('event', (event) => {
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    if (event.post_type === 'message') {
      const where = event.message_type === 'group' ? `群 ${event.group_id}` : `私聊 ${event.user_id}`
      const text = String(event.raw_message ?? '').slice(0, 80)
      print(`[${stamp}] ${where} ${event.sender?.nickname ?? ''}: ${text}`)
      return
    }
    if (event.post_type === 'notice') print(`[${stamp}] 通知 ${event.notice_type ?? ''}`)
  })

  logger.info('正在启动无头 QQ 内核（第一次需要扫码）…')
  await core.open()

  const driver = createCoreDriver(core, { logger })
  const endpoint = {
    source: 'qqbridge',
    version: VERSION,
    onebot: { transport: 'http', url: '', token: '' },
    http: { host: '127.0.0.1', port: 0, token: '' },
    pid: process.pid,
    startedAt: Date.now(),
  }
  const onebot = createOneBotServer({
    driver,
    host: '127.0.0.1',
    port: numberOr(args['http-port'], 6700),
    appVersion: VERSION,
    logger,
    integration: () => endpoint,
  })
  const { port } = await onebot.start()
  endpoint.onebot.url = `http://127.0.0.1:${port}/`
  endpoint.http.port = port
  writeEndpoint(endpoint)
  const withdraw = announceEndpoint(endpoint)
  logger.info(`OneBot 11：http://127.0.0.1:${port}/`)

  const shutdown = async () => {
    withdraw?.()
    removeEndpoint()
    await onebot.stop().catch(() => undefined)
    await driver.close().catch(() => undefined)
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
  await new Promise(() => {})
}

function cmdSurface(args) {
  if (!args.core) throw new Error('用法：qqbridge surface --core <wrapper.node 路径> [--out baseline.json]')
  try {
    const surface = captureSurface(String(args.core))
    const text = JSON.stringify(surface, null, 2)
    if (args.out) {
      const target = path.resolve(String(args.out))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, `${text}\n`, 'utf8')
      print(`已保存 ${Object.keys(surface.classes).length} 个类、${surface.exports.length} 个导出 → ${args.out}`)
    } else {
      print(text)
    }
  } finally {
    // The native core keeps threads alive; this command is a snapshot, so exit.
    process.exit(0)
  }
}

function cmdDiff(args) {
  if (!args.baseline || !args.current) {
    throw new Error('用法：qqbridge diff --baseline <旧.json> --current <新.json> [--json]')
  }
  const baseline = JSON.parse(fs.readFileSync(path.resolve(String(args.baseline)), 'utf8'))
  const current = JSON.parse(fs.readFileSync(path.resolve(String(args.current)), 'utf8'))
  const report = diffSurfaces(baseline, current)
  if (args.json) {
    print(report)
    return
  }
  if (report.ok) {
    print('内核 API 无删除/改名：可以直接升级。')
    return
  }
  const lines = ['内核 API 有变化：']
  for (const name of report.classes.removed) lines.push(`  [类没了] ${name}`)
  for (const name of report.methods.removed) lines.push(`  [方法没了] ${name}`)
  for (const name of report.methods.added) lines.push(`  [新增] ${name}`)
  for (const item of report.suggestions) {
    lines.push(`  [可能是改名] ${item.class}.${item.from} → ${item.to}（相似度 ${item.score}）`)
  }
  print(lines.join('\n'))
}

function cmdCheck(args) {
  if (!args.qq) throw new Error('用法：qqbridge check --qq <QQ 安装目录> [--core <wrapper.node>] [--baseline <旧.json>]')
  const info = resolveVersion(String(args.qq))
  print(describeVersion(info))
  if (info.source !== 'table') {
    print('\n[!] 这个版本还没有 appid/qua 记录，登录前要补进 VERSION_TABLE。')
  }
  if (!args.core) return
  const surface = captureSurface(String(args.core))
  print(`\n内核：${surface.exports.length} 个导出、${Object.keys(surface.classes).length} 个类`)
  if (!args.baseline) return
  const baseline = JSON.parse(fs.readFileSync(path.resolve(String(args.baseline)), 'utf8'))
  const report = diffSurfaces(baseline, surface)
  print(report.ok ? '与基线一致。' : `与基线相比：删除 ${report.methods.removed.length} 个方法、${report.classes.removed.length} 个类。`)
  if (!report.ok) {
    for (const item of report.suggestions) {
      print(`  可能是改名：${item.class}.${item.from} → ${item.to}（相似度 ${item.score}）`)
    }
  }
  process.exit(0)
}

async function portOpen(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const done = (value) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(800)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function doctor(args = {}) {
  const lines = []
  lines.push(`qqbridge ${VERSION}`)
  lines.push(`node      ${process.version}`)
  lines.push(`platform  ${process.platform} ${process.arch}`)
  lines.push(`cwd       ${process.cwd()}`)
  lines.push(`config    ${path.resolve(process.env.QQBRIDGE_CONFIG || DEFAULT_CONFIG_FILE)}`)
  lines.push('')

  const session = readSession()
  if (!session) {
    lines.push('session   无（旁挂进程没在跑）')
  } else {
    const alive = await portOpen(session.host ?? '127.0.0.1', Number(session.port))
    lines.push(`session   ${SESSION_FILE}  pid=${session.pid}  ${session.host}:${session.port}  ${alive ? '可连接' : '端口未监听'}`)
  }
  lines.push('')

  const installs = findQQInstalls()
  if (args.app) {
    try {
      const appDir = resolveAppDir(String(args.app))
      if (!installs.some((install) => install.appDir === appDir)) {
        installs.unshift({ root: path.resolve(appDir, '..', '..', '..', '..'), appDir })
      }
    } catch (error) {
      lines.push(`--app 无效：${error.message}`)
      lines.push('')
    }
  }
  if (installs.length === 0) {
    lines.push('QQ        未在常见位置找到（用 --app 显式指定）')
  }
  for (const install of installs) {
    lines.push(`QQ        ${install.root}`)
    lines.push(`          app: ${install.appDir}`)
    try {
      const status = patchStatus(install.appDir)
      lines.push(`          version: ${status.qqVersion ?? '?'}`)
      lines.push(`          main: ${status.packageMain}`)
      lines.push(`          补丁: ${status.patched ? '已打（qqbridge）' : '未打'}`)
      if (status.backup) lines.push(`          备份: ${status.backup}`)
      for (const conflict of status.conflicts) lines.push(`          冲突: ${conflict}`)
    } catch (error) {
      lines.push(`          读取失败: ${error.message}`)
    }
    lines.push('')
  }
  print(lines.join('\n'))
}

function help() {
  print(
    [
      'qqbridge ' + VERSION,
      '',
      '用法：',
      '  qqbridge run [--fake] [--config <file>] [--port n] [--http-port n]',
      '  qqbridge patch   --app <QQ.exe 或安装目录> [--force]',
      '  qqbridge unpatch --app <QQ.exe 或安装目录>',
      '  qqbridge status  --app <QQ.exe 或安装目录>',
      '  qqbridge core    --wrapper <wrapper.node> [--data <dir>] [--http-port 6700]',
      '  qqbridge surface --core <wrapper.node> [--out baseline.json]',
      '  qqbridge diff    --baseline <旧.json> --current <新.json> [--json]',
      '  qqbridge check   --qq <QQ 安装目录> [--core <wrapper.node>] [--baseline <旧.json>]',
      '  qqbridge doctor',
      '',
      '环境变量：',
      '  QQBRIDGE_CONFIG  配置文件路径（默认 qqbridge.config.json）',
      '  QQBRIDGE_FAKE=1  等同 --fake',
      '  QQBRIDGE_DEBUG=1 注入侧打印调试日志',
    ].join('\n'),
  )
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const command = args._[0] ?? 'help'
  switch (command) {
    case 'run':
      await run(args)
      return
    case 'patch':
      cmdPatch(args)
      return
    case 'unpatch':
      cmdUnpatch(args)
      return
    case 'status':
      cmdStatus(args)
      return
    case 'core':
      await cmdCore(args)
      return
    case 'surface':
      cmdSurface(args)
      return
    case 'diff':
      cmdDiff(args)
      return
    case 'check':
      cmdCheck(args)
      return
    case 'doctor':
      await doctor(args)
      return
    case 'version':
    case '--version':
      print(VERSION)
      return
    case 'help':
    case '--help':
      help()
      return
    default:
      process.stderr.write(`未知命令：${command}\n\n`)
      help()
      process.exitCode = 1
  }
}

main().catch((error) => {
  process.stderr.write(`错误：${error?.message ?? error}\n`)
  process.exitCode = 1
})

