import { migrateSummary, normalizeSummary } from '@convo/shared';
import type { ConversationRecord, SummaryResult, TaskItem, SummaryIssue } from '@convo/shared';

// 0.3.0：快照升到 v2（新增 tasks）。v1 备份与 v1 localStorage 仍可读取并自动迁移，
// 旧安装包导出的备份文件不会失效。
// 0.5.0：快照升到 v3（摘要结构冻结为 SummaryV1）。读取时统一过 migrate + normalize，
// 老摘要自动补齐 schemaVersion / meta，字段异常就地修正。
const STORAGE_KEY = 'convo-assistant-snapshot-v2';
const LEGACY_STORAGE_KEY = 'convo-assistant-snapshot-v1';
const BACKUP_KIND = 'convo-local-snapshot';
const BACKUP_VERSION = 3;
const SUPPORTED_BACKUP_VERSIONS = [1, 2, 3];

/** 最近一次读取时发现的摘要问题，界面可用来提示「有 N 条摘要被修复」。 */
let lastSummaryIssues: SummaryIssue[] = [];

export function summaryLoadIssues(): SummaryIssue[] {
  return [...lastSummaryIssues];
}

/**
 * 把任意来源的摘要收敛到冻结结构。
 * 单条彻底坏掉（没有 conversationId）时跳过该条，其余字段问题只记录不丢弃。
 */
function sanitizeSummaries(items: unknown[]): SummaryResult[] {
  const out: SummaryResult[] = [];
  const issues: SummaryIssue[] = [];
  for (const item of items) {
    try {
      const result = normalizeSummary(migrateSummary(item));
      out.push(result.summary);
      issues.push(...result.issues);
    } catch {
      issues.push({ path: 'summary', reason: '缺少会话 ID，已跳过该条摘要' });
    }
  }
  lastSummaryIssues = issues;
  return out;
}

export interface Snapshot {
  records: ConversationRecord[];
  summaries: SummaryResult[];
  /** 0.3.0 起随快照持久化；旧版备份没有该字段，读取时补空数组。 */
  tasks?: TaskItem[];
}

export interface BackupFile {
  kind: typeof BACKUP_KIND;
  version: number;
  exportedAt: string;
  app: string;
  snapshot: Snapshot;
}

const fallback: Snapshot = { records: [], summaries: [], tasks: [] };

function hasStorage(): boolean {
  return typeof window !== 'undefined' && Boolean(window.localStorage);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidRecord(value: unknown): value is ConversationRecord {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    Array.isArray(value.segments) &&
    isObject(value.consent)
  );
}

function isValidSummary(value: unknown): value is SummaryResult {
  return (
    isObject(value) &&
    typeof value.conversationId === 'string' &&
    Array.isArray(value.keyPoints) &&
    Array.isArray(value.citations)
  );
}

function isValidTask(value: unknown): value is TaskItem {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    (value.status === 'open' || value.status === 'done' || value.status === 'void') &&
    typeof value.project === 'string' &&
    typeof value.fingerprint === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

export function createBackupPayload(snapshot: Snapshot): string {
  const payload: BackupFile = {
    kind: BACKUP_KIND,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'convo-summary-assistant',
    snapshot: {
      records: snapshot.records,
      summaries: snapshot.summaries,
      tasks: snapshot.tasks ?? []
    }
  };
  return JSON.stringify(payload, null, 2);
}

export function readBackupPayload(text: string): Snapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error('文件格式不是合法 JSON');
  }
  if (!isObject(parsed) || parsed.kind !== BACKUP_KIND ||
      !SUPPORTED_BACKUP_VERSIONS.includes(Number(parsed.version))) {
    throw new Error('这不是当前应用支持的本地数据备份文件');
  }
  const snapshot = parsed.snapshot;
  if (!isObject(snapshot) || !Array.isArray(snapshot.records) || !Array.isArray(snapshot.summaries)) {
    throw new Error('备份文件缺少会话或摘要数据');
  }
  const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
  if (!snapshot.records.every(isValidRecord) || !tasks.every(isValidTask)) {
    throw new Error('备份文件中的会话或任务结构不完整');
  }
  // 摘要逐条修复：结构可修的修，彻底坏的跳过，不让一条坏数据毁掉整个备份。
  return { records: snapshot.records, summaries: sanitizeSummaries(snapshot.summaries), tasks };
}

/** 从 localStorage 读快照；v1 存在而 v2 不存在时自动迁移，不丢数据。 */
function readSnapshot(): Snapshot {
  if (!hasStorage()) return { ...fallback };
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Snapshot;
      return {
        records: Array.isArray(parsed.records) ? parsed.records : [],
        summaries: sanitizeSummaries(Array.isArray(parsed.summaries) ? parsed.summaries : []),
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : []
      };
    } catch {
      // 损坏的 v2 落回 v1 迁移，避免直接清空用户数据。
    }
  }
  const legacy = window.localStorage.getItem(LEGACY_STORAGE_KEY);
  if (legacy) {
    try {
      const parsed = JSON.parse(legacy) as Snapshot;
      const migrated: Snapshot = {
        records: Array.isArray(parsed.records) ? parsed.records : [],
        summaries: sanitizeSummaries(Array.isArray(parsed.summaries) ? parsed.summaries : []),
        tasks: []
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
      return migrated;
    } catch {
      // 两个版本都损坏时返回空快照。
    }
  }
  return { ...fallback };
}

export const storageRepository = {
  load(): Snapshot {
    return readSnapshot();
  },
  save(snapshot: Snapshot): void {
    if (!hasStorage()) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      records: snapshot.records,
      summaries: snapshot.summaries,
      tasks: snapshot.tasks ?? []
    }));
  },
  clear(): void {
    if (!hasStorage()) return;
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  }
};
