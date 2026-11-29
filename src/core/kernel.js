/**
 * Calling the NT kernel.
 *
 * Most methods are either promise-based or take a listener object as their last
 * argument. We do not want to memorise 31 signatures up front, so `invoke` tries
 * the documented shape first and captures whichever callback fires.
 */

export class KernelTimeoutError extends Error {
  constructor(method, timeoutMs) {
    super(`${method} timed out after ${timeoutMs}ms`)
    this.name = 'KernelTimeoutError'
    this.code = 1200
  }
}

/**
 * @param {object} target service object
 * @param {string} method
 * @param {unknown[]} [args]
 * @param {{timeoutMs?: number}} [options]
 */
export function invoke(target, method, args = [], { timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!target || typeof target[method] !== 'function') {
      reject(new Error(`kernel method missing: ${method}`))
      return
    }
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new KernelTimeoutError(method, timeoutMs))
    }, timeoutMs)
    timer.unref?.()

    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }

    // Callback capturer: any method invoked on it resolves the call.
    const callback = new Proxy(
      {},
      {
        get: (_t, prop) => (...cbArgs) => {
          if (prop === 'onError' || prop === 'onFail') {
            fail(cbArgs[0] instanceof Error ? cbArgs[0] : new Error(String(cbArgs[0])))
            return
          }
          finish(cbArgs.length <= 1 ? cbArgs[0] : cbArgs)
        },
      },
    )

    let returned
    try {
      returned = target[method](...args, callback)
    } catch (error) {
      // Some methods are strict about arity; retry without the callback.
      try {
        returned = target[method](...args)
      } catch (second) {
        fail(second)
        return
      }
    }
    if (returned && typeof returned.then === 'function') {
      returned.then(finish, fail)
    } else if (returned !== undefined) {
      finish(returned)
    }
  })
}

/** Normalise the many list-shaped returns the kernel produces. */
export function pickList(result, keys) {
  if (!result) return []
  if (Array.isArray(result)) return result
  for (const key of keys) {
    if (Array.isArray(result[key])) return result[key]
  }
  return []
}

/**
 * Call a method that returns its value directly.
 *
 * `invoke` appends a listener object, which is right for methods that report
 * through callbacks but wrong for synchronous getters such as `getUidByUin` or
 * `generateMsgUniqueId`: the extra argument can make them return undefined.
 */
export async function invokeValue(target, method, args = []) {
  if (!target || typeof target[method] !== 'function') {
    throw new Error(`kernel method missing: ${method}`)
  }
  const result = target[method](...args)
  return result && typeof result.then === 'function' ? await result : result
}
