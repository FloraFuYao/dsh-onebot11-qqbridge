/**
 * Capture the native core's API surface.
 *
 * QQ updates regularly rename or drop kernel methods. A surface snapshot taken
 * before an upgrade, compared with one taken after, turns "events silently stop
 * arriving" into a concrete list of missing methods.
 */

import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const IGNORED = new Set(['length', 'name', 'arguments', 'caller', 'prototype', 'constructor'])

function namesOf(object) {
  try {
    return Object.getOwnPropertyNames(object).filter((name) => !IGNORED.has(name))
  } catch {
    return []
  }
}

/**
 * @param {string} corePath absolute path to wrapper.node (or any module exposing NodeI* classes)
 * @returns {{capturedAt: string, corePath: string, exports: string[], classes: Record<string, {static: string[], proto: string[]}>}}
 */
export function captureSurface(corePath) {
  const mod = require(corePath)
  const exports = Object.keys(mod)
  const classes = {}
  for (const name of exports) {
    const value = mod[name]
    if (typeof value !== 'function') continue
    classes[name] = {
      static: namesOf(value),
      proto: value.prototype ? namesOf(value.prototype) : [],
    }
  }
  return {
    capturedAt: new Date().toISOString(),
    corePath,
    exports,
    classes,
  }
}

/** Module-level helpers such as `NodeIQQNTWrapperEngine.get()`. */
export function staticMethodsOf(surface, className) {
  return surface.classes?.[className]?.static ?? []
}
