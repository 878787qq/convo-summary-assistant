/**
 * 精准发言定位：把「谁 在 哪个会话 的 几点几分几秒 说了什么」这类问题，
 * 直接对 segments 做确定性匹配，而不是交给模糊检索 + 生成模型去猜。
 *
 * 时间戳 startedAt 是带时区的 ISO 字符串（导出样本形如 2026-11-23T10:15:00+08:00），
 * 界面用本地时区显示时分秒，因此这里也按本地时区的 HH:MM:SS 比对，保持一致。
 */
import type { ConversationRecord, ConversationSegment } from '@convo/shared';

export interface MessageLocatorQuery {
  time: string;
  speaker?: string;
  conversation?: string;
}

export interface MessageLocatorHit {
  segment: ConversationSegment;
  record: ConversationRecord;
  clock: string;
}

/** 从问题里解析出「时间点 + 说话人 + 会话名」。三者中时间点必须存在。 */
export function parseMessageLocatorQuery(question: string): MessageLocatorQuery | null {
  const trimmed = question.trim();
  const timeMatch = trimmed.match(/(?:(\d{1,2})\s*[:：]\s*)?(\d{1,2})\s*[:：]\s*(\d{2})/);
  if (!timeMatch) return null;

  const hh = timeMatch[1] !== undefined ? Number(timeMatch[1]) : Number(timeMatch[2]);
  const mm = timeMatch[1] !== undefined ? Number(timeMatch[2]) : Number(timeMatch[3]);
  const ss = timeMatch[1] !== undefined ? Number(timeMatch[3]) : 0;
  if (hh > 23 || mm > 59 || ss > 59) return null;
  const time = [hh, mm, ss].map((value) => String(value).padStart(2, '0')).join(':');

  let speaker: string | undefined;
  const speakerMatch = trimmed.match(/([\u4e00-\u9fa5A-Za-z0-9_~·]{1,20}?)\s*(?:在|于)\s*[\u4e00-\u9fa5A-Za-z0-9_~·（）()]{1,30}?\s*(?:的|聊聊|群聊)?\s*(?:\d{1,2}\s*[:：])/);
  if (speakerMatch) speaker = speakerMatch[1].trim();

  let conversation: string | undefined;
  const conversationMatch = trimmed.match(/(?:在|于)\s*([\u4e00-\u9fa5A-Za-z0-9_~·（）()]{2,40}?)\s*(?:的|中|里)?\s*(?:\d{1,2}\s*[:：])/);
  if (conversationMatch) conversation = conversationMatch[1].trim();

  return { time, ...(speaker ? { speaker } : {}), ...(conversation ? { conversation } : {}) };
}

function localClock(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return undefined;
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((value) => String(value).padStart(2, '0'))
    .join(':');
}

function normalizePerson(value: string): string {
  return value.replace(/[\s（）()『』「」"'"']/g, '').toLowerCase();
}

/** 说话人匹配：支持"李琪骏"与"李琪骏（大宝）"这类带括号备注的宽松包含。 */
export function speakerMatches(expected: string, actual: string): boolean {
  const a = normalizePerson(expected);
  const b = normalizePerson(actual);
  if (!a || !b) return false;
  return b.includes(a) || a.includes(b);
}

/** 会话名匹配：按标题互相包含，容忍用户口语里省略"群/聊"等后缀。 */
function conversationMatches(expected: string, title: string): boolean {
  const a = normalizePerson(expected);
  const b = normalizePerson(title);
  if (!a || !b) return false;
  return b.includes(a) || a.includes(b) || b.replace(/群聊?$/, '').includes(a.replace(/群聊?$/, ''));
}

/**
 * 在所有会话里查找匹配的发言。同一秒可能有多条，全部返回。
 * 只有解析出时间点才会查询；说话人/会话名做宽松包含匹配。
 */
export function findExactMessages(
  question: string,
  records: ConversationRecord[]
): { hits: MessageLocatorHit[]; query: MessageLocatorQuery | null } {
  const query = parseMessageLocatorQuery(question);
  if (!query) return { hits: [], query: null };

  const hits: MessageLocatorHit[] = [];
  for (const record of records) {
    if (query.conversation && !conversationMatches(query.conversation, record.title)) continue;
    for (const segment of record.segments) {
      const clock = localClock(segment.startedAt);
      if (clock !== query.time) continue;
      if (query.speaker && !speakerMatches(query.speaker, segment.speaker)) continue;
      hits.push({ segment, record, clock });
    }
  }
  return { hits, query };
}

/** 把命中的发言渲染成带时间、说话人和会话名的可读答复。 */
export function formatExactMessageAnswer(hits: MessageLocatorHit[]): string {
  return hits
    .map(({ segment, record, clock }) => {
      const where = record.title ? `在「${record.title}」` : '';
      return `${clock} ${where} ${segment.speaker}说：「${segment.text.trim()}」`;
    })
    .join('\n');
}
