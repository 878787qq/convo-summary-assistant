/**
 * 按说话人列举发言：「李琪骏说过什么」「我说过什么」这类问题。
 *
 * 为什么要单独做：
 * 1) 向量/关键词检索只会把「我」「什么」当虚词丢掉，导致「我说过什么」0 命中；
 * 2) 「我」「他」「对方」是歧义指代——记录里主人发言记作「我」，但用户口中的
 *    「我」也可能只是转述某人的原话。所以代词不擅自猜，先反问让用户确认；
 * 3) 明确人名则直接遍历 segments 精确列举，比模糊检索 + 模型生成更可靠、可跳转。
 */
import type { ConversationSegment, ConversationRecord } from '@convo/shared';
import { speakerMatches } from './messageLocator';

/** 只匹配「某人 说过/讲了/发过 …」这种发言列举问句，避免误伤「我还有哪些待办」。 */
const SPEECH_QUERY_RE = /^(?:请|帮我|麻烦|帮忙)?\s*(?:查询?|看看?|找找?)?\s*([\u4e00-\u9fa5A-Za-z0-9_~·（）()]{1,24}?)\s*(?:到底|究竟|都|曾经)?\s*(?:说过什么|说了什么|讲过什么|聊过什么|发过什么|提过什么|说过啥|说了啥|讲过啥|说过的话|讲过的话|说过哪些|说了哪些|讲过哪些|说过|讲过|发过|聊过|提过)\s*[?？]?$/;

/**
 * 裸代词才反问。注意「我本人 / 本人 / 自己」不算歧义——它们是反问选项提交回来的
 * 规范化说法（value='我本人说过什么'），若也反问就会陷入死循环。
 */
const AMBIGUOUS_SET = new Set(['我', '咱', '俺', '他', '她', '它', '对方', '人家', '某人', '有人', '谁']);
const FIRST_PERSON_SET = new Set(['我', '咱', '俺', '本人', '自己', '我本人']);

export interface SpeakerStatement {
  segment: ConversationSegment;
  record: ConversationRecord;
  clock?: string;
}

export interface SpeakerQueryResult {
  answer: string;
  confidence: number;
  citations: Array<{ segmentId: string; quote: string }>;
  clarificationOptions?: Array<{ label: string; value: string }>;
}

function localClock(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return undefined;
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((value) => String(value).padStart(2, '0'))
    .join(':');
}

/** 解析问句里的说话人；非发言列举问句返回 null。 */
export function parseSpeakerQuestion(question: string): string | null {
  const match = question.trim().match(SPEECH_QUERY_RE);
  if (!match) return null;
  const raw = match[1].trim();
  if (!raw || raw.length > 24) return null;
  return raw;
}

/** 归一：从选项提交来的「我本人说过什么」等价于「我」。 */
function normalizeSpeaker(raw: string): string {
  return FIRST_PERSON_SET.has(raw) ? '我' : raw;
}

function collectStatements(speaker: string, records: ConversationRecord[], limit = 12): SpeakerStatement[] {
  const found: SpeakerStatement[] = [];
  for (const record of records) {
    for (const segment of record.segments) {
      if (segment.kind === 'system' || segment.speaker === '系统') continue;
      if (!speakerMatches(speaker, segment.speaker)) continue;
      found.push({ segment, record, clock: localClock(segment.startedAt) });
    }
  }
  return found.slice(-limit);
}

/** 生成反问选项：一人称先给「记录里的『我』」，再给数据里真实出现的成员名。 */
function buildClarificationOptions(raw: string, records: ConversationRecord[]): Array<{ label: string; value: string }> {
  const options: Array<{ label: string; value: string }> = [];
  if (FIRST_PERSON_SET.has(raw)) {
    options.push({ label: '我（聊天记录里标注为「我」的发言）', value: '我本人说过什么' });
  }
  const names = new Set<string>();
  records.forEach((record) => {
    record.segments.forEach((segment) => {
      const name = segment.speaker.trim();
      if (!name || name === '我' || name === '系统' || AMBIGUOUS_SET.has(name)) return;
      if (name.startsWith('未解析') || name.startsWith('未记录') || name.includes('转发')) return;
      names.add(name);
    });
  });
  for (const name of [...names].slice(0, 5)) {
    options.push({ label: name, value: `${name}说过什么` });
  }
  return options;
}

/**
 * 回答「某人说过什么」。代词（我/他/对方等）返回澄清选项，让用户点选具体对象；
 * 明确人名则直接列举其发言，附可点击引用。
 * 非发言列举问句返回 null，交给其他链路处理。
 */
export function answerSpeakerQuestion(
  question: string,
  records: ConversationRecord[]
): SpeakerQueryResult | null {
  const raw = parseSpeakerQuestion(question);
  if (!raw) return null;

  if (AMBIGUOUS_SET.has(raw)) {
    const options = buildClarificationOptions(raw, records);
    return {
      answer: options.length > 0
        ? `「${raw}」指的是谁？记录里的发言人都标着名字，请点选一个确认，我再列出他说过的话：`
        : `「${raw}」指的是谁？目前导入的记录里没有可识别的发言人，请换一种更具体的问法。`,
      confidence: 1,
      citations: [],
      ...(options.length > 0 ? { clarificationOptions: options } : {})
    };
  }

  const speaker = normalizeSpeaker(raw);
  const hits = collectStatements(speaker, records);
  if (hits.length === 0) {
    return {
      answer: `在已导入的聊天记录里没有找到「${speaker}」的发言。可以换个名字再问我「某某说过什么」。`,
      confidence: 0,
      citations: []
    };
  }

  const lines = hits.map((hit, index) => {
    const where = hit.record.title ? `（${hit.record.title}${hit.clock ? ` ${hit.clock}` : ''}）` : '';
    return `${index + 1}. ${hit.segment.text.trim()}${where}`;
  });
  return {
    answer: `「${speaker}」在已导入的聊天里说过这些（最近 ${hits.length} 条）：\n${lines.join('\n')}`,
    confidence: 1,
    citations: hits.slice(0, 8).map((hit) => ({
      segmentId: hit.segment.id,
      quote: `${hit.segment.speaker}：${hit.segment.text.trim()}`.slice(0, 76)
    }))
  };
}
