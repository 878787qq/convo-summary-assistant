/**
 * 同一个微信聊天对象再次导入时的会话级合并。
 *
 * 磁盘上的 JSON/TXT 合并由 Rust 的 merge_export_directory 完成（去重 + 按时间排序），
 * 这里负责：
 *  1. 判断「这条新会话是不是已经在软件里了」——以微信会话 ID（chat_username）为准，
 *     旧数据没有 ID 时退回「同格式 + 同名」；
 *  2. 没有磁盘合并条件时（例如用「选择文件」导入、旧目录已被移走）在内存里合并片段，
 *     按「时间 + 发送人 + 正文」去重并重新排序；
 *  3. 合并后刷新聊天对象资料（名称/备注/类型）与统计，并生成一条给人看的提示。
 */
import { nowIso, type ConversationRecord, type ConversationSegment, type MergeNotice } from '@convo/shared';
import { buildMediaSummary } from './importService';

/** 会话身份：优先微信会话 ID，其次同格式下的显示名。 */
export function chatKeyOf(record: ConversationRecord): string | undefined {
  const username = record.sourceMeta?.chatUsername?.trim();
  if (username) return `wx:${username.toLowerCase()}`;
  const wechat = record.sourceFormat === 'wechat-json' || record.sourceFormat === 'wechat-txt';
  if (!wechat) return undefined;
  const name = (record.chatProfile?.displayName || record.sourceMeta?.chat || record.title || '')
    .replace(/\s+/g, '')
    .toLowerCase();
  return name ? `title:${name}` : undefined;
}

export function isSameChat(left: ConversationRecord, right: ConversationRecord): boolean {
  const key = chatKeyOf(right);
  return Boolean(key && chatKeyOf(left) === key);
}

export function findMergeTarget(
  records: ConversationRecord[],
  incoming: ConversationRecord
): ConversationRecord | undefined {
  const key = chatKeyOf(incoming);
  if (!key || !incoming.sourceMeta?.chat) return undefined;
  const incomingUser = incoming.sourceMeta.chatUsername?.trim().toLowerCase();
  return records.find((record) => {
    if (record.id === incoming.id) return false;
    const recordUser = record.sourceMeta?.chatUsername?.trim().toLowerCase();
    // 两边都有微信会话 ID 时以 ID 为准；旧记录缺 ID 时退回「同格式 + 同名」。
    if (recordUser && incomingUser) return recordUser === incomingUser;
    return chatKeyOf(record) === key;
  });
}

function segmentKey(segment: ConversationSegment): string {
  return `${segment.startedAt ?? ''}|${segment.speaker.trim()}|${segment.text.trim()}`;
}

function sortedTimes(segments: ConversationSegment[]): string[] {
  return segments
    .map((segment) => segment.startedAt)
    .filter((value): value is string => Boolean(value))
    .sort();
}

function mergeTimes(left: string | undefined, right: string | undefined, pick: 'min' | 'max'): string | undefined {
  if (!left) return right;
  if (!right) return left;
  if (pick === 'min') return left < right ? left : right;
  return left > right ? left : right;
}

export interface MergeOutcome {
  record: ConversationRecord;
  added: number;
  changes: string[];
}

/**
 * 把 incoming 合并进 existing：以 existing 的 id / 创建时间 / 授权信息为主，
 * 正文按时间去重排序，会话资料取最新一次导入。
 */
export function mergeRecord(
  existing: ConversationRecord,
  incoming: ConversationRecord,
  options: { sourceName?: string; addedOverride?: number } = {}
): MergeOutcome {
  const seen = new Set<string>();
  const segments: ConversationSegment[] = [];
  for (const segment of [...existing.segments, ...incoming.segments]) {
    const key = segmentKey(segment);
    if (seen.has(key)) continue;
    seen.add(key);
    segments.push(segment);
  }
  segments.sort((left, right) => {
    if (!left.startedAt && !right.startedAt) return 0;
    if (!left.startedAt) return 1;
    if (!right.startedAt) return -1;
    return left.startedAt < right.startedAt ? -1 : left.startedAt > right.startedAt ? 1 : 0;
  });

  const added = options.addedOverride ?? Math.max(0, segments.length - existing.segments.length);
  const times = sortedTimes(segments);
  const participants = [
    ...existing.participants,
    ...incoming.participants.filter((name) => !existing.participants.includes(name))
  ];
  const existingMeta = existing.sourceMeta ?? {};
  const incomingMeta = incoming.sourceMeta ?? {};
  const meta = {
    ...existingMeta,
    ...incomingMeta,
    chat: incomingMeta.chat || existingMeta.chat,
    chatUsername: incomingMeta.chatUsername || existingMeta.chatUsername,
    chatType: incomingMeta.chatType || existingMeta.chatType,
    rangeStart: mergeTimes(existingMeta.rangeStart, incomingMeta.rangeStart, 'min'),
    rangeEnd: mergeTimes(existingMeta.rangeEnd, incomingMeta.rangeEnd, 'max'),
    messageCount: (existingMeta.messageCount ?? 0) + (incomingMeta.messageCount ?? 0)
  };
  const mediaSummary = buildMediaSummary(segments);
  const warnings = [...new Set([...(existing.warnings ?? []), ...(incoming.warnings ?? [])])];

  const changes: string[] = [];
  const nextTitle = incoming.title.trim() || existing.title;
  if (nextTitle && nextTitle !== existing.title) {
    changes.push(`名称：${existing.title} → ${nextTitle}`);
  }
  if (added > 0) changes.push(`新增 ${added} 条消息`);
  const lastTime = times[times.length - 1];
  if (lastTime && existing.endedAt && lastTime > existing.endedAt) {
    changes.push(`最新消息时间更新为 ${formatStamp(lastTime)}`);
  }
  const nextType = meta.chatType;
  if (nextType && existing.sourceMeta?.chatType && nextType !== existing.sourceMeta.chatType) {
    changes.push(`会话类型：${existing.sourceMeta.chatType} → ${nextType}`);
  }
  if (changes.length === 0) changes.push('已按时间去重，没有新增消息');

  const mergeNotice: MergeNotice = {
    at: nowIso(),
    added,
    total: segments.length,
    sourceName: options.sourceName,
    changes
  };
  const profile = {
    displayName: nextTitle,
    username: meta.chatUsername || undefined,
    chatType: meta.chatType || undefined,
    remark: meta.chat || nextTitle,
    avatar: incoming.chatProfile?.avatar ?? existing.chatProfile?.avatar,
    updatedAt: nowIso()
  };

  return {
    record: {
      ...existing,
      title: nextTitle,
      participants,
      segments,
      startedAt: times[0] ?? existing.startedAt,
      endedAt: lastTime ?? existing.endedAt,
      sourceMeta: meta,
      mediaSummary: mediaSummary.total > 0 ? mediaSummary : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
      sourceDirectory: existing.sourceDirectory ?? incoming.sourceDirectory,
      chatProfile: profile,
      mergeNotice,
      // 正文变了，来源指纹随之变化，避免旧摘要被当成仍然有效。
      sourceHash: incoming.sourceHash || existing.sourceHash
    },
    added,
    changes
  };
}

export function formatStamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
}

/** 会话页顶部的一句话提示：只讲人关心的三件事——新增多少、共多少、什么时候。 */
export function describeMergeNotice(notice: MergeNotice): string {
  const parts = [`新增 ${notice.added} 条消息`, `现共 ${notice.total} 条`];
  if (notice.changes.some((line) => line.startsWith('名称：'))) {
    const rename = notice.changes.find((line) => line.startsWith('名称：'));
    if (rename) parts.push(rename.replace('名称：', '名称已改为 '));
  }
  parts.push(`${formatStamp(notice.at)} 同步`);
  return parts.join(' · ');
}
