/** Expose the headless QQ core as a OneBot driver. */

export function createCoreDriver(core, { logger = null } = {}) {
  const listeners = new Set()
  core.on('event', (event) => {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch (error) {
        logger?.warn?.(`core event listener failed: ${error?.message ?? error}`)
      }
    }
  })
  return {
    kind: 'qq',
    get connected() {
      return Boolean(core.self?.uin)
    },
    get self() {
      return core.self
    },
    call(action, params) {
      return core.call(action, params)
    },
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() {
      listeners.clear()
      return core.close()
    },
  }
}
