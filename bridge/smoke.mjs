#!/usr/bin/env node
/**
 * 桥接层联调脚本：把 bridge.mjs 当成子进程拉起来，走真实的 JSON 行协议。
 *
 * 用法：
 *   node bridge/smoke.mjs --text "在线测试" --watch 60
 *   node bridge/smoke.mjs --peer o1234@im.wechat --file "D:/x/y.docx"
 *
 * 它做三件事：
 *   1. 等 ready，打印 status；
 *   2. 依次发一条文本（可选一条文件）；
 *   3. 在 --watch 秒内把收到的 inbound 事件打印出来。
 *
 * 之所以要单独写这个脚本，而不是直接往 bridge.mjs 的 stdin 里手打 JSON：
 * 那边是长轮询，事件是异步推上来的，手打没法确认「有没有真的收到」。
 */

import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const argValue = (name, fallback) => {
  const index = argv.indexOf(name)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
}

const text = argValue('--text', '')
const file = argValue('--file', '')
const peer = argValue('--peer', '')
const watchSeconds = Number(argValue('--watch', '45'))
const logPath = resolve(argValue('--log', join(here, 'smoke.log')))

mkdirSync(dirname(logPath), { recursive: true })
const logFile = createWriteStream(logPath, { flags: 'w' })

function echo(line) {
  process.stdout.write(`${line}\n`)
  logFile.write(`${line}\n`)
}

const child = spawn(process.execPath, [join(here, 'bridge.mjs')], {
  cwd: here,
  stdio: ['pipe', 'pipe', 'pipe'],
})

let nextId = 1
const pending = new Map()

function call(method, params) {
  const id = String(nextId++)
  return new Promise((resolvePromise, reject) => {
    pending.set(id, { resolve: resolvePromise, reject })
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
  })
}

const inbound = []

child.stdout.setEncoding('utf8')
let buffer = ''
child.stdout.on('data', (chunk) => {
  buffer += chunk
  let index = buffer.indexOf('\n')
  while (index >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (line !== '') handleLine(line)
    index = buffer.indexOf('\n')
  }
})

child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  for (const line of chunk.split('\n')) {
    if (line.trim() !== '') echo(`  [stderr] ${line.trim()}`)
  }
})

function handleLine(line) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    echo(`  [raw] ${line}`)
    return
  }
  if (message.event !== undefined) {
    if (message.event === 'inbound') {
      inbound.push(message.data)
      echo(`  [事件] inbound ← ${message.data.peerId}：${JSON.stringify(message.data.text)}`)
      return
    }
    if (message.event === 'status') return
    echo(`  [事件] ${message.event} ${JSON.stringify(message.data)}`)
    return
  }
  const waiter = pending.get(message.id)
  if (waiter === undefined) return
  pending.delete(message.id)
  if (message.ok) waiter.resolve(message.result)
  else waiter.reject(new Error(message.error))
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

async function main() {
  echo(`日志：${logPath}`)
  await sleep(2500) // 等 ready 和第一个 status 落地

  const status = await call('status', {})
  echo(`[status] ${JSON.stringify(status)}`)
  if (!status.loggedIn) {
    echo('未登录，请先扫码（node bridge/bridge.mjs --auto-login）')
    child.stdin.end()
    process.exit(1)
  }

  const target = peer !== '' ? peer : status.userId
  echo(`[发送对象] ${target}`)

  if (text !== '') {
    try {
      const result = await call('send.text', { peerId: target, text })
      echo(`[出站成功] text clientId=${result.clientId} serverId=${result.serverMessageId}`)
    } catch (error) {
      echo(`[出站失败] ${error.message}`)
    }
  }

  if (file !== '') {
    try {
      const result = await call('send.file', { peerId: target, path: file })
      echo(`[出站成功] file kind=${result.kind} clientId=${result.clientId} serverId=${result.serverMessageId}`)
    } catch (error) {
      echo(`[出站失败] ${error.message}`)
    }
  }

  echo(`[等待入站] ${watchSeconds} 秒内给机器人发一条消息…`)
  const deadline = Date.now() + watchSeconds * 1000
  while (Date.now() < deadline) {
    await sleep(500)
    if (inbound.length > 0) break
  }
  if (inbound.length === 0) echo('[入站] 等待超时，没收到消息')
  else echo(`[入站] 共收到 ${inbound.length} 条`)

  const after = await call('status', {})
  echo(`[status] ${JSON.stringify(after)}`)
  await call('shutdown', {})
  logFile.end()
  setTimeout(() => process.exit(inbound.length > 0 ? 0 : 2), 300)
}

main().catch((error) => {
  echo(`[脚本失败] ${error.message}`)
  child.kill()
  process.exit(1)
})
