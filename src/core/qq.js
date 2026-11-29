/**
 * The headless QQ core.
 *
 * Opens QQ's native wrapper in this process, logs in, starts a session, turns
 * kernel callbacks into plain events, and routes OneBot actions to kernel
 * methods. Nothing here imports the DSH plugins; the contract is OneBot 11.
 */

import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { invoke, invokeValue, pickList } from './kernel.js'
import { mapValue, validId } from './ids.js'
import { toOneBotEvent } from './events.js'
import { runAction } from './actions.js'

const require = createRequire(import.meta.url)
const PLATFORM = 3

function noopProxy() {
  return new Proxy({}, { get: () => () => undefined })
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

export class QQCore extends EventEmitter {
  constructor({ wrapperPath, dataDir, version, appid, qua, logger = null }) {
    super()
    this.wrapperPath = wrapperPath
    this.dataDir = dataDir
    this.version = version
    this.appid = appid
    this.qua = qua
    this.logger = logger
    this.wrapper = null
    this.session = null
    this.self = { uin: '', uid: '', nickname: '' }
    this.uinCache = new Map()
    this.uidCache = new Map()
    this.pendingSends = new Map()
    this.closed = false
  }

  get globalDir() {
    return path.join(this.dataDir, 'nt_qq', 'global')
  }

  service(name) {
    if (!this.session) return null
    switch (name) {
      case 'msg':
        return this.session.getMsgService()
      case 'group':
        return this.session.getGroupService()
      case 'buddy':
        return this.session.getBuddyService()
      case 'profile':
        return this.session.getProfileService()
      case 'recent':
        return this.session.getRecentContactService()
      case 'robot':
        return this.session.getRobotService()
      default:
        return null
    }
  }

  async open() {
    if (!this.wrapper) this.wrapper = require(this.wrapperPath)
    const { wrapper } = this
    const engine = wrapper.NodeIQQNTWrapperEngine.get()
    const login = wrapper.NodeIKernelLoginService.get()

    engine.initWithDeskTopConfig(
      {
        base_path_prefix: '',
        platform_type: PLATFORM,
        app_type: 4,
        app_version: this.version,
        os_version: os.release(),
        use_xlog: false,
        qua: this.qua,
        global_path_config: { desktopGlobalPath: this.globalDir },
        thumb_config: { maxSide: 324, minSide: 48, longLimit: 6, density: 2 },
      },
      noopProxy(),
    )

    login.initConfig({
      machineId: '',
      appid: this.appid,
      platVer: os.release(),
      commonPath: this.globalDir,
      clientVer: this.version,
      hostName: os.hostname(),
      externalVersion: false,
    })

    this.login = login
    const loggedIn = this.waitForLogin()
    login.addKernelLoginListener(this.loginListener())
    login.connect()
    // QQ's QR lives ~2 minutes. Re-request it while nobody has scanned, so the
    // card always shows a live code instead of one that expired long ago.
    this.qrTimer = setInterval(() => {
      if (this.self.uin || this.qrScanned) return
      try {
        login.getQRCodePicture()
        this.logger?.info?.('QR 已过期，自动刷新')
      } catch {
        /* login service busy */
      }
    }, 90_000)
    this.qrTimer.unref?.()
    const info = await loggedIn
    clearInterval(this.qrTimer)
    this.qrTimer = null
    this.self.uin = String(info.uin)
    this.self.uid = String(info.uid)
    this.self.nickname = String(info.nickName ?? '')
    await this.startSession(info)
    return this.self
  }

  loginListener() {
    const core = this
    let qrAsked = false
    const askQr = (why) => {
      if (qrAsked) return
      qrAsked = true
      try {
        core.login.getQRCodePicture()
        core.logger?.info?.(`QR requested (${why})`)
      } catch (error) {
        core.logger?.warn?.(`QR request failed: ${error?.message ?? error}`)
      }
    }
    return new Proxy(
      {
        onLoginConnected() {
          const timer = setInterval(() => {
            let status = -1
            try {
              status = core.login.getMsfStatus()
            } catch {
              /* not ready */
            }
            if (status !== 3) {
              clearInterval(timer)
              askQr('connected')
            }
          }, 500)
          timer.unref?.()
        },
        onQRCodeGetPicture(data) {
          core.emit('qrcode', {
            png: Buffer.from(String(data?.pngBase64QrcodeData ?? '').replace(/^data:image\/\w+;base64,/, ''), 'base64'),
            url: String(data?.qrcodeUrl ?? ''),
          })
        },
        onQRCodeSessionUserScaned() {
          core.qrScanned = true
          core.emit('qr-scanned')
        },
        onQRCodeSessionFailed(errType, errCode) {
          core.qrScanned = false
          // 1/3 = expired; ask for a fresh code immediately.
          if (Number(errType) === 1 && Number(errCode) === 3) {
            try {
              core.login.getQRCodePicture()
              core.logger?.info?.('二维码过期，已自动重新获取')
            } catch {
              /* login service busy */
            }
          }
        },
        onQRCodeLoginSucceed(info) {
          core.resolveLogin(info)
        },
        onLoginFailed(...args) {
          core.logger?.warn?.(`login failed: ${JSON.stringify(args)}`)
        },
      },
      { get: (t, p) => (p in t ? t[p] : () => undefined) },
    )
  }

  waitForLogin() {
    return new Promise((resolve, reject) => {
      this.resolveLogin = resolve
      this.rejectLogin = reject
      const timer = setTimeout(() => reject(new Error('login timed out')), 180_000)
      timer.unref?.()
    })
  }

  buildSessionConfig(info) {
    const guidRaw = this.login.getMachineGuid()
    const guid = `${guidRaw.slice(0, 8)}-${guidRaw.slice(8, 12)}-${guidRaw.slice(12, 16)}-${guidRaw.slice(16, 20)}-${guidRaw.slice(20)}`
    return {
      selfUin: String(info.uin),
      selfUid: String(info.uid),
      desktopPathConfig: { account_path: this.dataDir },
      clientVer: this.version,
      a2: '',
      d2: '',
      d2Key: '',
      machineId: '',
      platform: PLATFORM,
      platVer: os.release(),
      appid: this.appid,
      rdeliveryConfig: {
        appKey: '',
        systemId: 0,
        appId: '',
        logicEnvironment: '',
        platform: PLATFORM,
        language: '',
        sdkVersion: '',
        userId: '',
        appVersion: '',
        osVersion: '',
        bundleId: '',
        serverUrl: '',
        fixedAfterHitKeys: [''],
      },
      defaultFileDownloadPath: path.join(this.dataDir, 'temp'),
      deviceInfo: {
        guid,
        buildVer: this.version,
        localId: 2052,
        devName: os.hostname(),
        devType: '',
        vendorName: '',
        osVer: os.release(),
        vendorOsName: '',
        setMute: false,
        vendorType: 0,
      },
      deviceConfig: '{"appearance":{"isSplitViewMode":true},"msg":{}}',
    }
  }

  async startSession(info) {
    const { wrapper } = this
    let startup = null
    try {
      startup = wrapper.NodeIQQNTStartupSessionWrapper.create()
      this.session = wrapper.NodeIQQNTWrapperSession.getNTWrapperSession('nt_1')
    } catch {
      this.session = wrapper.NodeIQQNTWrapperSession.create()
    }

    const ready = new Promise((resolve) => {
      const listener = new Proxy(
        {
          onOpentelemetryInit(result) {
            if (result?.is_init) resolve(true)
          },
        },
        { get: (t, p) => (p in t ? t[p] : () => undefined) },
      )
      this.session.init(this.buildSessionConfig(info), noopProxy(), noopProxy(), listener)
      if (startup) {
        startup.start()
        resolve(true)
      } else {
        try {
          this.session.startNT(0)
        } catch {
          this.session.startNT()
        }
      }
      setTimeout(() => resolve(false), 15_000).unref?.()
    })
    await ready
    // The session reports ready before every service is usable; getMsgService()
    // can be null or half-built for a few seconds. Poll instead of crashing.
    const msgService = await this.waitForMsgService()
    this.attachMessageListener(msgService)
    this.emit('ready', this.self)
  }

  async waitForMsgService(timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      try {
        const service = this.session?.getMsgService?.()
        if (service && typeof service.addKernelMsgListener === 'function') return service
        last = service
      } catch (error) {
        last = error
      }
      await sleep(500)
    }
    throw new Error(`Msg Service unavailable（等待 30 秒仍未就绪：${last ?? 'null'}）`)
  }

  attachMessageListener(msg = null) {
    msg ??= this.service('msg')
    if (!msg || typeof msg.addKernelMsgListener !== 'function') throw new Error('Msg Service unavailable')
    msg.addKernelMsgListener(
      new Proxy(
        {
          onRecvMsg: (messages) => {
            for (const message of messages ?? []) {
              void this.emitMessage(message)
            }
          },
          onMsgInfoListUpdate: (messages) => {
            for (const message of messages ?? []) {
              const pending = this.pendingSends.get(message.guildId)
              if (pending) {
                this.pendingSends.delete(message.guildId)
                pending.resolve(message.msgId ?? 0)
              } else if (message.msgId && message.peerUid) {
                // Some kernels rewrite guildId but still report the peer; match
                // that instead of leaving the send waiting for its full timeout.
                for (const [id, entry] of this.pendingSends) {
                  if (entry.peerUid && entry.peerUid === message.peerUid) {
                    this.pendingSends.delete(id)
                    entry.resolve(message.msgId)
                    break
                  }
                }
              }
              void this.emitMessage(message)
            }
          },
          onMsgRecall: (...args) => {
            this.emit('event', {
              time: Math.floor(Date.now() / 1000),
              self_id: Number(this.self.uin) || 0,
              post_type: 'notice',
              notice_type: 'group_recall',
              ...(args[0] && typeof args[0] === 'object' ? args[0] : {}),
            })
          },
        },
        { get: (t, p) => (p in t ? t[p] : () => undefined) },
      ),
    )
  }

  async emitMessage(message) {
    try {
      const event = await toOneBotEvent(message, {
        selfId: this.self.uin,
        resolveUin: (uid) => this.resolveUin(uid),
      })
      if (event) this.emit('event', event)
    } catch (error) {
      this.logger?.warn?.(`message conversion failed: ${error?.message ?? error}`)
    }
  }

  async resolveUin(uid) {
    if (!uid) return ''
    const value = String(uid)
    if (/^\d+$/.test(value)) return value
    if (this.uinCache.has(value)) return this.uinCache.get(value)

    const remember = (uin) => {
      const hit = validId(uin)
      if (!hit) return ''
      this.uinCache.set(value, hit)
      return hit
    }

    try {
      const service = this.session?.getUixConvertService?.()
      const result = await invokeValue(service, 'getUin', [[value]])
      const hit = remember(mapValue(result?.uinInfo, value))
      if (hit) return hit
    } catch {
      /* convert service unavailable */
    }
    try {
      const result = await invokeValue(this.service('profile'), 'getUinByUid', ['FriendsServiceImpl', [value]])
      const hit = remember(mapValue(result, value))
      if (hit) return hit
    } catch {
      /* profile service unavailable */
    }
    try {
      const result = await invokeValue(this.service('group'), 'getUinByUids', [[value]])
      const hit = remember(mapValue(result?.uins, value))
      if (hit) return hit
    } catch {
      /* group service unavailable */
    }
    return value
  }

  async toUid(uin) {
    const value = String(uin ?? '')
    if (!value) throw Object.assign(new Error('user_id required'), { code: 1400 })
    if (value.startsWith('u_')) return value
    if (this.uidCache.has(value)) return this.uidCache.get(value)

    const remember = (uid) => {
      const hit = validId(uid)
      if (!hit) return ''
      this.uidCache.set(value, hit)
      return hit
    }

    try {
      const service = this.session?.getUixConvertService?.()
      const result = await invokeValue(service, 'getUid', [[value]])
      const hit = remember(mapValue(result?.uidInfo, value))
      if (hit) return hit
    } catch {
      /* convert service unavailable */
    }
    try {
      const result = await invokeValue(this.service('profile'), 'getUidByUin', ['FriendsServiceImpl', [value]])
      const hit = remember(mapValue(result, value))
      if (hit) return hit
    } catch {
      /* profile service unavailable */
    }
    try {
      const result = await invokeValue(this.service('group'), 'getUidByUins', [[value]])
      const hit = remember(mapValue(result?.uids, value))
      if (hit) return hit
    } catch {
      /* group service unavailable */
    }
    // Private sends need the peer's uid; a QQ number silently goes nowhere.
    try {
      const buddies = await invoke(this.service('buddy'), 'getBuddyList', [], { timeoutMs: 3_000 })
      const list = pickList(buddies, ['buddyList', 'list', 'data'])
      const match = list.find((buddy) => String(buddy.uin ?? buddy.userUin ?? '') === value)
      const hit = remember(match?.uid ?? match?.uidStr)
      if (hit) return hit
    } catch {
      /* no buddy service */
    }
    this.logger?.warn?.(`toUid: 没有解析出 ${value} 的 uid，私聊可能发不出去`)
    return value
  }

  /** Send one message and resolve with its id (kernel assigns it asynchronously). */
  /** The kernel rejects sends whose guildId it did not generate. */
  async generateGuildId(chatType) {
    try {
      const msg = this.service('msg')
      const msf = this.session?.getMSFService?.()
      const serverTime = msf?.getServerTime?.() ?? Math.floor(Date.now() / 1000)
      const id = await invokeValue(msg, 'generateMsgUniqueId', [Number(chatType), serverTime])
      if (typeof id === 'string' && id) {
        this.logger?.info?.(`guildId: ${id}`)
        return id
      }
      this.logger?.warn?.(`guildId: generateMsgUniqueId 返回 ${String(id)}，改用本地 id`)
    } catch {
      /* fall through to a local id */
    }
    return `${Date.now()}${Math.floor(Math.random() * 1000)}`
  }

  async send(peer, elements) {
    const guildId = await this.generateGuildId(peer.chatType)
    this.logger?.info?.(`send -> chatType=${peer.chatType} peer=${peer.peerUid} guildId=${guildId}`)
    const withId = { ...peer, guildId }
    let settle
    let settleError
    const resultPromise = new Promise((resolve, reject) => {
      settle = resolve
      settleError = reject
    })
    this.pendingSends.set(guildId, { resolve: settle, reject: settleError, peerUid: peer.peerUid })
    const timer = setTimeout(() => {
      if (!this.pendingSends.delete(guildId)) return
      // The message may well have been delivered; a missing id must not turn a
      // successful send into an action failure for the caller.
      this.logger?.warn?.(`send: no message id within 6s (peer ${peer.peerUid})`)
      settle(0)
    }, 6_000)
    timer.unref?.()

    let returned
    try {
      returned = this.service('msg').sendMsg('0', withId, elements, new Map())
    } catch (error) {
      this.pendingSends.delete(guildId)
      clearTimeout(timer)
      throw error
    }

    const first = Array.isArray(returned) ? returned[0] : returned
    const direct = first?.msgId ?? first?.messageId
    if (direct) {
      this.pendingSends.delete(guildId)
      clearTimeout(timer)
      settle(direct)
      return resultPromise
    }

    // wrapper.node commonly returns a promise that never settles (NapCat's own
    // code says so). Awaiting it hangs the action until the caller times out, so
    // observe rejection only and let the event/timer resolve the action.
    if (returned && typeof returned.then === 'function') {
      returned.catch((error) => {
        if (!this.pendingSends.delete(guildId)) return
        clearTimeout(timer)
        settleError(error)
      })
    }
    return resultPromise
  }

  async call(action, params = {}) {
    return runAction(this, action, params)
  }

  async close() {
    this.closed = true
    if (this.qrTimer) {
      clearInterval(this.qrTimer)
      this.qrTimer = null
    }
    try {
      this.session?.close?.()
    } catch {
      /* already gone */
    }
    try {
      this.wrapper?.NodeIQQNTWrapperEngine.get()?.destroy?.()
    } catch {
      /* already gone */
    }
    for (const [id, pending] of this.pendingSends) {
      this.pendingSends.delete(id)
      pending.resolve?.(0)
    }
  }
}

export async function openQQCore(options) {
  const core = new QQCore(options)
  await core.open()
  return core
}

export { pickList, sleep }
