/**
 * 「按人查发言」页面的数据层：把已导入的会话摊平成「谁 · 说过什么 · 什么时候」。
 *
 * 为什么单独成页而不是丢给模型回答：
 * 1) 这是一个「浏览 + 筛选」的动作，用户要的是能翻、能搜、能回跳，不是一段总结；
 * 2) 人名、时间、所属会话都是记录里已有的确定信息，让模型复述只会丢精度；
 * 3) 同一句话可能在多个会话里出现，页面必须能按会话再筛一遍。
 *
 * 这里只有纯函数：不读磁盘、不碰 React，方便单测覆盖边界（系统消息、未解析发言人、
 * 空记录、时间缺失）。
 */
import type { ConversationRecord } from '@convo/shared';

/** 系统消息与解析失败的发言人：不是真人，不该出现在候选人列表里。 */
const NON_HUMAN_NAMES = new Set(['系统', '微信团队', 'notification']);

export interface SpeakerProfile {
  name: string;
  /** 发言条数。 */
  count: number;
  /** 出现在几个会话里。 */
  conversations: number;
  /** 最近一条发言的时间戳（毫秒），没有时间信息时为 0。 */
  lastAt: number;
  /** 最近发言的可读日期，用于列表右侧。 */
  lastLabel: string;
}

export interface SpeakerStatement {
  /** 片段 id 在会话内唯一，跨会话要拼上会话 id 才不会撞 key。 */
  key: string;
  text: string;
  /** 毫秒时间戳；记录里没有时间时为 0。 */
  at: number;
  clock: string;
  dateLabel: string;
  conversationId: string;
  conversationTitle: string;
  segmentId: string;
  /** 该条是否带媒体附件，界面用小图标提示。 */
  mediaCount: number;
}

export type SpeakerRange = 'all' | '7d' | '30d' | '90d';

export const SPEAKER_RANGE_OPTIONS: Array<{ value: SpeakerRange; label: string; days: number }> = [
  { value: 'all', label: '全部时间', days: 0 },
  { value: '7d', label: '近 7 天', days: 7 },
  { value: '30d', label: '近 30 天', days: 30 },
  { value: '90d', label: '近 90 天', days: 90 }
];

export interface StatementFilter {
  range?: SpeakerRange;
  keyword?: string;
  conversationId?: string;
  /** 现算的「现在」，单测注入固定时间用。 */
  now?: number;
}

function isHumanSpeaker(speaker: string): boolean {
  const name = speaker.trim();
  if (name === '') return false;
  if (NON_HUMAN_NAMES.has(name)) return false;
  if (name.startsWith('未解析') || name.startsWith('未记录')) return false;
  if (name.includes('转发')) return false;
  return true;
}

function timeOf(iso: string | undefined): number {
  if (!iso) return 0;
  const value = new Date(iso).getTime();
  return Number.isFinite(value) ? value : 0;
}

function two(value: number): string {
  return String(value).padStart(2, '0');
}

function dateLabelOf(at: number): string {
  if (!at) return '时间未知';
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function clockOf(at: number): string {
  if (!at) return '';
  const date = new Date(at);
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** 说话人清单，按发言条数从多到少；条数相同则最近发言的排前面。 */
export function collectSpeakers(records: ConversationRecord[]): SpeakerProfile[] {
  const map = new Map<string, { count: number; lastAt: number; conversations: Set<string> }>();
  for (const record of records) {
    for (const segment of record.segments) {
      if (segment.kind === 'system') continue;
      const name = segment.speaker.trim();
      if (!isHumanSpeaker(name)) continue;
      const entry = map.get(name) ?? { count: 0, lastAt: 0, conversations: new Set<string>() };
      entry.count += 1;
      entry.conversations.add(record.id);
      const at = timeOf(segment.startedAt);
      if (at > entry.lastAt) entry.lastAt = at;
      map.set(name, entry);
    }
  }
  return [...map.entries()]
    .map(([name, entry]) => ({
      name,
      count: entry.count,
      conversations: entry.conversations.size,
      lastAt: entry.lastAt,
      lastLabel: entry.lastAt ? dateLabelOf(entry.lastAt) : '时间未知'
    }))
    .sort((left, right) => right.count - left.count || right.lastAt - left.lastAt);
}

/**
 * 某人的原话，按时间从新到旧。
 *
 * 时间范围按「相对现在的天数」算；没有时间戳的片段（旧数据可能缺）在筛时间时被排除，
 * 但在「全部时间」下保留——宁可少筛掉，也不要让用户觉得记录丢了。
 */
export function collectStatements(
  records: ConversationRecord[],
  speaker: string,
  filter: StatementFilter = {}
): SpeakerStatement[] {
  const range = filter.range ?? 'all';
  const days = SPEAKER_RANGE_OPTIONS.find((option) => option.value === range)?.days ?? 0;
  const now = filter.now ?? Date.now();
  const since = days > 0 ? now - days * 24 * 60 * 60 * 1000 : 0;
  const keyword = (filter.keyword ?? '').trim().toLowerCase();
  const name = speaker.trim();
  const found: SpeakerStatement[] = [];

  for (const record of records) {
    if (filter.conversationId && record.id !== filter.conversationId) continue;
    for (const segment of record.segments) {
      if (segment.kind === 'system') continue;
      if (segment.speaker.trim() !== name) continue;
      const at = timeOf(segment.startedAt);
      if (since > 0 && at > 0 && at < since) continue;
      const text = segment.text.trim();
      if (text === '') continue;
      if (keyword && !text.toLowerCase().includes(keyword)) continue;
      found.push({
        key: `${record.id}:${segment.id}`,
        text,
        at,
        clock: clockOf(at),
        dateLabel: dateLabelOf(at),
        conversationId: record.id,
        conversationTitle: record.title,
        segmentId: segment.id,
        mediaCount: segment.media?.length ?? 0
      });
    }
  }

  return found.sort((left, right) => right.at - left.at);
}

/** 某人在某会话里的发言条数，用于「会话」下拉里标数量。 */
export function conversationOptionsFor(
  records: ConversationRecord[],
  speaker: string
): Array<{ id: string; title: string; count: number }> {
  const counts = new Map<string, number>();
  for (const record of records) {
    for (const segment of record.segments) {
      if (segment.kind === 'system') continue;
      if (segment.speaker.trim() !== speaker.trim()) continue;
      counts.set(record.id, (counts.get(record.id) ?? 0) + 1);
    }
  }
  return records
    .filter((record) => counts.has(record.id))
    .map((record) => ({ id: record.id, title: record.title, count: counts.get(record.id) ?? 0 }))
    .sort((left, right) => right.count - left.count);
}

/** 按日期分组，界面按天分段显示。 */
export function groupByDate(
  statements: SpeakerStatement[]
): Array<{ date: string; items: SpeakerStatement[] }> {
  const groups: Array<{ date: string; items: SpeakerStatement[] }> = [];
  for (const statement of statements) {
    const last = groups[groups.length - 1];
    if (last && last.date === statement.dateLabel) {
      last.items.push(statement);
    } else {
      groups.push({ date: statement.dateLabel, items: [statement] });
    }
  }
  return groups;
}

/** 复制/导出用的纯文本。 */
export function statementsToText(
  speaker: string,
  statements: SpeakerStatement[]
): string {
  return [
    `${speaker} 的发言（共 ${statements.length} 条）`,
    '',
    ...statements.map(
      (item) =>
        `[${item.dateLabel}${item.clock ? ` ${item.clock}` : ''}] ${item.conversationTitle}\n${item.text}`
    )
  ].join('\n');
}
