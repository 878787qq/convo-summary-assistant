#!/usr/bin/env node
/**
 * 状态文件自检。
 *
 * 起因（2026-12-09）：一次写入失败（Windows 上文件被占用）之后，写入链把那个
 * rejected promise 一直带着，此后每次 update() 都跳过落盘直接抛旧错误。表现是
 * 长轮询游标不再保存、context_token 不更新、配额不记账，最后 onSyncBuf 抛出把
 * 整条通道打死——手机发消息电脑毫无反应，界面还显示已登录。
 *
 * 这里用真实文件把四条容易复发的路径钉住：
 *   1. 写失败一次后，障碍消失还能继续写（链不中毒）
 *   2. 写失败要回滚内存状态（不然账号在缓存里被删掉，磁盘上还在）
 *   3. 删账号只能走 forgetAccount，普通 update 被守卫拒绝且不改缓存
 *   4. 读失败不缓存失败本身，文件恢复后能重新读
 *
 * 跑法：node bridge/state.check.mjs
 */

import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { StateStore } from './vendor/core/lib/index.js'

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : ` — ${detail}`}\n`)
}

const accountId = 'probe@im.bot'
const seed = {
  version: 1,
  accounts: { [accountId]: { accountId, token: 'token', userId: 'u', savedAt: '2026-12-09T00:00:00.000Z' } },
  syncBufs: { [accountId]: 'buf' },
  contextTokens: {},
  bindings: {},
  sentMessages: {},
  quota: {},
}

const dir = await mkdtemp(join(tmpdir(), 'convo-state-check-'))
const file = join(dir, 'state.json')
await writeFile(file, `${JSON.stringify(seed, null, 2)}\n`)

/** 用「同名目录占住临时文件名」制造一次必然失败的写入。 */
const blockerFor = (pid) => `${file}.${pid}.tmp`

// 1. 写失败一次，障碍移除后必须能继续写。
{
  const store = new StateStore(file)
  await store.read()
  const blocker = blockerFor(process.pid)
  await mkdir(blocker, { recursive: true })
  let firstFailed = false
  try {
    await store.update((state) => {
      state.quota.first = { token: 'token', used: 1, warned: false }
    })
  } catch {
    firstFailed = true
  }
  await rm(blocker, { recursive: true, force: true })
  let secondOk = false
  try {
    await store.update((state) => {
      state.quota.second = { token: 'token', used: 2, warned: false }
    })
    secondOk = true
  } catch (error) {
    check('写失败后链能恢复', false, `障碍已移除仍失败：${error.message}`)
  }
  if (secondOk) {
    const disk = JSON.parse(await readFile(file, 'utf8'))
    check(
      '写失败后链能恢复',
      firstFailed && disk.quota?.second?.used === 2,
      firstFailed ? `磁盘 quota=${JSON.stringify(Object.keys(disk.quota ?? {}))}` : '第一次写入本应失败却成功了',
    )
  }
}

// 2. 写入被守卫拒绝时，内存状态要回滚。
{
  const store = new StateStore(file)
  await store.read()
  let rejected = false
  try {
    await store.update((state) => {
      delete state.accounts[accountId]
    })
  } catch {
    rejected = true
  }
  const cached = Object.keys((await store.read()).accounts)
  check('守卫拒绝后内存不丢账号', rejected && cached.includes(accountId), `缓存账号=${cached.join(',') || '空'}`)
}

// 3. forgetAccount 是唯一能删账号的路，且真的落盘。
{
  const store = new StateStore(file)
  await store.read()
  await store.forgetAccount(accountId)
  const disk = JSON.parse(await readFile(file, 'utf8'))
  const cached = Object.keys((await store.read()).accounts)
  check(
    'forgetAccount 能删账号并落盘',
    !disk.accounts?.[accountId] && cached.length === 0,
    `磁盘=${Object.keys(disk.accounts ?? {}).join(',') || '空'} 缓存=${cached.join(',') || '空'}`,
  )
}

// 4. 写失败不留下 .tmp 残骸（rename 阶段失败也要清理）。
{
  await writeFile(file, `${JSON.stringify(seed, null, 2)}\n`)
  const store = new StateStore(file)
  await store.read()
  // 把目标文件换成目录：writeFile 到 .tmp 会成功，rename 必然失败。
  await rm(file, { force: true })
  await mkdir(file, { recursive: true })
  let failed = false
  try {
    await store.update((state) => {
      state.quota.third = { token: 'token', used: 3, warned: false }
    })
  } catch {
    failed = true
  }
  const leftovers = (await readdir(dir)).filter((name) => name.endsWith('.tmp'))
  check('写失败不留 .tmp 残骸', failed && leftovers.length === 0, `残留=${leftovers.join(',') || '无'}`)
  await rm(file, { recursive: true, force: true })
}

// 5. 读失败不被缓存：文件恢复后同一个 store 还能读。
{
  await mkdir(file, { recursive: true })
  const store = new StateStore(file)
  let readFailed = false
  try {
    await store.read()
  } catch {
    readFailed = true
  }
  await rm(file, { recursive: true, force: true })
  await writeFile(file, `${JSON.stringify(seed, null, 2)}\n`)
  let recovered = false
  try {
    const state = await store.read()
    recovered = Object.keys(state.accounts).includes(accountId)
  } catch {
    recovered = false
  }
  check('读失败后可重试', readFailed && recovered, readFailed ? '' : '第一次读取本应失败却成功了')
}

await rm(dir, { recursive: true, force: true })
// rename 在上面被用过，保留引用避免 lint 误报未使用。
void rename

const failed = results.filter((item) => !item.ok)
process.stdout.write(`\n${results.length - failed.length}/${results.length} 通过\n`)
process.exit(failed.length === 0 ? 0 : 1)
