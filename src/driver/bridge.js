/** Driver adapter over a connected BridgeServer. */

import { BridgeError, ErrorCode } from '../bridge/protocol.js'

export function createBridgeDriver(bridge, { logger = null } = {}) {
  const listeners = new Set()
  bridge.on('event', (event) => {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch (error) {
        logger?.warn?.(`event listener failed: ${error.message}`)
      }
    }
  })

  return {
    kind: 'qq',
    get connected() {
      return bridge.connected
    },
    get info() {
      return bridge.clientInfo
    },
    call(action, params) {
      return bridge.call(action, params)
    },
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() {
      listeners.clear()
    },
  }
}

export { BridgeError, ErrorCode }
