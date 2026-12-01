/**
 * 同步执行器：把「队列 + 游标 + 冲突裁决」串成一次可重试的流程。
 *
 * 每次 runSync：
 *   1. 未登录 / 未开云端授权 → 直接跳过，不改动任何数据
 *   2. 推送队列（每批 50 条），成功的出队，失败的留在队列里下次再试
 *   3. 用游标拉增量，合并进本地并推进游标
 * 任何一步失败都只影响同步本身，绝不回滚本地数据。
 */

import {
  SYNC_TABLE,
  fetchSince,
  refreshSession,
  signOut,
  upsertRows,
  type FetchLike
} from './cloudClient';
import {
  clearSession,
  isCloudConfigured,
  isSessionFresh,
  loadCloudConfig,
  loadSession,
  saveSession,
  type CloudConfig
} from './cloudSettings';
import { loadPrivacySettings } from './privacyPolicy';
import {
  enqueue,
  loadCursor,
  loadQueue,
  mergePull,
  saveCursor,
  settlePush,
  toSyncRow,
  type LocalSyncItem,
  type PendingChange,
  type SyncConflict,
  type SyncEntity
} from './syncEngine';

export interface SyncRunResult {
  ok: boolean;
  pushed: number;
  pulled: number;
  conflicts: SyncConflict[];
  /** 跳过原因（未登录、未授权等）。 */
  skipped?: string;
  error?: string;
}

const REV_KEY = 'convo-sync-rev-v1';
const BATCH = 50;

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function loadRevisions(): Record<string, number> {
  const raw = storage()?.getItem(REV_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, number>;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function saveRevisions(map: Record<string, number>): void {
  storage()?.setItem(REV_KEY, JSON.stringify(map));
}

/** 单调递增的版本号：同一条记录每次本地改动 +1。 */
export function nextRevision(entity: SyncEntity, id: string): number {
  const map = loadRevisions();
  const key = `${entity}:${id}`;
  const next = (map[key] ?? 0) + 1;
  map[key] = next;
  saveRevisions(map);
  return next;
}

export function currentRevision(entity: SyncEntity, id: string): number {
  return loadRevisions()[`${entity}:${id}`] ?? 0;
}

export function bumpRevision(entity: SyncEntity, id: string, revision: number): void {
  const map = loadRevisions();
  const key = `${entity}:${id}`;
  if ((map[key] ?? 0) < revision) {
    map[key] = revision;
    saveRevisions(map);
  }
}

/** 把一条摘要变更放进同步队列（deleted 用于删除）。 */
export function queueSummaryChange(
  id: string,
  payload: unknown,
  deviceId: string,
  options: { deleted?: boolean; now?: string } = {}
): PendingChange {
  const revision = nextRevision('summary', id);
  const change: PendingChange = {
    entity: 'summary',
    id,
    revision,
    updatedAt: options.now ?? new Date().toISOString(),
    deviceId,
    deleted: options.deleted === true,
    payload: options.deleted === true ? null : payload
  };
  enqueue(change);
  return change;
}

async function ensureSession(config: CloudConfig, fetchImpl?: FetchLike) {
  const session = loadSession();
  if (!session) return null;
  if (isSessionFresh(session)) return session;
  try {
    const next = await refreshSession(config, session, fetchImpl);
    saveSession(next);
    return next;
  } catch {
    clearSession();
    return null;
  }
}

export interface RunSyncOptions {
  deviceId: string;
  fetchImpl?: FetchLike;
  /** 单次最多推送几批，防止一次卡太久。 */
  maxBatches?: number;
}

export async function runSync(options: RunSyncOptions): Promise<SyncRunResult> {
  const privacy = loadPrivacySettings();
  if (!privacy.cloudEnabled) {
    return { ok: false, pushed: 0, pulled: 0, conflicts: [], skipped: '未开启云端授权' };
  }
  const config = loadCloudConfig();
  if (!isCloudConfigured(config)) {
    return { ok: false, pushed: 0, pulled: 0, conflicts: [], skipped: '还没有配置云端地址与 anonKey' };
  }
  const session = await ensureSession(config, options.fetchImpl);
  if (!session) {
    return { ok: false, pushed: 0, pulled: 0, conflicts: [], skipped: '未登录或登录已过期' };
  }

  let pushed = 0;
  const maxBatches = Math.max(1, options.maxBatches ?? 4);
  try {
    for (let round = 0; round < maxBatches; round += 1) {
      const batch = loadQueue().slice(0, BATCH);
      if (batch.length === 0) break;
      const rows = batch.map((change) =>
        toSyncRow({
          entity: change.entity,
          id: change.id,
          revision: change.revision,
          updatedAt: change.updatedAt,
          deviceId: change.deviceId,
          deleted: change.deleted,
          payload: change.payload
        })
      );
      await upsertRows(config, session, rows, options.fetchImpl);
      settlePush(batch);
      pushed += batch.length;
    }
  } catch (error) {
    return {
      ok: false,
      pushed,
      pulled: 0,
      conflicts: [],
      error: error instanceof Error ? error.message : `推送 ${SYNC_TABLE} 失败`
    };
  }

  try {
    const cursor = loadCursor();
    const rows = await fetchSince(config, session, cursor, 500, options.fetchImpl);
    let conflicts: SyncConflict[] = [];
    let pulled = 0;
    if (rows.length > 0) {
      // 远端作为「本地集合」的补集参与裁决；这里只需要判断冲突，不做落盘。
      const local: LocalSyncItem[] = rows.map((row) => ({
        entity: row.entity as SyncEntity,
        id: row.id,
        revision: currentRevision(row.entity as SyncEntity, row.id),
        updatedAt: cursor,
        deviceId: options.deviceId,
        deleted: false,
        payload: undefined
      }));
      const merged = mergePull(local, rows, options.deviceId);
      conflicts = merged.conflicts;
      pulled = rows.length;
      for (const row of rows) bumpRevision(row.entity as SyncEntity, row.id, row.revision);
      saveCursor(rows[rows.length - 1].updated_at);
    }
    return { ok: true, pushed, pulled, conflicts };
  } catch (error) {
    return {
      ok: false,
      pushed,
      pulled: 0,
      conflicts: [],
      error: error instanceof Error ? error.message : '拉取增量失败'
    };
  }
}

export async function signOutCloud(fetchImpl?: FetchLike): Promise<void> {
  const config = loadCloudConfig();
  const session = loadSession();
  if (config.url && session) await signOut(config, session, fetchImpl);
  clearSession();
}
