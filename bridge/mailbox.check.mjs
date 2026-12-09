#!/usr/bin/env node
/**
 * 信箱自检。
 *
 * 定时任务最快也是按小时跑，没法随时触发，所以这里用假发送器把整条链路跑一遍：
 * 投递 → 认领 → 回件 → 发出 → 归档，外加两条坏路径（坏格式、配额用完）。
 *
 * 跑法：node bridge/mailbox.check.mjs
 */

import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  Mailbox,
  inboxFileName,
  isRetryableSendError,
  normalizeOutboxEntry,
  startOutboxWatcher,
} from './mailbox.mjs'

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : ` — ${detail}`}\n`)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true
    await sleep(50)
  }
  return false
}

const countJson = async (dir) => {
  try {
    return (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.json')).length
  } catch {
    return 0
  }
}

async function main() {
  // 纯函数部分
  check('messageId 里的斜杠不会写出子目录', inboxFileName({ receivedAt: Date.now(), messageId: 'a/b:c d' }).includes('/') === false)
  check('空 messageId 有兜底', inboxFileName({ receivedAt: 0, messageId: '' }).endsWith('-msg.json'))
  check('只有 text 的条目合法', normalizeOutboxEntry({ text: ' hi ' })?.text === 'hi')
  check('空条目被拒绝', normalizeOutboxEntry({}) === null)
  check('数组被拒绝', normalizeOutboxEntry([]) === null)
  check('配额错误算可重试', isRetryableSendError(new Error('本次回复窗口的 10 条已经用完')))
  // 「还没登录」是暂时状态（进程刚起没读回账号，或用户正要扫码），归档掉就等于丢消息。
  check('未登录算可重试', isRetryableSendError(new Error('还没有登录微信，请先扫码')))
  check('普通错误不重试', isRetryableSendError(new Error('文件不存在')) === false)

  // 落盘与投递
  const dir = await mkdtemp(join(tmpdir(), 'convo-mailbox-'))
  const mailbox = new Mailbox({ dir })
  await mailbox.ensure()
  await mailbox.writeConfig({ enabled: true, ownerPeerId: 'wxid_owner' })

  const config = await mailbox.readConfig()
  check('启停配置能读回', config.enabled === true && config.ownerPeerId === 'wxid_owner')

  const stamp = Date.now()
  const first = await mailbox.saveInbound(
    { id: 'a', peerId: 'wxid_owner', text: '今天有什么待办', receivedAt: stamp, messageId: 'm1' },
    inboxFileName({ receivedAt: stamp, messageId: 'm1' })
  )
  const again = await mailbox.saveInbound(
    { id: 'a', peerId: 'wxid_owner', text: '重复投递', receivedAt: stamp, messageId: 'm1' },
    inboxFileName({ receivedAt: stamp, messageId: 'm1' })
  )
  check('第一条投递成功', first.written === true)
  check('重复投递不覆盖', again.written === false)
  const saved = JSON.parse(await readFile(first.path, 'utf8'))
  check('信件内容是第一条的', saved.text === '今天有什么待办')
  check('收件箱里有 1 个 .json，没有残留 .tmp', (await countJson(mailbox.inboxDir)) === 1)

  // 回件 → 发送 → 归档
  const sent = []
  let failWith = null
  const watcher = startOutboxWatcher({
    mailbox,
    send: async (entry) => {
      if (failWith !== null) throw failWith
      sent.push(entry)
    },
    intervalMs: 80,
    retryDelayMs: 400,
  })

  await writeFile(join(mailbox.outboxDir, '001.json'), JSON.stringify({ text: '短回答', peerId: 'wxid_owner' }))
  await writeFile(
    join(mailbox.outboxDir, '002.json'),
    JSON.stringify({ text: '摘要', file: 'C:/tmp/reply.txt', caption: '详细见文件', peerId: 'wxid_owner' })
  )
  await writeFile(join(mailbox.outboxDir, '003.json'), JSON.stringify({ notText: 1 }))
  await writeFile(join(mailbox.outboxDir, '004.json.part'), '{"text":"写到一半')

  const flushed = await waitFor(async () => (await countJson(mailbox.sentDir)) === 2)
  check('两条正常回件已发出并归档', flushed, `sent 目录 ${await countJson(mailbox.sentDir)} 条`)
  check('纯文本条目按文本发', sent.some((entry) => entry.text === '短回答' && entry.file === ''))
  check('带文件的条目保留 file 与 caption', sent.some((entry) => entry.file === 'C:/tmp/reply.txt' && entry.caption === '详细见文件'))
  check('坏格式进 failed', (await countJson(mailbox.failedDir)) === 1)
  check('写到一半的文件不被当成回件', (await countJson(mailbox.outboxDir)) === 0)

  // 配额类失败要留在原地等窗口重开，不能归档
  failWith = new Error('本次回复窗口的 10 条已经用完（已发 10 条）')
  await writeFile(join(mailbox.outboxDir, '005.json'), JSON.stringify({ text: '等窗口', peerId: 'wxid_owner' }))
  await sleep(600)
  check('配额失败不回档，仍留在 outbox', (await countJson(mailbox.outboxDir)) === 1)
  check('配额失败没有落到 failed', (await countJson(mailbox.failedDir)) === 1)
  check('配额失败没有误发', sent.some((entry) => entry.text === '等窗口') === false)

  watcher.stop()
  await rm(dir, { recursive: true, force: true })

  const failed = results.filter((item) => !item.ok)
  process.stdout.write(`\n${results.length - failed.length}/${results.length} 通过\n`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  process.stderr.write(`自检异常：${error instanceof Error ? error.stack : String(error)}\n`)
  process.exit(1)
})
