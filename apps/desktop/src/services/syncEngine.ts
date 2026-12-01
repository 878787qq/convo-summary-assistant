/**
 * 增量同步：本地改动进队列 → 批量推送 → 用游标拉取增量 → 逐条裁决冲突。
 *
 * 为什么是「队列 + 游标」而不是整体覆盖：
 * - 队列只传脏数据，几十条摘要的改动不会重传整个快照；
 * - 游标记服务端时间，断线重连后只补拉漏掉的部分；
 * - 每条记录带 revision，冲突能判定是谁先谁后，而不是盲目覆盖。
 *
 * 冲突策略（确定性，不依赖本地时钟准确）：
 * 1. 删除（墓碑）优先：只要一方删除且时间不早于另一方，直接删；
 * 2. revision 大的一方赢；
 * 3. revision 相同但内容不同 → 比 updated_at，仍相同则按 device_id 字典序（小者赢），
 *    并把落败版本记入冲突列表供用户查看，不静默丢弃。
 */

import type { SyncRow } from './cloudClient';

export type SyncEntity = 'summary' | 'record' | 'task';

export interface LocalSyncItem {
  entity: SyncEntity;
  id: string;
  revision: number;
  updatedAt: string;
  deviceId: string;
  deleted: boolean;
  payload: unknown;
}

/** 队列里的一条待推送改动（payload 为 null 表示删除）。 */
export interface PendingChange {
  entity: SyncEntity;
  id: string;
  revision: number;
  updatedAt: string;
  deviceId: string;
  deleted: boolean;
  payload: unknown;
}

export interface SyncConflict {
  entity: SyncEntity;
  id: string;
  winner: 'local' | 'remote';
  reason: string;
  local: LocalSyncItem;
  remote: SyncRow;
}

export interface MergeResult {
  items: LocalSyncItem[];
  conflicts: SyncConflict[];
  applied: number;
}

const QUEUE_KEY = 'convo-sync-queue-v1';
const CURSOR_KEY = 'convo-sync-cursor-v1';
const MAX_QUEUE = 2000;

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/* --------------------------------- 队列 --------------------------------- */

export function loadQueue(): PendingChange[] {
  const raw = storage()?.getItem(QUEUE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as PendingChange[]) : [];
  } catch {
    return [];
  }
}

function saveQueue(queue: PendingChange[]): void {
  storage()?.setItem(QUEUE_KEY, JSON.stringify(queue.slice(-MAX_QUEUE)));
}

/**
 * 入队。同一实体同一条只保留最新版本：
 * 反复改同一条摘要不会堆积几十个历史版本。
 */
export function enqueue(change: PendingChange): PendingChange[] {
  const queue = loadQueue().filter(
    (item) => !(item.entity === change.entity && item.id === change.id)
  );
  queue.push(change);
  saveQueue(queue);
  return queue;
}

export function enqueueMany(changes: PendingChange[]): PendingChange[] {
  let queue = loadQueue();
  for (const change of changes) {
    queue = queue.filter((item) => !(item.entity === change.entity && item.id === change.id));
    queue.push(change);
  }
  saveQueue(queue);
  return queue;
}

export function markSynced(entity: SyncEntity, id: string, revision: number): PendingChange[] {
  // 只移除版本号不高于已推送版本的条目，期间的新改动保留。
  const queue = loadQueue().filter(
    (item) => !(item.entity === entity && item.id === id && item.revision <= revision)
  );
  saveQueue(queue);
  return queue;
}

export function clearQueue(): void {
  storage()?.removeItem(QUEUE_KEY);
}

export function queueSize(): number {
  return loadQueue().length;
}

/* --------------------------------- 游标 --------------------------------- */

export function loadCursor(): string {
  return storage()?.getItem(CURSOR_KEY) ?? '1970-01-01T00:00:00.000Z';
}

export function saveCursor(iso: string): void {
  storage()?.setItem(CURSOR_KEY, iso);
}

/* ------------------------------- 冲突裁决 ------------------------------- */

function timeOf(iso: string): number {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : 0;
}

function samePayload(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export interface Decision {
  winner: 'local' | 'remote';
  conflict: boolean;
  reason: string;
}

/**
 * 单条裁决。纯函数，便于把规则写死并测试。
 */
export function decideConflict(local: LocalSyncItem, remote: SyncRow): Decision {
  if (samePayload(local.payload, remote.payload) && local.deleted === remote.deleted) {
    return { winner: 'local', conflict: false, reason: '内容一致' };
  }

  // 删除优先，但晚于删除的新改动可以「复活」
  if (local.deleted && !remote.deleted) {
    return timeOf(local.updatedAt) >= timeOf(remote.updated_at)
      ? { winner: 'local', conflict: false, reason: '本机已删除' }
      : { winner: 'remote', conflict: true, reason: '对端在删除后有更新' };
  }
  if (!local.deleted && remote.deleted) {
    return timeOf(remote.updated_at) >= timeOf(local.updatedAt)
      ? { winner: 'remote', conflict: false, reason: '对端已删除' }
      : { winner: 'local', conflict: true, reason: '本机在删除后有更新' };
  }

  if (remote.revision !== local.revision) {
    return remote.revision > local.revision
      ? { winner: 'remote', conflict: false, reason: `对端版本更新（${remote.revision} > ${local.revision}）` }
      : { winner: 'local', conflict: false, reason: `本机版本更新（${local.revision} > ${remote.revision}）` };
  }

  const localTime = timeOf(local.updatedAt);
  const remoteTime = timeOf(remote.updated_at);
  if (localTime !== remoteTime) {
    return remoteTime > localTime
      ? { winner: 'remote', conflict: true, reason: '版本号相同但内容不同，取更新时间较晚的一方' }
      : { winner: 'local', conflict: true, reason: '版本号相同但内容不同，本机更新时间较晚' };
  }

  // 时间也完全一致：用设备 ID 兜底，保证所有设备算出同一个结果。
  const winner = remote.device_id < local.deviceId ? 'remote' : 'local';
  return { winner, conflict: true, reason: '版本与时间都相同，按设备 ID 字典序裁决' };
}

/**
 * 把拉回来的远端行合并进本地集合。
 * 返回新的集合与冲突清单；同一条记录多处冲突只会出现一次。
 */
export function mergePull(local: LocalSyncItem[], remote: SyncRow[], deviceId: string): MergeResult {
  const byKey = new Map(local.map((item) => [`${item.entity}:${item.id}`, item]));
  const conflicts: SyncConflict[] = [];
  let applied = 0;

  for (const row of remote) {
    const key = `${row.entity}:${row.id}`;
    const current = byKey.get(key);
    if (!current) {
      byKey.set(key, {
        entity: row.entity as SyncEntity,
        id: row.id,
        revision: row.revision,
        updatedAt: row.updated_at,
        deviceId: row.device_id,
        deleted: row.deleted,
        payload: row.payload
      });
      applied += 1;
      continue;
    }
    if (row.device_id === deviceId && row.revision <= current.revision) continue;

    const decision = decideConflict(current, row);
    if (decision.winner === 'remote') {
      byKey.set(key, {
        entity: row.entity as SyncEntity,
        id: row.id,
        revision: row.revision,
        updatedAt: row.updated_at,
        deviceId: row.device_id,
        deleted: row.deleted,
        payload: row.payload
      });
      applied += 1;
    }
    if (decision.conflict) {
      conflicts.push({
        entity: row.entity as SyncEntity,
        id: row.id,
        winner: decision.winner,
        reason: decision.reason,
        local: current,
        remote: row
      });
    }
  }

  return { items: [...byKey.values()], conflicts, applied };
}

export function toSyncRow(item: LocalSyncItem): SyncRow {
  return {
    entity: item.entity,
    id: item.id,
    device_id: item.deviceId,
    revision: item.revision,
    updated_at: item.updatedAt,
    deleted: item.deleted,
    payload: item.payload
  };
}

/** 推送成功后，把队列里这批（含更旧版本）清掉，并返回剩余数量。 */
export function settlePush(batch: PendingChange[]): number {
  let queue = loadQueue();
  for (const change of batch) {
    queue = queue.filter(
      (item) => !(item.entity === change.entity && item.id === change.id && item.revision <= change.revision)
    );
  }
  saveQueue(queue);
  return queue.length;
}
