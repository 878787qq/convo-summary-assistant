/**
 * 模型用量台账。每次真实调用记一条，用于「本月用了多少」与预算判断。
 *
 * 只记 token 数与模型名，不记任何对话内容。
 */

export type UsagePurpose = 'summary' | 'qa' | 'test' | 'other';

export interface UsageEntry {
  at: string;
  kind: 'local' | 'cloud';
  model: string;
  purpose: UsagePurpose;
  promptTokens: number;
  completionTokens: number;
}

export interface UsageSummary {
  /** YYYY-MM */
  month: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

const USAGE_KEY = 'convo-model-usage-v1';
const MAX_ENTRIES = 2000;

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadUsage(): UsageEntry[] {
  const store = storage();
  if (!store) return [];
  const raw = store.getItem(USAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is UsageEntry => {
      if (typeof item !== 'object' || item === null) return false;
      const entry = item as UsageEntry;
      return typeof entry.at === 'string' && typeof entry.model === 'string';
    });
  } catch {
    return [];
  }
}

export function appendUsage(entry: UsageEntry): UsageEntry[] {
  const next = [...loadUsage(), entry].slice(-MAX_ENTRIES);
  storage()?.setItem(USAGE_KEY, JSON.stringify(next));
  return next;
}

export function clearUsage(): void {
  storage()?.removeItem(USAGE_KEY);
}

export function monthKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** 按月汇总；不传 month 时统计当前月。 */
export function summarizeUsage(entries: UsageEntry[], nowIso = new Date().toISOString(), month = monthKey(nowIso)): UsageSummary {
  const scoped = entries.filter((entry) => monthKey(entry.at) === month);
  return {
    month,
    calls: scoped.length,
    promptTokens: scoped.reduce((total, entry) => total + (entry.promptTokens || 0), 0),
    completionTokens: scoped.reduce((total, entry) => total + (entry.completionTokens || 0), 0),
    totalTokens: scoped.reduce((total, entry) => total + (entry.promptTokens || 0) + (entry.completionTokens || 0), 0)
  };
}

/** 粗略估算 token：中文约 1 字 0.7 token，英文约 4 字符 1 token，取偏保守的 1 字 1 token。 */
export function estimateTokens(text: string): number {
  if (text === '') return 0;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const rest = text.length - cjk;
  return Math.ceil(cjk * 1.05 + rest / 3.6);
}
