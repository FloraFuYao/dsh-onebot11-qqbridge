/**
 * Host side of the qqbridge DSH plugin.
 *
 * It owns one child process (`qqbridge core`) and keeps a ring buffer of its
 * terminal output, so the settings card can show the same console — including
 * the ASCII QR code — without the browser ever touching the kernel.
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.resolve(HERE, '..', 'src', 'cli.js')
const ROUTE_BASE = '/plugins/dsh-onebot11-qqbridge'
const MAX_LINES = 600
const NODE_ZIP_URL = 'https://nodejs.org/dist/v22.11.0/node-v22.11.0-win-x64.zip'

export const name = 'qqbridge-core'

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : {}
}

export function apply(ctx, rawConfig = {}) {
  const defaults = {
    wrapperPath: '',
    dataDir: path.join(process.env.DSH_HOME ?? '.', 'qqbridge-core'),
    httpPort: 6700,
    autoStart: false,
    nodePath: '',
    hideEnvironment: true,
  }
  const configFile = path.join(process.env.DSH_HOME ?? '.', 'qqbridge-core', 'config.json')
  const readFileConfig = () => {
    try {
      return JSON.parse(fs.readFileSync(configFile, 'utf8'))
    } catch {
      return {}
    }
  }
  const sanitize = (input = {}) => {
    const out = {}
    if (input.wrapperPath !== undefined) out.wrapperPath = String(input.wrapperPath)
    if (input.dataDir !== undefined) out.dataDir = String(input.dataDir)
    if (input.httpPort !== undefined) out.httpPort = Number(input.httpPort) || 6700
    if (input.nodePath !== undefined) out.nodePath = String(input.nodePath)
    if (input.autoStart !== undefined) out.autoStart = Boolean(input.autoStart)
    if (input.hideEnvironment !== undefined) out.hideEnvironment = Boolean(input.hideEnvironment)
    return out
  }
  let config = { ...defaults, ...sanitize(rawConfig), ...sanitize(readFileConfig()) }
  if (!config.dataDir) config.dataDir = defaults.dataDir
  if (!config.nodePath) config.nodePath = 'node'

  const exists = (candidate) => {
    try {
      fs.accessSync(candidate)
      return true
    } catch {
      return false
    }
  }

  /** Look for wrapper.node in the usual QQ/NapCat installs before asking the user. */
  const detectWrapper = () => {
    const candidates = []
    const push = (value) => {
      const text = String(value ?? '').trim()
      if (text) candidates.push(text)
    }
    push(config.wrapperPath)

    const addInstall = (root) => {
      try {
        for (const version of fs.readdirSync(path.join(root, 'versions'))) {
          push(path.join(root, 'versions', version, 'resources', 'app', 'wrapper.node'))
        }
      } catch {
        /* not installed there */
      }
    }

    // Official QQ installs, derived from the environment instead of a machine.
    for (const root of [
      path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'Tencent', 'QQNT'),
      path.join(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Tencent', 'QQNT'),
      path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Tencent', 'QQNT'),
    ]) {
      if (root.length > 20) addInstall(root)
    }

    // Portable shells keep wrapper.node either at their root or under versions/.
    // Only one directory level is scanned, and custom roots can be supplied with
    // QQBRIDGE_WRAPPER_ROOTS so no personal path is baked into this package.
    const scanRoot = (root) => {
      let entries
      try {
        entries = fs.readdirSync(root, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const dir = path.join(root, entry.name)
        push(path.join(dir, 'wrapper.node'))
        addInstall(dir)
      }
    }

    const extraRoots = String(process.env.QQBRIDGE_WRAPPER_ROOTS ?? '')
      .split(';')
      .map((value) => value.trim())
      .filter(Boolean)
    for (const root of extraRoots) scanRoot(root)

    for (const drive of ['C:/', 'D:/', 'E:/']) scanRoot(drive)

    return candidates.find(exists) ?? ''
  }

  /** wrapper.node needs a real node.exe; Electron's Node cannot init it. */
  const detectNode = (wrapperPath = '') => {
    const candidates = []
    const push = (value) => {
      const text = String(value ?? '').trim()
      if (text) candidates.push(text)
    }
    // A portable shell usually ships node.exe beside wrapper.node; this is
    // derived from the detected wrapper, not from a hard-coded location.
    if (wrapperPath) {
      const dir = path.dirname(wrapperPath)
      push(path.join(dir, 'node.exe'))
      push(path.join(dir, '..', 'node.exe'))
    }
    if (config.nodePath && /[\\/]/.test(config.nodePath)) push(config.nodePath)
    push(path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'nodejs', 'node.exe'))
    push('node')
    for (const candidate of candidates) {
      try {
        const result = spawnSync(candidate, ['-v'], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
        if (result.status === 0) return candidate
      } catch {
        /* try next */
      }
    }
    return ''
  }

  const detect = () => {
    const wrapperPath = detectWrapper()
    return { wrapperPath, nodePath: detectNode(wrapperPath) }
  }
  let detected = detect()

  const findNodeExe = (dir) => {
    const direct = path.join(dir, 'node.exe')
    if (fs.existsSync(direct)) return direct
    try {
      for (const entry of fs.readdirSync(dir)) {
        const nested = path.join(dir, entry, 'node.exe')
        if (fs.existsSync(nested)) return nested
      }
    } catch {
      /* no dir yet */
    }
    return ''
  }

  /** Last resort for newcomers: fetch a portable Node once and reuse it. */
  const ensureNode = async () => {
    const found = config.nodePath || detected.nodePath
    if (found) return found
    const runtimeDir = path.join(config.dataDir, 'runtime')
    const cached = findNodeExe(runtimeDir)
    if (cached) return cached
    push('未找到 node，正在下载便携 Node（约 30MB，只下一次）…')
    fs.mkdirSync(runtimeDir, { recursive: true })
    const zip = path.join(runtimeDir, 'node.zip')
    const response = await fetch(NODE_ZIP_URL)
    if (!response.ok) throw new Error(`下载 Node 失败：HTTP ${response.status}`)
    fs.writeFileSync(zip, Buffer.from(await response.arrayBuffer()))
    push('下载完成，正在解压…')
    const unzip = spawnSync(
      'powershell',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${runtimeDir}' -Force`],
      { windowsHide: true },
    )
    if (unzip.status !== 0) throw new Error('解压 Node 失败')
    const exe = findNodeExe(runtimeDir)
    if (!exe) throw new Error('解压后没有找到 node.exe')
    push(`Node 就绪：${exe}`)
    return exe
  }
  const logger = typeof ctx.logger === 'function' ? ctx.logger(name) : { info: () => {}, warn: () => {}, error: () => {} }

  let child = null
  let exitInfo = null
  const lines = []

  /**
   * Keep machine paths out of the terminal and out of the card. This is local
   * hygiene only — it hides what our UI shows, not what QQ's servers see.
   */
  const maskLine = (line) => {
    if (!config.hideEnvironment) return line
    let out = line
    const rules = [
      [detected.wrapperPath, '<wrapper.node>'],
      [detected.nodePath, '<node>'],
      [config.dataDir, '<data>'],
      [process.env.DSH_HOME ?? '', '<DSH_HOME>'],
      [process.env.USERPROFILE ?? '', '<home>'],
    ]
    for (const [from, to] of rules) {
      if (!from || from.length < 4) continue
      const variants = new Set([from, from.replace(/\\/g, '/'), from.replace(/\//g, '\\')])
      for (const variant of variants) {
        if (!variant || variant.length < 4) continue
        out = out.split(variant).join(to)
      }
    }
    return out
  }

  const push = (text) => {
    for (const rawLine of String(text).split(/\r?\n/)) {
      if (!rawLine.trim()) continue
      // The native kernel prints "API Call returning <n>" for internal calls;
      // it is debug noise, not an action result, so keep it out of the card.
      if (/api call returning/i.test(rawLine)) continue
      lines.push(maskLine(rawLine))
      while (lines.length > MAX_LINES) lines.shift()
    }
  }

  const stop = () => {
    if (!child) return
    try {
      child.kill()
    } catch {
      /* already gone */
    }
    child = null
  }

  const start = async () => {
    if (child) return { ok: true, started: false }
    const wrapperPath = config.wrapperPath || detected.wrapperPath
    if (!wrapperPath) {
      return { ok: false, started: false, error: '没有找到 wrapper.node：装好 QQ 或 NapCat 后会自动探测，也可以手动填路径' }
    }
    let nodePath
    try {
      nodePath = await ensureNode()
    } catch (error) {
      return { ok: false, started: false, error: error?.message ?? String(error) }
    }
    const args = [
      CLI,
      'core',
      '--wrapper',
      wrapperPath,
      '--data',
      config.dataDir,
      '--http-port',
      String(config.httpPort),
    ]
    child = spawn(nodePath, args, {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    exitInfo = null
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', push)
    child.stderr.on('data', push)
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal }
      push(`[qqbridge] 子进程退出 code=${code} signal=${signal}`)
      child = null
    })
    child.on('error', (error) => push(`[qqbridge] 子进程错误：${error?.message ?? error}`))
    return { ok: true, started: true }
  }

  const qrcodePath = () => path.join(config.dataDir, 'qrcode.png')
  const endpointPath = () => path.join(os.homedir(), '.qqbridge', 'endpoint.json')
  const readEndpoint = () => {
    try {
      return JSON.parse(fs.readFileSync(endpointPath(), 'utf8'))
    } catch {
      return null
    }
  }
  const qrcodeStat = () => {
    try {
      const stat = fs.statSync(qrcodePath())
      return { mtime: stat.mtimeMs, size: stat.size }
    } catch {
      return null
    }
  }

  const handlers = {
    async terminal(req, res) {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return sendJson(res, 200, {
        ok: true,
        state: {
          running: Boolean(child),
          exit: exitInfo,
          config,
          detected,
          endpoint: readEndpoint(),
          qrcode: qrcodeStat(),
          lines: lines.slice(-400),
        },
      })
    },
    async qrcode(req, res) {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      try {
        const png = fs.readFileSync(qrcodePath())
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': png.length })
        res.end(png)
      } catch {
        sendJson(res, 404, { ok: false, error: '还没有二维码' })
      }
    },
    async start(req, res) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return sendJson(res, 200, await start())
    },
    async stop(req, res) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      stop()
      return sendJson(res, 200, { ok: true })
    },
    async refresh(req, res) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      stop()
      return sendJson(res, 200, await start())
    },
    async detect(req, res) {
      if (req.method !== 'POST' && req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      detected = detect()
      return sendJson(res, 200, { ok: true, detected })
    },
    async config(req, res) {
      if (req.method === 'GET') return sendJson(res, 200, { ok: true, config })
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      let body
      try {
        body = sanitize(await readJson(req))
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
      }
      const merged = { ...config, ...body }
      if (!merged.dataDir) merged.dataDir = defaults.dataDir
      if (!merged.nodePath) merged.nodePath = 'node'
      try {
        fs.mkdirSync(path.dirname(configFile), { recursive: true })
        fs.writeFileSync(configFile, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
      } catch (error) {
        return sendJson(res, 500, { ok: false, error: `保存失败：${error?.message ?? error}` })
      }
      config = merged
      return sendJson(res, 200, { ok: true, config })
    },
  }

  const attach = (server) => {
    if (!server || typeof server.register !== 'function') {
      logger.warn?.('webServer 不可用，终端卡片无法读取输出')
      return
    }
    for (const [suffix, handler] of Object.entries(handlers)) {
      try {
        ctx.effect(() => server.register({ kind: 'exact', path: `${ROUTE_BASE}/${suffix}`, handler }), `${name}.${suffix}`)
      } catch (error) {
        logger.warn?.(`注册路由 ${suffix} 失败：${error?.message ?? error}`)
      }
    }
  }

  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (webServer) attach(webServer)
  else if (typeof ctx.inject === 'function') ctx.inject(['webServer'], (sub) => attach(sub?.webServer ?? ctx.get?.('webServer')))

  ctx.effect(() => () => stop(), `${name}.child`)
  if (config.autoStart) void start()

  return { start, stop }
}

