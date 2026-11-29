/**
 * QQ version metadata.
 *
 * Two facts decide whether the native core will accept a session: the full
 * version string and the (appid, qua) pair. The version comes from the installed
 * client; appid/qua are assigned per build and must be recorded when a new build
 * is adopted. This module reads what is on disk and fills in what it knows.
 */

import fs from 'node:fs'
import path from 'node:path'

/**
 * Known (appid, qua) pairs. Values are build metadata published by Tencent's
 * client builds; add an entry when adopting a new build.
 */
export const VERSION_TABLE = {
  '9.9.36-53644': { appid: 537391628, qua: 'V1_WIN_NQ_9.9.36_53644_GW_B' },
  '9.9.37-54276': { appid: 537403570, qua: 'V1_WIN_NQ_9.9.37_54276_GW_B' },
  '3.2.34-53644': { appid: 537391664, qua: 'V1_LNX_NQ_3.2.34_53644_GW_B' },
  '7.0.2-53644': { appid: 537391652, qua: 'V1_MAC_NQ_7.0.2_53644_GW_B' },
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/**
 * Accept a `.../resources/app` directory, a version directory, or an install root.
 * @returns {string} the directory that holds package.json
 */
export function locateAppDir(input) {
  let current = path.resolve(input)
  if (!fs.existsSync(current)) throw new Error(`路径不存在：${current}`)
  if (fs.statSync(current).isFile()) current = path.dirname(current)

  const has = (dir) => fs.existsSync(path.join(dir, 'package.json'))
  const direct = [
    current,
    path.join(current, 'resources', 'app'),
  ]
  for (const candidate of direct) {
    if (has(candidate)) return candidate
  }

  const versionsDir = path.join(current, 'versions')
  if (fs.existsSync(versionsDir)) {
    const versions = fs
      .readdirSync(versionsDir)
      .map((name) => ({ name, parts: name.split(/[.-]/).map((value) => Number(value)) }))
      .filter((entry) => entry.parts.every((value) => Number.isFinite(value)))
      .sort((a, b) => {
        for (let index = 0; index < Math.max(a.parts.length, b.parts.length); index += 1) {
          const diff = (b.parts[index] ?? 0) - (a.parts[index] ?? 0)
          if (diff !== 0) return diff
        }
        return 0
      })
    for (const entry of versions) {
      const candidate = path.join(versionsDir, entry.name, 'resources', 'app')
      if (has(candidate)) return candidate
    }
  }

  throw new Error(`在 ${current} 下没找到 QQ 的 resources/app/package.json`)
}

/**
 * @returns {{appDir: string, versionsDir: string, fullVersion: string, build: string, baseVersion?: string, curVersion?: string, configPath: string|null}}
 */
export function readQQVersion(input) {
  const appDir = locateAppDir(input)
  const pkg = readJson(path.join(appDir, 'package.json'))
  const fullVersion = pkg.version ?? ''
  const build = String(pkg.buildVersion ?? fullVersion.split('-')[1] ?? '')
  const versionsDir = path.resolve(appDir, '..', '..', '..')
  const configPath = path.join(versionsDir, 'config.json')
  let config = null
  if (fs.existsSync(configPath)) {
    try {
      config = readJson(configPath)
    } catch {
      config = null
    }
  }
  return {
    appDir,
    versionsDir,
    fullVersion,
    build,
    baseVersion: config?.baseVersion,
    curVersion: config?.curVersion,
    configPath: fs.existsSync(configPath) ? configPath : null,
  }
}

/**
 * Version info plus the login metadata (appid/qua).
 * `source` says whether the values came from the table, were derived, or are missing.
 */
export function resolveVersion(input) {
  const info = readQQVersion(input)
  const known = VERSION_TABLE[info.fullVersion]
  if (known) {
    return { ...info, appid: known.appid, qua: known.qua, source: 'table' }
  }
  const qua = info.fullVersion
    ? `V1_WIN_NQ_${info.fullVersion.replace('-', '_')}_GW_B`
    : ''
  return { ...info, appid: null, qua, source: 'derived' }
}

/** Human-readable checklist for one installed client. */
export function describeVersion(info) {
  return [
    `app:      ${info.appDir}`,
    `version:  ${info.fullVersion} (build ${info.build})`,
    `cur:      ${info.curVersion ?? '?'}  base: ${info.baseVersion ?? '?'}`,
    `appid:    ${info.appid ?? 'UNKNOWN — 需要补 VERSION_TABLE'}`,
    `qua:      ${info.qua || '(空)'}`,
    `source:   ${info.source}`,
  ].join('\n')
}
