/**
 * Reversible boot patch for QQNT.
 *
 * We do not touch app.asar, DLLs or signatures. The only edit is the `main`
 * field of `resources/app/package.json`; the original value is kept in a
 * manifest so `unpatch` can restore it even if the backup file is gone.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RUNTIME_SOURCE = path.join(HERE, 'injected', 'runtime.cjs')

export const MANIFEST_NAME = '.qqbridge.json'
export const BOOT_NAME = 'qqbridge.boot.cjs'
export const RUNTIME_DIR = 'qqbridge'
export const BACKUP_NAME = '.qqbridge.package.json.bak'
export const BOOT_MAIN = `./${BOOT_NAME}`
export const PATCH_SCHEMA = 1

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function writeJson(file, value) {
  const tmp = `${file}.qqbridge.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
}

function parseVersion(name) {
  const match = /^(\d+)\.(\d+)\.(\d+)-(\d+)$/.exec(name)
  if (!match) return null
  return match.slice(1).map(Number)
}

function compareVersions(a, b) {
  for (let index = 0; index < 4; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index]
  }
  return 0
}

function looksLikeQQApp(appDir) {
  const manifestPath = path.join(appDir, 'package.json')
  if (!fs.existsSync(manifestPath)) return false
  try {
    const pkg = readJson(manifestPath)
    if (pkg?.name === 'qq-chat') return true
    return typeof pkg?.main === 'string' && pkg.main.includes('application.asar')
  } catch {
    return false
  }
}

function pushCandidate(list, dir) {
  const resolved = path.resolve(dir)
  if (!list.includes(resolved) && fs.existsSync(path.join(resolved, 'package.json'))) list.push(resolved)
}

/**
 * Accept a QQ.exe path, an install root, a version directory, or a
 * `resources/app` directory. Return the folder holding package.json.
 */
export function resolveAppDir(input) {
  if (!input) throw new Error('缺少 QQ 路径：传 --app <QQ.exe 或安装目录>')
  let resolved = path.resolve(input)
  if (!fs.existsSync(resolved)) throw new Error(`路径不存在：${resolved}`)
  if (fs.statSync(resolved).isFile()) resolved = path.dirname(resolved)

  const candidates = []
  pushCandidate(candidates, path.join(resolved, 'resources', 'app'))
  pushCandidate(candidates, path.join(resolved, 'app'))
  pushCandidate(candidates, resolved)

  const versionsDir = path.join(resolved, 'versions')
  if (fs.existsSync(versionsDir)) {
    const versions = fs
      .readdirSync(versionsDir)
      .map((name) => ({ name, parsed: parseVersion(name) }))
      .filter((entry) => entry.parsed)
      .sort((a, b) => compareVersions(b.parsed, a.parsed))
    for (const entry of versions) {
      pushCandidate(candidates, path.join(versionsDir, entry.name, 'resources', 'app'))
    }
  }

  for (const candidate of candidates) {
    if (looksLikeQQApp(candidate)) return candidate
  }
  throw new Error(`在 ${resolved} 下没找到 QQ 的 resources/app/package.json`)
}

export function findQQInstalls() {
  const roots = new Set()
  const fromRegistry = registryQQRoot()
  if (fromRegistry) roots.add(fromRegistry)
  for (const env of ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']) {
    const base = process.env[env]
    if (!base) continue
    roots.add(path.join(base, 'Tencent', 'QQNT'))
    roots.add(path.join(base, 'Programs', 'Tencent', 'QQNT'))
  }
  // Registry access needs reg.exe, which some sandboxes block. Fall back to the
  // usual install roots on local drives; QQ is frequently installed off-system.
  if (process.platform === 'win32' && !fromRegistry) {
    for (const letter of ['C', 'D', 'E', 'F']) {
      for (const suffix of ['Program Files\\Tencent\\QQNT', 'Program Files (x86)\\Tencent\\QQNT', 'Tencent\\QQNT']) {
        roots.add(`${letter}:\\${suffix}`)
      }
    }
  }
  const found = []
  for (const root of roots) {
    if (!fs.existsSync(path.join(root, 'versions'))) continue
    try {
      found.push({ root, appDir: resolveAppDir(root) })
    } catch {
      /* version folder without a usable app */
    }
  }
  return found
}

function registryQQRoot() {
  if (process.platform !== 'win32') return null
  try {
    const out = execFileSync(
      'reg',
      [
        'query',
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ',
        '/v',
        'UninstallString',
      ],
      { encoding: 'utf8', windowsHide: true },
    )
    const match = /UninstallString\s+REG_SZ\s+(.+)/.exec(out)
    if (!match) return null
    const uninstaller = match[1].trim().replace(/^"|"$/g, '')
    return path.dirname(uninstaller)
  } catch {
    return null
  }
}

function packageMain(pkg) {
  const main = typeof pkg?.main === 'string' ? pkg.main : ''
  return main.startsWith('.') || path.isAbsolute(main) ? main : `./${main}`
}

function isForeignPatch(main) {
  return /loadnapcat|liteloader|napcat\.mjs|snowcat/i.test(main)
}

export function patchStatus(input) {
  const appDir = resolveAppDir(input)
  const pkgPath = path.join(appDir, 'package.json')
  const pkg = readJson(pkgPath)
  const manifestPath = path.join(appDir, MANIFEST_NAME)
  let manifest = null
  if (fs.existsSync(manifestPath)) {
    try {
      manifest = readJson(manifestPath)
    } catch {
      manifest = null
    }
  }
  const main = packageMain(pkg)
  return {
    appDir,
    packageMain: main,
    qqVersion: pkg.version ?? null,
    patched: manifest?.app === 'qqbridge' && manifest?.schema === PATCH_SCHEMA,
    manifest,
    conflicts: manifest ? [] : isForeignPatch(main) ? [`main 已被其他协议端替换：${main}`] : [],
    backup: fs.existsSync(path.join(appDir, BACKUP_NAME)) ? path.join(appDir, BACKUP_NAME) : null,
  }
}

function bootSource(originalMain) {
  return `'use strict'
// Generated by qqbridge. Remove with: node src/cli.js unpatch --app "<QQ 路径>"
// QQ must start even if everything below fails, so both requires are guarded.
try {
  require('./${RUNTIME_DIR}/runtime.cjs').start()
} catch (error) {
  try { console.error('[qqbridge] injected runtime failed:', (error && error.stack) || error) } catch {}
}
require(${JSON.stringify(originalMain)})
`
}

export function patch(input, { force = false } = {}) {
  const appDir = resolveAppDir(input)
  const pkgPath = path.join(appDir, 'package.json')
  const pkg = readJson(pkgPath)
  const originalMain = packageMain(pkg)
  const manifestPath = path.join(appDir, MANIFEST_NAME)

  if (fs.existsSync(manifestPath)) {
    return { ok: true, already: true, appDir, originalMain }
  }
  if (!force && isForeignPatch(originalMain)) {
    throw new Error(
      `QQ 的 main 已经被别的协议端改过（${originalMain}）。先卸载它，或加 --force 覆盖（不推荐）。`,
    )
  }

  // Fail early on a read-only install instead of half-writing.
  fs.accessSync(appDir, fs.constants.W_OK)
  const runtimeDir = path.join(appDir, RUNTIME_DIR)
  const bootPath = path.join(appDir, BOOT_NAME)
  const backupPath = path.join(appDir, BACKUP_NAME)

  fs.mkdirSync(runtimeDir, { recursive: true })
  fs.copyFileSync(RUNTIME_SOURCE, path.join(runtimeDir, 'runtime.cjs'))
  const boot = bootSource(originalMain)
  try {
    // Compile-only check: a syntax error here would brick QQ's startup.
    // eslint-disable-next-line no-new-func
    new Function(boot)
  } catch (error) {
    fs.rmSync(bootPath, { force: true })
    fs.rmSync(runtimeDir, { recursive: true, force: true })
    throw new Error(`生成的 boot 脚本语法错误：${error.message}`)
  }
  fs.writeFileSync(bootPath, boot, 'utf8')

  fs.copyFileSync(pkgPath, backupPath)
  pkg.main = BOOT_MAIN
  writeJson(pkgPath, pkg)

  const manifest = {
    schema: PATCH_SCHEMA,
    app: 'qqbridge',
    originalMain,
    qqVersion: pkg.version ?? null,
    installedAt: new Date().toISOString(),
    files: [BOOT_NAME, `${RUNTIME_DIR}/runtime.cjs`],
  }
  writeJson(manifestPath, manifest)
  return { ok: true, already: false, appDir, originalMain, backup: backupPath }
}

export function unpatch(input) {
  const appDir = resolveAppDir(input)
  const manifestPath = path.join(appDir, MANIFEST_NAME)
  if (!fs.existsSync(manifestPath)) {
    return { ok: true, patched: false, appDir }
  }
  const manifest = readJson(manifestPath)
  const pkgPath = path.join(appDir, 'package.json')
  const backupPath = path.join(appDir, BACKUP_NAME)

  if (fs.existsSync(backupPath)) {
    fs.copyFileSync(backupPath, pkgPath)
  } else {
    const pkg = readJson(pkgPath)
    pkg.main = manifest.originalMain
    writeJson(pkgPath, pkg)
  }

  for (const relative of manifest.files ?? []) {
    const target = path.join(appDir, relative)
    fs.rmSync(target, { force: true })
  }
  fs.rmSync(path.join(appDir, RUNTIME_DIR), { recursive: true, force: true })
  fs.rmSync(backupPath, { force: true })
  fs.rmSync(manifestPath, { force: true })
  return { ok: true, patched: false, appDir, restoredMain: manifest.originalMain }
}
