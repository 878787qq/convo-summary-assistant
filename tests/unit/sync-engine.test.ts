import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decideConflict,
  enqueue,
  enqueueMany,
  loadQueue,
  markSynced,
  clearQueue,
  queueSize,
  mergePull,
  settlePush,
  type LocalSyncItem,
  type PendingChange
} from '../../apps/desktop/src/services/syncEngine';
import { nextRevision, currentRevision, bumpRevision, runSync } from '../../apps/desktop/src/services/syncRunner';
import type { SyncRow } from '../../apps/desktop/src/services/cloudClient';

function installStorage() {
  const map = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => map.set(key, value),
      removeItem: (key: string) => map.delete(key),
      clear: () => map.clear()
    }
  };
  return map;
}

function item(patch: Partial<LocalSyncItem> = {}): LocalSyncItem {
  return {
    entity: 'summary',
    id: 's1',
    revision: 3,
    updatedAt: '2026-12-01T10:00:00.000Z',
    deviceId: 'devA',
    deleted: false,
    payload: { brief: '本地版' },
    ...patch
  };
}

function row(patch: Partial<SyncRow> = {}): SyncRow {
  return {
    entity: 'summary',
    id: 's1',
    device_id: 'devB',
    revision: 3,
    updated_at: '2026-12-01T10:00:00.000Z',
    deleted: false,
    payload: { brief: '远端版' },
    ...patch
  };
}

function change(patch: Partial<PendingChange> = {}): PendingChange {
  return {
    entity: 'summary',
    id: 's1',
    revision: 1,
    updatedAt: '2026-12-01T10:00:00.000Z',
    deviceId: 'devA',
    deleted: false,
    payload: { brief: 'x' },
    ...patch
  };
}

beforeEach(() => {
  installStorage();
  clearQueue();
});

describe('同步队列', () => {
  it('同一条记录重复入队只保留最新版本', () => {
    enqueue(change({ revision: 1 }));
    enqueue(change({ revision: 2, payload: { brief: '第二版' } }));
    const queue = loadQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].revision).toBe(2);
  });

  it('不同记录互不影响', () => {
    enqueue(change({ id: 's1' }));
    enqueue(change({ id: 's2' }));
    expect(queueSize()).toBe(2);
  });

  it('推送成功后清掉已推版本，但保留期间的新改动', () => {
    enqueue(change({ revision: 1 }));
    const batch = loadQueue();
    enqueue(change({ revision: 2, payload: { brief: '推送期间又改了' } }));
    settlePush(batch);
    const queue = loadQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].revision).toBe(2);
  });

  it('markSynced 不会误删更高版本', () => {
    enqueue(change({ revision: 5 }));
    markSynced('summary', 's1', 3);
    expect(queueSize()).toBe(1);
    markSynced('summary', 's1', 5);
    expect(queueSize()).toBe(0);
  });

  it('批量入队同样去重', () => {
    enqueueMany([change({ revision: 1 }), change({ revision: 4, payload: { brief: 'new' } })]);
    expect(loadQueue()).toHaveLength(1);
    expect(loadQueue()[0].revision).toBe(4);
  });
});

describe('冲突裁决', () => {
  it('内容一致不算冲突', () => {
    expect(decideConflict(item({ payload: { a: 1 } }), row({ payload: { a: 1 } }))).toMatchObject({
      winner: 'local',
      conflict: false
    });
  });

  it('版本号大的赢，不算冲突', () => {
    const decision = decideConflict(item({ revision: 2 }), row({ revision: 5 }));
    expect(decision.winner).toBe('remote');
    expect(decision.conflict).toBe(false);
  });

  it('本机删除且不早于远端 → 保持删除', () => {
    const decision = decideConflict(
      item({ deleted: true, updatedAt: '2026-12-02T00:00:00.000Z' }),
      row({ updated_at: '2026-12-01T00:00:00.000Z' })
    );
    expect(decision.winner).toBe('local');
    expect(decision.conflict).toBe(false);
  });

  it('远端删除比本机更新 → 跟随删除', () => {
    const decision = decideConflict(
      item({ updatedAt: '2026-12-01T00:00:00.000Z' }),
      row({ deleted: true, updated_at: '2026-12-03T00:00:00.000Z' })
    );
    expect(decision.winner).toBe('remote');
  });

  it('删除后又改过 → 本机复活并记冲突', () => {
    const decision = decideConflict(
      item({ updatedAt: '2026-12-05T00:00:00.000Z' }),
      row({ deleted: true, updated_at: '2026-12-04T00:00:00.000Z' })
    );
    expect(decision.winner).toBe('local');
    expect(decision.conflict).toBe(true);
  });

  it('版本相同内容不同 → 取更新时间晚的一方并记冲突', () => {
    const decision = decideConflict(
      item({ updatedAt: '2026-12-01T09:00:00.000Z' }),
      row({ updated_at: '2026-12-01T11:00:00.000Z' })
    );
    expect(decision.winner).toBe('remote');
    expect(decision.conflict).toBe(true);
  });

  it('版本与时间都相同 → 结果确定（按设备 ID），不会两边各留一份', () => {
    const a = decideConflict(item({ deviceId: 'devA' }), row({ device_id: 'devB' }));
    const b = decideConflict(item({ deviceId: 'devA' }), row({ device_id: 'devB' }));
    expect(a.winner).toBe(b.winner);
    expect(a.winner).toBe('local');
  });
});

describe('mergePull', () => {
  it('本地没有的记录直接落库', () => {
    const result = mergePull([], [row()], 'devA');
    expect(result.applied).toBe(1);
    expect(result.items[0].payload).toEqual({ brief: '远端版' });
  });

  it('远端更新时覆盖本地并计一次应用', () => {
    const result = mergePull([item({ revision: 1 })], [row({ revision: 4 })], 'devA');
    expect(result.applied).toBe(1);
    expect(result.items[0].revision).toBe(4);
  });

  it('本机更旧但内容不同 → 覆盖并记冲突', () => {
    const result = mergePull(
      [item({ revision: 3, updatedAt: '2026-12-01T09:00:00.000Z' })],
      [row({ revision: 3, updated_at: '2026-12-01T11:00:00.000Z' })],
      'devA'
    );
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].winner).toBe('remote');
  });

  it('自己的回显不会重复应用', () => {
    const result = mergePull([item({ revision: 5, deviceId: 'devA' })], [row({ device_id: 'devA', revision: 5 })], 'devA');
    expect(result.applied).toBe(0);
    expect(result.conflicts).toHaveLength(0);
  });
});

describe('版本号与同步执行', () => {
  it('版本号单调递增且可被远端抬高', () => {
    expect(nextRevision('summary', 's1')).toBe(1);
    expect(nextRevision('summary', 's1')).toBe(2);
    bumpRevision('summary', 's1', 10);
    expect(currentRevision('summary', 's1')).toBe(10);
    bumpRevision('summary', 's1', 4);
    expect(currentRevision('summary', 's1')).toBe(10);
  });

  it('未开启云端授权时直接跳过，不发任何请求', async () => {
    const fetchImpl = vi.fn();
    const result = await runSync({ deviceId: 'devA', fetchImpl: fetchImpl as never });
    expect(result.skipped).toContain('云端授权');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('授权但未配置云端地址时跳过', async () => {
    const store = installStorage();
    store.set('convo-privacy-settings-v1', JSON.stringify({ cloudEnabled: true, redaction: 'contact' }));
    const fetchImpl = vi.fn();
    const result = await runSync({ deviceId: 'devA', fetchImpl: fetchImpl as never });
    expect(result.skipped).toContain('云端地址');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
