/**
 * 摘要数据结构（冻结版 v1）
 *
 * 这一层是所有下游的契约：模型输出、规则摘要、本地持久化、云端同步、导出报告
 * 都必须先过 `normalizeSummary`，保证落库的数据形状永远一致。
 *
 * 约束（改动前先读）：
 * 1. 字段只增不改不删；语义变化必须升 SUMMARY_SCHEMA_VERSION 并在 migrate 里补迁移。
 * 2. 模型返回的是「不可信输入」，长度、数量、类型、时间格式一律在这里收敛。
 * 3. 这里不依赖任何运行环境（无 window / 无 tauri），可在单测与 Worker 里直接跑。
 */

export const SUMMARY_SCHEMA_VERSION = 1;

/** 各字段的硬上限。超出的内容截断而不是丢弃整条摘要。 */
export const SUMMARY_LIMITS = {
  brief: 400,
  keyPoints: 20,
  keyPointLength: 200,
  decisions: 12,
  decisionLength: 160,
  todos: 30,
  amounts: 30,
  commitments: 20,
  commitmentsLength: 160,
  citations: 40,
  quoteLength: 200,
  mediaHighlights: 40
} as const;

/* ------------------------------ 基础条目类型 ------------------------------ */

export type AttachmentKind = 'image' | 'sticker' | 'voice' | 'video' | 'file' | 'other';

/** 摘要中的媒体引用：指向原文片段，点击可回到时间轴。 */
export interface MediaHighlight {
  segmentId: string;
  attachmentId: string;
  fileName: string;
  kind: AttachmentKind;
  label: string;
}

export interface MediaSummary {
  total: number;
  exported: number;
  available: number;
  missing: number;
  failed: number;
  byKind: Record<string, number>;
}

export interface TodoItem {
  text: string;
  dueAt?: string;
  owner?: string;
  segmentId?: string;
}

export interface AmountItem {
  value: number;
  currency?: string;
  note?: string;
  context: string;
  segmentId?: string;
}

export interface CommitmentItem {
  text: string;
  owner?: string;
  dueAt?: string;
  segmentId?: string;
}

export interface Citation {
  segmentId: string;
  quote: string;
}

/* --------------------------------- 元数据 -------------------------------- */

export type SummarySource = 'rule' | 'local-model' | 'cloud-model' | 'imported';

/** 生成摘要时的运行信息，用于排查「同一份对话为什么两次摘要不同」。 */
export interface SummaryMeta {
  source: SummarySource;
  /** 模型名；规则摘要为 'rule-based'。 */
  model: string;
  /** 提示词版本，与 SUMMARY_PROMPT_VERSION 对应。 */
  promptVersion: number;
  /** 参与生成的原文总字数（脱敏后）。 */
  inputChars: number;
  promptTokens?: number;
  completionTokens?: number;
  durationMs: number;
  /** 原文超出上下文预算被截断过。 */
  truncated: boolean;
  /** 原文内容指纹，用来判断摘要是否已过期。 */
  contentFingerprint: string;
}

/* --------------------------------- 主体 --------------------------------- */

export interface SummaryV1 {
  schemaVersion: typeof SUMMARY_SCHEMA_VERSION;
  conversationId: string;
  brief: string;
  keyPoints: string[];
  decisions: string[];
  todos: TodoItem[];
  amounts: AmountItem[];
  commitments: CommitmentItem[];
  citations: Citation[];
  generatedAt: string;
  promptVersion: number;
  mediaHighlights?: MediaHighlight[];
  mediaSummary?: MediaSummary;
  /** 与 keyPoints 同索引；占位符按出现顺序对应，索引必须严格对齐。 */
  keyPointMedia?: MediaHighlight[][];
  meta?: SummaryMeta;
}

/** 兼容旧名字：0.4.0 及以前的代码称 SummaryResult，现在指向冻结结构。 */
export type SummaryResult = SummaryV1;

export interface SummaryIssue {  /** 出问题的字段路径，例如 `todos[2].dueAt`。 */
  path: string;
  reason: string;
}

export interface NormalizeResult {
  summary: SummaryV1;
  issues: SummaryIssue[];
}

/* -------------------------------- 小工具 -------------------------------- */

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function clamp(value: string, limit: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

/** 绝对日期才接受；模型常写「明天」「下周三」，这类一律丢弃而不是猜。 */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?/;

function asIsoDate(value: unknown): string | undefined {
  const text = asString(value).trim();
  if (!ISO_DATE.test(text)) return undefined;
  const parsed = Date.parse(text.replace(' ', 'T'));
  if (Number.isNaN(parsed)) return undefined;
  return text.includes('T') || text.includes(' ') ? text : text;
}

function asIsoTimestamp(value: unknown, fallback: string): string {
  const text = asString(value).trim();
  if (text !== '' && !Number.isNaN(Date.parse(text))) return new Date(text).toISOString();
  return fallback;
}

function uniqueStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function numbersOnly(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  return items.map((item) => clamp(asString(item), SUMMARY_LIMITS.keyPointLength)).filter(Boolean);
}

/* ------------------------------ 规范化入口 ------------------------------ */

export interface NormalizeOptions {
  /** 已知的原文片段 ID；提供时会剔除指向不存在的引用。 */
  segmentIds?: Set<string>;
  /** 外部强制覆盖会话 ID（同步拉下来的数据以本地为准）。 */
  conversationId?: string;
  /** 缺失 generatedAt 时使用，默认当前时间。 */
  now?: string;
}

/**
 * 把任意来源的摘要收敛成 SummaryV1。
 *
 * - 结构性错误（没有 conversationId）直接抛错，绝不落库半条数据；
 * - 字段级问题记进 issues 并就地修复，保证界面永远能渲染；
 * - `segmentIds` 存在时，指向不存在片段的引用会被删掉（避免点击崩）。
 */
export function normalizeSummary(raw: unknown, options: NormalizeOptions = {}): NormalizeResult {
  if (!isObject(raw)) throw new Error('摘要不是对象');
  const conversationId = options.conversationId ?? asString(raw.conversationId).trim();
  if (conversationId === '') throw new Error('摘要缺少 conversationId');

  const issues: SummaryIssue[] = [];
  const now = options.now ?? new Date().toISOString();
  const known = options.segmentIds;
  const keepSegment = (id: unknown): string | undefined => {
    const text = asString(id).trim();
    if (text === '') return undefined;
    if (known && !known.has(text)) return undefined;
    return text;
  };

  const citationList: Citation[] = [];
  for (const [index, item] of (Array.isArray(raw.citations) ? raw.citations : []).entries()) {
    if (!isObject(item)) {
      issues.push({ path: `citations[${index}]`, reason: '不是对象' });
      continue;
    }
    const segmentId = keepSegment(item.segmentId);
    if (!segmentId) {
      issues.push({ path: `citations[${index}].segmentId`, reason: '指向不存在的片段' });
      continue;
    }
    const quote = clamp(asString(item.quote), SUMMARY_LIMITS.quoteLength);
    if (quote === '') {
      issues.push({ path: `citations[${index}].quote`, reason: '引用内容为空' });
      continue;
    }
    citationList.push({ segmentId, quote });
  }

  const todos: TodoItem[] = [];
  for (const [index, item] of (Array.isArray(raw.todos) ? raw.todos : []).entries()) {
    // 兼容旧数据：todos 曾是纯字符串数组。
    const source = typeof item === 'string' ? { text: item } : item;
    if (!isObject(source)) {
      issues.push({ path: `todos[${index}]`, reason: '不是对象' });
      continue;
    }
    const text = clamp(asString(source.text), SUMMARY_LIMITS.keyPointLength);
    if (text === '') {
      issues.push({ path: `todos[${index}].text`, reason: '内容为空' });
      continue;
    }
    const item_: TodoItem = { text };
    const dueAt = asIsoDate(source.dueAt);
    if (dueAt) item_.dueAt = dueAt;
    else if (asString(source.dueAt).trim() !== '') {
      issues.push({ path: `todos[${index}].dueAt`, reason: '不是绝对日期，已丢弃' });
    }
    const owner = clamp(asString(source.owner), 40);
    if (owner) item_.owner = owner;
    const segmentId = keepSegment(source.segmentId);
    if (segmentId) item_.segmentId = segmentId;
    todos.push(item_);
  }

  const amounts: AmountItem[] = [];
  for (const [index, item] of (Array.isArray(raw.amounts) ? raw.amounts : []).entries()) {
    if (!isObject(item)) {
      issues.push({ path: `amounts[${index}]`, reason: '不是对象' });
      continue;
    }
    const value = typeof item.value === 'number' ? item.value : Number(asString(item.value));
    if (!Number.isFinite(value)) {
      issues.push({ path: `amounts[${index}].value`, reason: '不是数字' });
      continue;
    }
    const context = clamp(asString(item.context), SUMMARY_LIMITS.keyPointLength);
    if (context === '') {
      issues.push({ path: `amounts[${index}].context`, reason: '缺少上下文' });
      continue;
    }
    const entry: AmountItem = { value, context };
    const currency = clamp(asString(item.currency), 8);
    if (currency) entry.currency = currency;
    const note = clamp(asString(item.note), 80);
    if (note) entry.note = note;
    const segmentId = keepSegment(item.segmentId);
    if (segmentId) entry.segmentId = segmentId;
    amounts.push(entry);
  }

  const commitments: CommitmentItem[] = [];
  for (const [index, item] of (Array.isArray(raw.commitments) ? raw.commitments : []).entries()) {
    const source = typeof item === 'string' ? { text: item } : item;
    if (!isObject(source)) {
      issues.push({ path: `commitments[${index}]`, reason: '不是对象' });
      continue;
    }
    const text = clamp(asString(source.text), SUMMARY_LIMITS.commitmentsLength);
    if (text === '') continue;
    const entry: CommitmentItem = { text };
    const owner = clamp(asString(source.owner), 40);
    if (owner) entry.owner = owner;
    const dueAt = asIsoDate(source.dueAt);
    if (dueAt) entry.dueAt = dueAt;
    const segmentId = keepSegment(source.segmentId);
    if (segmentId) entry.segmentId = segmentId;
    commitments.push(entry);
  }

  const mediaHighlights: MediaHighlight[] = [];
  for (const [index, item] of (Array.isArray(raw.mediaHighlights) ? raw.mediaHighlights : []).entries()) {
    if (!isObject(item)) continue;
    const segmentId = keepSegment(item.segmentId);
    const attachmentId = clamp(asString(item.attachmentId), 200);
    if (!segmentId || attachmentId === '') {
      issues.push({ path: `mediaHighlights[${index}]`, reason: '引用不完整' });
      continue;
    }
    mediaHighlights.push({
      segmentId,
      attachmentId,
      fileName: clamp(asString(item.fileName), 200),
      kind: (['image', 'sticker', 'voice', 'video', 'file'].includes(asString(item.kind))
        ? asString(item.kind)
        : 'other') as AttachmentKind,
      label: clamp(asString(item.label), 40)
    });
  }

  const keyPoints = uniqueStrings(numbersOnly(raw.keyPoints)).slice(0, SUMMARY_LIMITS.keyPoints);

  // keyPointMedia 必须与 keyPoints 同长，否则界面按下标取附件会错位。
  let keyPointMedia: MediaHighlight[][] | undefined;
  if (Array.isArray(raw.keyPointMedia)) {
    const source = raw.keyPointMedia as unknown[];
    // 短了补空数组、长了截断，保证下标严格对应。
    const aligned: MediaHighlight[][] = keyPoints.map((_, index) => {
      const entry = source[index];
      if (!Array.isArray(entry)) return [];
      return entry.filter((ref) => isObject(ref) && Boolean(keepSegment(ref.segmentId))) as unknown as MediaHighlight[];
    });
    if (source.length !== keyPoints.length) {
      issues.push({ path: 'keyPointMedia', reason: '与 keyPoints 长度不一致，已按要点数对齐' });
    }
    keyPointMedia = aligned;
  }

  const mediaSummary = isObject(raw.mediaSummary)
    ? {
        total: Number(asString(raw.mediaSummary.total)) || 0,
        exported: Number(asString(raw.mediaSummary.exported)) || 0,
        available: Number(asString(raw.mediaSummary.available)) || 0,
        missing: Number(asString(raw.mediaSummary.missing)) || 0,
        failed: Number(asString(raw.mediaSummary.failed)) || 0,
        byKind: isObject(raw.mediaSummary.byKind)
          ? Object.fromEntries(
              Object.entries(raw.mediaSummary.byKind as Record<string, unknown>).map(([key, value]) => [
                key,
                Number(asString(value)) || 0
              ])
            )
          : {}
      }
    : undefined;

  const meta = isObject(raw.meta) ? normalizeMeta(raw.meta, issues) : undefined;

  const summary: SummaryV1 = {
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    conversationId,
    brief: clamp(asString(raw.brief), SUMMARY_LIMITS.brief),
    keyPoints,
    decisions: uniqueStrings(numbersOnly(raw.decisions)).slice(0, SUMMARY_LIMITS.decisions),
    todos: todos.slice(0, SUMMARY_LIMITS.todos),
    amounts: amounts.slice(0, SUMMARY_LIMITS.amounts),
    commitments: commitments.slice(0, SUMMARY_LIMITS.commitments),
    citations: citationList.slice(0, SUMMARY_LIMITS.citations),
    generatedAt: asIsoTimestamp(raw.generatedAt, now),
    promptVersion: Number(asString(raw.promptVersion)) || 0
  };
  if (summary.brief === '') issues.push({ path: 'brief', reason: '摘要为空' });
  if (mediaHighlights.length > 0) summary.mediaHighlights = mediaHighlights.slice(0, SUMMARY_LIMITS.mediaHighlights);
  if (mediaSummary) summary.mediaSummary = mediaSummary;
  if (keyPointMedia) summary.keyPointMedia = keyPointMedia;
  if (meta) summary.meta = meta;

  return { summary, issues };
}

function normalizeMeta(raw: Record<string, unknown>, issues: SummaryIssue[]): SummaryMeta {
  const allowed: SummarySource[] = ['rule', 'local-model', 'cloud-model', 'imported'];
  const source = asString(raw.source) as SummarySource;
  if (!allowed.includes(source)) issues.push({ path: 'meta.source', reason: `未知来源 ${source || '(空)'}` });
  return {
    source: allowed.includes(source) ? source : 'imported',
    model: clamp(asString(raw.model), 80) || 'unknown',
    promptVersion: Number(asString(raw.promptVersion)) || 0,
    inputChars: Number(asString(raw.inputChars)) || 0,
    promptTokens: Number(asString(raw.promptTokens)) || undefined,
    completionTokens: Number(asString(raw.completionTokens)) || undefined,
    durationMs: Number(asString(raw.durationMs)) || 0,
    truncated: raw.truncated === true,
    contentFingerprint: clamp(asString(raw.contentFingerprint), 40)
  };
}

/* -------------------------------- 迁移 -------------------------------- */

/**
 * 把任意历史版本的摘要升级到当前结构。
 * v0（0.4.0 及更早）= 没有 schemaVersion 的裸对象，字段与 v1 基本一致，
 * 主要差异是 todos 可能是纯字符串、时间可能是「明天」这类相对说法。
 */
export function migrateSummary(raw: unknown): unknown {
  if (!isObject(raw)) return raw;
  const version = Number(raw.schemaVersion);
  if (version === SUMMARY_SCHEMA_VERSION) return raw;
  if (Number.isNaN(version) || version < SUMMARY_SCHEMA_VERSION) {
    return { ...raw, schemaVersion: SUMMARY_SCHEMA_VERSION };
  }
  // 更高版本：不认识的字段保留，交给 normalize 过滤，避免直接丢数据。
  return raw;
}

/* ------------------------------ 指纹与序列化 ---------------------------- */

export function simpleHash(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 原文内容指纹：片段 ID + 文本长度 + 条数，足够判断「原文变了没有」。 */
export function fingerprintSegments(segments: Array<{ id: string; text: string }>): string {
  const basis = segments.map((segment) => `${segment.id}:${segment.text.length}`).join('|');
  return `${segments.length}-${simpleHash(basis)}`;
}

/** 摘要是否已过期（原文被追加/改动过）。没有指纹的旧摘要返回 undefined，表示未知。 */
export function isSummaryStale(summary: SummaryV1, fingerprint: string): boolean | undefined {
  const recorded = summary.meta?.contentFingerprint;
  if (!recorded) return undefined;
  return recorded !== fingerprint;
}

const KEY_ORDER = [
  'schemaVersion',
  'conversationId',
  'brief',
  'keyPoints',
  'decisions',
  'todos',
  'amounts',
  'commitments',
  'citations',
  'generatedAt',
  'promptVersion',
  'mediaHighlights',
  'mediaSummary',
  'keyPointMedia',
  'meta'
] as const;

/** 稳定序列化：同样内容永远得到同样字符串，用于比对/去重/签名。 */
export function canonicalSummaryJson(summary: SummaryV1): string {
  const ordered: Record<string, unknown> = {};
  for (const key of KEY_ORDER) {
    const value = (summary as unknown as Record<string, unknown>)[key];
    if (value !== undefined) ordered[key] = value;
  }
  return JSON.stringify(ordered);
}
