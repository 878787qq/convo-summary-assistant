import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { StateStore } from '../../bridge/vendor/core/lib/state.js'

/**
 * The incident these guard against: a single unreadable read of `state.json`
 * produced an empty state, the next quota write persisted it, and the saved bot
 * credentials were gone — forcing a re-scan.
 */

let dir: string
let file: string

const ACCOUNT_ID = 'acct-under-test@im.bot'

function stateWithAccount(): string {
  return `${JSON.stringify(
    {
      version: 1,
      accounts: { [ACCOUNT_ID]: { accountId: ACCOUNT_ID, userId: 'user@im.wechat', token: 'tok', savedAt: '2026-12-04T00:00:00Z' } },
      syncBufs: { [ACCOUNT_ID]: 'cursor' },
      contextTokens: {},
      bindings: {},
      sentMessages: {}
    },
    null,
    2,
  )}\n`
}

async function readAccounts(): Promise<Record<string, unknown>> {
  const parsed = JSON.parse(await readFile(file, 'utf-8')) as { accounts?: Record<string, unknown> }
  return parsed.accounts ?? {}
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'state-guard-'))
  file = join(dir, 'state.json')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('StateStore load', () => {
  it('treats a missing file as first run and allows the first write', async () => {
    const store = new StateStore(file)
    const state = await store.read()
    expect(Object.keys(state.accounts)).toHaveLength(0)

    await store.update((next) => {
      next.quota = {}
    })
    expect(await readAccounts()).toEqual({})
  })

  it('keeps the stored account across a write', async () => {
    await writeFile(file, stateWithAccount(), 'utf-8')
    const store = new StateStore(file)
    await store.update((next) => {
      next.quota = {}
    })
    expect(Object.keys(await readAccounts())).toEqual([ACCOUNT_ID])
  })

  it('raises instead of returning an empty state when the file cannot be read', async () => {
    // A directory at the state path makes readFile fail with a non-ENOENT error,
    // standing in for the sharing violations Windows raises.
    await mkdir(file, { recursive: true })
    const store = new StateStore(file)
    await expect(store.read()).rejects.toThrow(/读取 .* 失败/)
  })

  it('moves an unparsable file aside instead of overwriting it', async () => {
    await writeFile(file, '{ this is not json', 'utf-8')
    const store = new StateStore(file)
    const state = await store.read()
    expect(Object.keys(state.accounts)).toHaveLength(0)

    const quarantined = (await readdir(dir)).filter((name) => name.includes('.corrupt-'))
    expect(quarantined).toHaveLength(1)
    expect(await readFile(join(dir, quarantined[0]!), 'utf-8')).toBe('{ this is not json')
  })
})

describe('StateStore write guard', () => {
  it('refuses a write that would erase an account', async () => {
    await writeFile(file, stateWithAccount(), 'utf-8')
    const store = new StateStore(file)
    await store.read()

    await expect(
      store.update((next) => {
        delete next.accounts[ACCOUNT_ID]
      }),
    ).rejects.toThrow(/会抹掉账号/)
    expect(Object.keys(await readAccounts())).toEqual([ACCOUNT_ID])
  })

  it('still allows a deliberate forget', async () => {
    await writeFile(file, stateWithAccount(), 'utf-8')
    const store = new StateStore(file)
    await store.forgetAccount(ACCOUNT_ID)
    expect(await readAccounts()).toEqual({})
  })
})
