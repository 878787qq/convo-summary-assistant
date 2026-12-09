#!/usr/bin/env node
/**
 * Convo Insight 微信桥接层。
 *
 * 这是一个独立 Node 进程，用 stdin/stdout 的 JSON 行协议与桌面端通信：
 *
 *   父进程 → 本进程：{"id":"1","method":"send.text","params":{"text":"..."}}
 *   本进程 → 父进程：{"id":"1","ok":true,"result":{...}}
 *   本进程 → 父进程：{"event":"inbound","data":{...}}      // 主动推送，无 id
 *
 * 不开端口、不绑地址，桌面端只在本地拉起它，所以外部无法连进来。
 *
 * 协议实现来自 `vendor/core`（dsh-wechat 的 packages/core，MIT，见同目录 LICENSE）。
 * 那个包里的 DSH 插件外壳（host.ts 等）依赖 DSH 自己的服务，无法移植，这里只用协议层。
 */

import { createInterface } from 'node:readline'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'
import { homedir } from 'node:os'

import QRCode from 'qrcode'

import { Mailbox, inboxFileName, startOutboxWatcher } from './mailbox.mjs'

import {
  ChannelMonitor,
  QUOTA_PER_TOKEN,
  StateStore,
  conversationKey,
  downloadItemMedia,
  login,
  quotaLedgerFor,
  sendFile,
  sendImage,
  sendText,
  sendVideo,
  uploadFile,
  uploadImage,
  uploadVideo,
} from './vendor/core/lib/index.js'

/** 走图片通道的扩展名；其余按文件通道发。 */
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'])
/** 视频必须走视频通道，走文件通道手机收到的是不可播的下载。 */
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm'])

const argv = process.argv.slice(2)
const argValue = (name, fallback) => {
  const index = argv.indexOf(name)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
}

/** 默认落在 `%APPDATA%\Convo Insight\wechat`，与软件其它数据分开。 */
function defaultStateDir() {
  const appData = process.env.APPDATA
  if (appData) return join(appData, 'Convo Insight', 'wechat')
  return join(homedir(), '.convo-insight', 'wechat')
}

const stateDir = resolve(argValue('--state', defaultStateDir()))
const store = new StateStore(join(stateDir, 'state.json'))
const bridgeFile = join(stateDir, 'bridge.json')
const qrPath = join(stateDir, 'qr.png')

/**
 * 一个 `context_token` 就是一个回复窗口，窗口内最多连发 `QUOTA_PER_TOKEN` 条，
 * 第 11 条会被服务端以 `prepare failed` 拒绝。
 *
 * 计数必须落盘：桌面端、命令行、重启后的新进程共用同一个窗口，谁发了都算数；
 * 不记账的话，被拒的那条会被当成已送达，变成「手机没收到但软件说发了」。
 */
const ledger = quotaLedgerFor(store)

/**
 * core 的 `ChannelState` 在读取时会按白名单重建，自定义字段会被静默丢弃，
 * 所以「发给谁」这类信息单独存一份 bridge.json。
 */
const runtime = {
  account: undefined,
  monitoring: false,
  loggingIn: false,
  lastError: '',
  abort: new AbortController(),
  mailboxWatcher: undefined,
}

const emit = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}
const log = (message) => {
  process.stderr.write(`[wechat-bridge] ${message}\n`)
}
const describe = (error) => (error instanceof Error ? error.message : String(error))

/**
 * 文件信箱：把消息转给没有常驻进程的执行器（WorkBuddy 定时任务）。
 * 默认落在状态目录的上一级，和 `wechat/` 平级。
 */
const mailbox = new Mailbox({
  dir: resolve(argValue('--mailbox', join(dirname(stateDir), 'mailbox'))),
  log,
})

async function readBridge() {
  try {
    return JSON.parse(await readFile(bridgeFile, 'utf8'))
  } catch {
    return {}
  }
}

async function writeBridge(patch) {
  await mkdir(stateDir, { recursive: true })
  const next = { ...(await readBridge()), ...patch }
  await writeFile(bridgeFile, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  return next
}

/** 已存账号按保存时间取最新的一个。 */
async function loadAccount() {
  const state = await store.read()
  const accounts = Object.values(state.accounts)
  if (accounts.length === 0) return undefined
  return accounts.sort((a, b) => String(b.savedAt ?? '').localeCompare(String(a.savedAt ?? '')))[0]
}

async function status() {
  const bridge = await readBridge()
  const mail = await mailbox.readConfig()
  return {
    loggedIn: runtime.account !== undefined,
    accountId: runtime.account?.accountId ?? '',
    userId: runtime.account?.userId ?? '',
    peerId: bridge.peerId ?? '',
    lastInboundAt: bridge.lastInboundAt ?? 0,
    monitoring: runtime.monitoring,
    loggingIn: runtime.loggingIn,
    lastError: runtime.lastError,
    // 当前窗口还剩几条；窗口变了（换了 context_token）就自动回到满额。
    quota: await quotaSnapshot(runtime.account, bridge),
    mailbox: {
      enabled: mail.enabled,
      ownerPeerId: mail.ownerPeerId,
      dir: mailbox.dir,
      pending: await mailbox.countPending(),
    },
    stateDir,
    qrPath,
  }
}

/** 当前回复窗口的剩余额度；没开窗口时按满额显示。 */
async function quotaSnapshot(account, bridge) {
  if (account === undefined || !bridge.peerId) return { used: 0, remaining: QUOTA_PER_TOKEN }
  const conversationId = conversationKey(account.accountId, bridge.peerId)
  const state = await store.read()
  const token = state.contextTokens[account.accountId]?.[conversationId]
  const stored = state.quota?.[conversationId]
  const used = stored !== undefined && token !== undefined && stored.token === token ? stored.used : 0
  return { used, remaining: Math.max(0, QUOTA_PER_TOKEN - used) }
}

async function emitStatus() {
  emit({ event: 'status', data: await status() })
}

/**
 * 入站附件落盘目录。与 `outbox/files`（执行器写的正文）分开，避免归档时混在一起。
 */
const INBOUND_FILES = join(mailbox.dir, 'files', 'inbound')

/**
 * 按文件头判真实图片格式。
 *
 * 微信给的文件名一律是 `image-<时间>.jpg`，但内容可能是 PNG（截图、表情）。
 * 扩展名错了会让下游按错格式解码，看到的是坏图或黑块。
 */
function sniffExt(data, fallbackName, kind) {
  const b = data
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return '.png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return '.gif'
  if (b.length >= 12 && b.slice(0, 4).toString('ascii') === 'RIFF') return '.webp'
  const named = extname(fallbackName ?? '')
  if (named) return named
  return kind === 'image' ? '.jpg' : '.bin'
}

/**
 * 把这条消息里的图片、文件从腾讯 CDN 下载并解密，落到本地。
 *
 * 为什么非得在桥接层做：媒体是加密后放在 CDN 上的，只有这里握着账号令牌和 AES 密钥。
 * 执行器那边只有 JSON，永远拿不到图——以前这里只记了个 `mediaCount`，
 * 等于告诉执行器「有 1 张图」却不给它图，它当然只能回「我看不到图片」。
 *
 * 单张失败不影响整条消息：文字照常投递，失败原因一起交出去，执行器能说明白。
 */
async function saveInboundMedia(message, baseName) {
  const items = message.media ?? []
  if (items.length === 0) return []
  await mkdir(INBOUND_FILES, { recursive: true })
  const saved = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    try {
      const got = await downloadItemMedia({ item })
      if (got === undefined) {
        saved.push({ index, error: '消息里没有可下载的媒体引用' })
        continue
      }
      const ext = sniffExt(got.data, got.fileName, got.kind)
      const name = `${baseName}-${index + 1}${ext}`
      const target = join(INBOUND_FILES, name)
      const temp = `${target}.tmp`
      await writeFile(temp, got.data)
      await rename(temp, target)
      saved.push({ path: target, kind: got.kind, name: got.fileName ?? name, bytes: got.data.length })
      log(`已收下入站媒体：${name}（${got.kind}，${got.data.length} 字节）`)
    } catch (error) {
      const reason = describe(error)
      saved.push({ index, error: reason })
      log(`入站媒体下载失败（第 ${index + 1} 个）：${reason}`)
    }
  }
  return saved
}

/**
 * 把一条入站消息落成信件，交给外部执行器。
 *
 * 未启用时返回 false，调用方继续走原来的本地只读遥控，行为完全不变。
 * 启用后只认「主人」一个人：这个号是个人助手，任何陌生人都能下命令是说不通的。
 */
async function relayToMailbox(message) {
  const config = await mailbox.readConfig()
  if (config.enabled !== true) return false

  const text = String(message.text ?? '').trim()
  // 只发了一张图、没有文字，也是要办的事。以前这里直接把纯媒体消息丢掉，
  // 表现就是「手机发了图，电脑这边什么都没有」。
  const hasMedia = (message.media?.length ?? 0) > 0
  if (text === '' && !hasMedia) return false

  let owner = config.ownerPeerId
  if (owner === '') {
    // 第一次收到消息的人就是主人。启动时会先用上次的会话对象预填，正常不会走到这里。
    owner = message.peerId
    await mailbox.writeConfig({ ownerPeerId: owner })
    log(`信箱认领主人：${owner}`)
  }
  if (message.peerId !== owner) {
    log(`已忽略非主人消息：${message.peerId}`)
    return false
  }

  const fileName = inboxFileName({ receivedAt: message.receivedAt, messageId: message.messageId })
  // 先把图下载下来，再写信封：执行器看到 files 里是真实存在的路径，才可能真的读图。
  const files = await saveInboundMedia(message, fileName.replace(/\.json$/, ''))
  const entry = {
    id: fileName.replace(/\.json$/, ''),
    peerId: message.peerId,
    conversationId: message.conversationId,
    text,
    // 一张都没下下来时留空数组，执行器据此判断「有图但没取到」，不至于当成纯文字。
    files,
    mediaCount: message.media?.length ?? 0,
    messageId: message.messageId ?? '',
    receivedAt: message.receivedAt,
    createdAt: new Date().toISOString(),
  }
  const result = await mailbox.saveInbound(entry, fileName)
  log(result.written ? `已投递信箱：${fileName}` : `信箱里已有这一封：${fileName}`)
  return true
}

/** 执行器写完回件后由轮询器调用；配额与错误翻译都走原来的发送函数。 */
async function relaySend(entry) {
  if (entry.file !== '') {
    return sendFileNow({ peerId: entry.peerId, path: entry.file, text: entry.caption })
  }
  return sendTextNow({ peerId: entry.peerId, text: entry.text })
}

/**
 * 收消息。contextToken 要回写进 core 的状态，主动推送时才能落进同一个会话。
 */
async function handleInbound(message) {
  await writeBridge({ peerId: message.peerId, lastInboundAt: message.receivedAt })
  await store.update((state) => {
    const perAccount = (state.contextTokens[message.accountId] ??= {})
    if (message.contextToken !== undefined) {
      perAccount[message.conversationId] = message.contextToken
    }
  })
  let relayed = false
  try {
    relayed = await relayToMailbox(message)
  } catch (error) {
    // 写信箱失败不能连累入站本身：界面上的「最近收到消息」还得更新。
    log(`投递信箱失败：${describe(error)}`)
  }
  emit({
    event: 'inbound',
    data: {
      peerId: message.peerId,
      conversationId: message.conversationId,
      text: message.text,
      mediaCount: message.media?.length ?? 0,
      messageId: message.messageId ?? '',
      receivedAt: message.receivedAt,
      // 交给执行器的那条，界面就不要再自动回一遍，否则手机上会收到两个答案。
      mailbox: relayed,
    },
  })
}

async function startMonitor(account) {
  if (runtime.monitoring) return
  const state = await store.read()
  const monitor = new ChannelMonitor({
    account,
    initialSyncBuf: state.syncBufs[account.accountId] ?? '',
    onMessage: handleInbound,
    onSyncBuf: async (buf) => {
      await store.update((next) => {
        next.syncBufs[account.accountId] = buf
      })
    },
    onError: (error) => {
      runtime.lastError = describe(error)
      log(`轮询出错（会自动重试）：${runtime.lastError}`)
      void emitStatus()
    },
    onStop: (reason, detail) => {
      runtime.monitoring = false
      log(`通道停止：${reason}${detail === undefined ? '' : ` — ${detail}`}`)
      if (reason === 'stale-token') {
        // 令牌过期只可能是重新扫码这一条路，留着旧账号会让下次启动继续用坏令牌。
        runtime.account = undefined
        runtime.lastError = '登录已过期，请重新扫码'
        // 必须走 forgetAccount：直接 update 删账号会被写入守卫当成「误抹」拒绝，
        // 而且拒绝前缓存已经改过，后续 loadAccount() 会报「还没有登录」。
        void store.forgetAccount(account.accountId).catch((error) => {
          log(`清理过期账号失败：${describe(error)}`)
        })
      }
      void emitStatus()
    },
    botAgent: 'convo-insight',
  })
  runtime.monitoring = true
  void emitStatus()
  monitor.run(runtime.abort.signal).catch((error) => {
    runtime.monitoring = false
    runtime.lastError = describe(error)
    log(`通道异常退出：${runtime.lastError}`)
    void emitStatus()
  })
}

async function startLogin(force) {
  if (runtime.loggingIn) return { started: false, reason: '正在登录中' }
  if (!force) {
    const existing = await loadAccount()
    if (existing) {
      runtime.account = existing
      await startMonitor(existing)
      return { started: false, reason: '已登录，无需重新扫码' }
    }
  }
  runtime.loggingIn = true
  runtime.lastError = ''
  void emitStatus()
  void runLogin()
  return { started: true }
}

async function runLogin() {
  try {
    const state = await store.read()
    // 带上已有令牌：不带的话服务端会当成新客户端，把手机上已绑定的那个顶掉。
    const existingTokens = Object.values(state.accounts)
      .map((account) => account.token)
      .filter((token) => typeof token === 'string' && token !== '')

    for await (const event of login({ existingTokens, reuseExisting: 'adopt' })) {
      switch (event.kind) {
        case 'qr': {
          await mkdir(stateDir, { recursive: true })
          await QRCode.toFile(qrPath, event.qrUrl, { width: 480, margin: 1 })
          emit({ event: 'qr', data: { url: event.qrUrl, pngPath: qrPath, refreshed: event.refreshed } })
          break
        }
        case 'scanned':
          emit({ event: 'login', data: { state: 'scanned' } })
          break
        case 'expired':
          emit({ event: 'login', data: { state: 'expired', refreshCount: event.refreshCount } })
          break
        case 'redirected':
          log(`轮询主机切换到 ${event.host}`)
          break
        case 'verifycode-required':
          log('服务端要求配对验证码，手机上通常只需点确认；若失败请重新扫码')
          emit({ event: 'login', data: { state: 'verifycode-required' } })
          break
        case 'already-bound':
          emit({ event: 'login', data: { state: 'already-bound' } })
          break
        case 'confirmed': {
          runtime.account = event.account
          await store.update((next) => {
            next.accounts[event.account.accountId] = event.account
          })
          emit({ event: 'login', data: { state: 'confirmed', accountId: event.account.accountId } })
          await startMonitor(event.account)
          return
        }
        case 'failed':
          throw new Error(event.reason)
        default:
          break
      }
    }
    throw new Error('登录流程结束但没有拿到账号')
  } catch (error) {
    runtime.lastError = describe(error)
    emit({ event: 'login', data: { state: 'failed', reason: runtime.lastError } })
  } finally {
    runtime.loggingIn = false
    void emitStatus()
  }
}

async function resolveAccount() {
  if (runtime.account !== undefined) return runtime.account
  const account = await loadAccount()
  if (account === undefined) throw new Error('还没有登录微信，请先扫码')
  runtime.account = account
  return account
}

/** 优先用显式指定，其次用最近一次收到的会话。 */
async function resolvePeer(explicit) {
  if (typeof explicit === 'string' && explicit !== '') return explicit
  const bridge = await readBridge()
  if (typeof bridge.peerId === 'string' && bridge.peerId !== '') return bridge.peerId
  throw new Error('还没有可发送的对象：请先在微信里给机器人发一条消息')
}

async function contextTokenFor(account, peerId) {
  const state = await store.read()
  const key = conversationKey(account.accountId, peerId)
  return state.contextTokens[account.accountId]?.[key]
}

const conversationOf = (account, peerId) => conversationKey(account.accountId, peerId)

/**
 * 发之前先算窗口还剩几条。
 *
 * 直接发到第 11 条才被拒，用户看到的是一句服务端原文；先算一次就能把
 * 「配额用完」和「网络/会话问题」分开，给出真正能解决的那句话。
 */
async function reserveWindow(account, peerId, token, needed) {
  const conversationId = conversationOf(account, peerId)
  if (token === undefined) {
    // 窗口还没开：让调用方拿到明确的下一步，而不是等一次必然失败的请求。
    throw new Error('回复窗口还没打开：请先在微信里给机器人发一条消息。')
  }
  const stored = (await store.read()).quota?.[conversationId]
  const used = stored !== undefined && stored.token === token ? stored.used : 0
  if (used + needed > QUOTA_PER_TOKEN) {
    throw new Error(
      `本次回复窗口的 ${QUOTA_PER_TOKEN} 条已经用完（已发 ${used} 条，这条还需要 ${needed} 条）。` +
        '请在微信里随便回我一句，我再接着发。',
    )
  }
  return conversationId
}

/** 发成功之后才记账：发失败的那条没让服务端看到，不该占额度。 */
async function commitWindow(account, peerId, token, count) {
  const conversationId = conversationOf(account, peerId)
  let charge
  for (let index = 0; index < count; index += 1) {
    charge = await ledger.charge(conversationId, token)
  }
  const used = charge?.used ?? 0
  return { used, remaining: Math.max(0, QUOTA_PER_TOKEN - used), warn: charge?.warn ?? false }
}

/**
 * 发送失败最常见的原因是「回复窗口已关闭」：窗口由用户的一条消息打开，
 * 所以报错必须翻译成可执行的建议，否则用户只会看到一串错误码。
 */
function translateSendError(error) {
  const text = describe(error)
  if (/-\s?14|stale|token/i.test(text)) {
    return `发送被拒绝：会话已过期。请在微信里给机器人发一条消息，再重试。原始信息：${text}`
  }
  return `发送失败：${text}`
}

async function sendTextNow(params) {
  const text = String(params.text ?? '').trim()
  if (text === '') throw new Error('不能发送空消息')
  const account = await resolveAccount()
  const to = await resolvePeer(params.peerId)
  const contextToken = await contextTokenFor(account, to)
  await reserveWindow(account, to, contextToken, 1)
  try {
    const result = await sendText({ account, to, text, contextToken })
    const quota = await commitWindow(account, to, contextToken, 1)
    return { clientId: result.clientId, serverMessageId: result.serverMessageId ?? '', quota }
  } catch (error) {
    throw new Error(translateSendError(error))
  }
}

async function sendFileNow(params) {
  const account = await resolveAccount()
  const to = await resolvePeer(params.peerId)
  const path = resolve(String(params.path ?? ''))
  const caption = String(params.text ?? '').trim()
  const contextToken = await contextTokenFor(account, to)
  const ext = extname(path).toLowerCase()
  // 说明文字是单独一条消息，所以带 caption 的文件要占两个槽位。
  const needed = caption === '' ? 1 : 2
  await reserveWindow(account, to, contextToken, needed)

  try {
    // 说明文字先单独发一条，与官方客户端一致；文件本身不带 caption 字段。
    if (caption !== '') {
      await sendText({ account, to, text: caption, contextToken })
    }
    if (IMAGE_EXT.has(ext)) {
      const uploaded = await uploadImage({ account, toUserId: to, path })
      const result = await sendImage({ account, to, uploaded, contextToken })
      return {
        kind: 'image',
        clientId: result.clientId,
        serverMessageId: result.serverMessageId ?? '',
        quota: await commitWindow(account, to, contextToken, needed),
      }
    }
    if (VIDEO_EXT.has(ext)) {
      const uploaded = await uploadVideo({ account, toUserId: to, path })
      const result = await sendVideo({ account, to, uploaded, contextToken })
      return {
        kind: 'video',
        clientId: result.clientId,
        serverMessageId: result.serverMessageId ?? '',
        quota: await commitWindow(account, to, contextToken, needed),
      }
    }
    const uploaded = await uploadFile({ account, toUserId: to, path })
    const result = await sendFile({ account, to, uploaded, contextToken })
    return {
      kind: 'file',
      clientId: result.clientId,
      serverMessageId: result.serverMessageId ?? '',
      quota: await commitWindow(account, to, contextToken, needed),
    }
  } catch (error) {
    throw new Error(translateSendError(error))
  }
}

async function logout() {
  const account = runtime.account ?? (await loadAccount())
  runtime.abort.abort()
  runtime.monitoring = false
  runtime.account = undefined
  if (account !== undefined) {
    // 同 onStop：删账号是「声明过的删除」，只有 forgetAccount 能通过写入守卫。
    await store.forgetAccount(account.accountId)
  }
  await writeBridge({ peerId: '' })
  void emitStatus()
  return { loggedOut: true }
}

const methods = {
  status: () => status(),
  'login.start': (params) => startLogin(params?.force === true),
  'login.logout': () => logout(),
  'send.text': (params) => sendTextNow(params),
  'send.file': (params) => sendFileNow(params),
  shutdown: async () => {
    runtime.abort.abort()
    runtime.mailboxWatcher?.stop()
    setTimeout(() => process.exit(0), 150).unref()
    return { ok: true }
  },
}

async function handleLine(line) {
  const trimmed = line.trim()
  if (trimmed === '') return
  let request
  try {
    request = JSON.parse(trimmed)
  } catch {
    log('收到无法解析的指令，已忽略')
    return
  }
  const handler = methods[request.method]
  if (handler === undefined) {
    emit({ id: request.id, ok: false, error: `未知方法：${String(request.method)}` })
    return
  }
  try {
    const result = await handler(request.params ?? {})
    emit({ id: request.id, ok: true, result: result ?? null })
  } catch (error) {
    emit({ id: request.id, ok: false, error: describe(error) })
  }
}

async function main() {
  await mkdir(stateDir, { recursive: true })
  log(`状态目录：${stateDir}`)

  const mailConfig = await mailbox.ensure()
  // 以前用过本地遥控的话 bridge.json 里已经有「发给谁」，沿用它当主人，
  // 免得启用后变成「第一条消息是谁发的，谁就是主人」。
  if (mailConfig.ownerPeerId === '') {
    const bridge = await readBridge()
    if (typeof bridge.peerId === 'string' && bridge.peerId !== '') {
      await mailbox.writeConfig({ ownerPeerId: bridge.peerId })
      log(`信箱主人沿用上次会话对象：${bridge.peerId}`)
    }
  }
  if (mailConfig.enabled) {
    runtime.mailboxWatcher = startOutboxWatcher({ mailbox, send: relaySend, log })
    log(`信箱已启用，回件目录：${mailbox.outboxDir}`)
  }

  const account = await loadAccount()
  if (account !== undefined) {
    runtime.account = account
    void startMonitor(account)
  } else if (argv.includes('--auto-login')) {
    // 桌面端第一次打开时把二维码直接摆出来，不用再点一次「开始扫码」。
    void startLogin(false)
  }

  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })
  reader.on('line', (line) => {
    void handleLine(line)
  })
  // 父进程退出会关闭 stdin，此时必须一并收掉长轮询，否则会留下孤儿进程。
  reader.on('close', () => {
    runtime.abort.abort()
    process.exit(0)
  })

  emit({ event: 'ready', data: await status() })
}

main().catch((error) => {
  log(`启动失败：${describe(error)}`)
  process.exit(1)
})
