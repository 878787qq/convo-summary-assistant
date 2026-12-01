import {
  SUMMARY_PROMPT_VERSION,
  SUMMARY_SCHEMA_VERSION,
  fingerprintSegments,
  nowIso,
  type AmountItem,
  type Citation,
  type CommitmentItem,
  type ConversationRecord,
  type ConversationSegment,
  type MediaHighlight,
  type MediaSummary,
  type SummaryResult,
  type TodoItem
} from '@convo/shared';

const DECISION_RE = /决定|确定|结论|同意|通过|成交|采用|最终|敲定/;
const TODO_RE = /待办|需要做|记得|跟进|确认|提交|发送|安排|明天|后天|下周|本周|截止|之前/;
const COMMIT_RE = /承诺|保证|答应|负责|安排|提供|我会|我们会|我来/;
const MONEY_CONTEXT_RE =
  /价格|总价|单价|报价|金额|费用|预算|转账|付款|支付|合同|定金|尾款|抹|零头|优惠|元|万|块|毛|角|分/;
// 毛/角/分是辅币单位，必须按比例换算：少 5 毛是 0.5 元，不是 5 元。
const MONEY_RE = /(?:￥|¥|人民币)?\s*(\d+(?:\.\d{1,2})?)\s*(万元|万|元|块|毛|角|分)?/g;
// 「每斤少5毛」「便宜3块」这类是单价让价，不是一笔金额。
const DISCOUNT_RE = /少|便宜|降|减|让|抹|优惠|打折|折扣/;
const PER_UNIT_RE = /每(斤|箱|瓶|袋|件|条|把|个|桶|盒|支|坛)/;
// 没有元/万/毛这类单位时，数字要贴着「总价、金额、抹零」等词才算钱，否则会把 5 斤当成 5 元。
const MONEY_NEAR_RE = /总价|总金额|合计|一共|总共|金额|报价|费用|付款|转账|抹|零头|定金|尾款/;

function hasUnitMoney(unit: string, raw: string): boolean {
  return Boolean(unit) || raw.includes('¥') || raw.includes('￥');
}

function hasNearMoneyWord(text: string, index: number, length: number): boolean {
  const window = text.slice(Math.max(0, index - 10), Math.min(text.length, index + length + 6));
  return MONEY_NEAR_RE.test(window);
}
const DATE_RE = /明天|后天|下周一|下周二|下周三|下周四|下周五|下周|本周|周[一二三四五六日]|\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2}/;
const PROMO_STRONG_RE = /(奖学金活动|开课就涨价|活动抢先看|王者万象棋|充值送礼|夺宝币|锦绣星河|好礼等你来拿|博哥C语言|扫码领取|限时优惠|点击领取)/i;
const PROMO_WEAK_RE = /(活动|福利|上线|领取|涨价|优惠|免费|送礼|抽奖|报名|秒杀)/g;

/** 群发营销文案不算待办/承诺，避免污染问答语料。 */
export function isPromotionalText(text: string): boolean {
  if (PROMO_STRONG_RE.test(text)) return true;
  const hits = text.match(PROMO_WEAK_RE)?.length ?? 0;
  return text.length >= 48 && hits >= 2;
}

function clip(text: string, max = 88): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function extractDueAt(text: string): string | undefined {
  const match = text.match(DATE_RE);
  return match ? match[0] : undefined;
}

function extractOwner(text: string): string | undefined {
  const match = text.match(/([\u4e00-\u9fa5]{2,4})(?:负责|跟进|确认|提交|安排)/);
  return match ? match[1] : undefined;
}

function extractTodos(segments: ConversationSegment[]): TodoItem[] {
  const todos: TodoItem[] = [];
  segments.forEach((segment) => {
    if (isPromotionalText(segment.text)) return;
    if (!TODO_RE.test(segment.text)) return;
    todos.push({
      text: clip(segment.text, 72),
      dueAt: extractDueAt(segment.text),
      owner: extractOwner(segment.text),
      segmentId: segment.id
    });
  });
  return todos.slice(0, 8);
}

function extractAmounts(segments: ConversationSegment[]): AmountItem[] {
  const amounts: AmountItem[] = [];
  segments.forEach((segment) => {
    if (isPromotionalText(segment.text)) return;
    if (!MONEY_CONTEXT_RE.test(segment.text)) return;
    MONEY_RE.lastIndex = 0;
    let match = MONEY_RE.exec(segment.text);
    let count = 0;
    let guard = 0;
    while (match && count < 2 && guard < 40) {
      guard += 1;
      const rawValue = Number(match[1]);
      const unit = match[2] || '';
      const raw = match[0];
      // 裸数字（5、8、2）多半是斤数/件数，没有单位又没有金额词就不当钱。
      if (!hasUnitMoney(unit, raw) && !hasNearMoneyWord(segment.text, match.index, raw.length)) {
        match = MONEY_RE.exec(segment.text);
        continue;
      }
      // 万 → ×10000；毛/角 → ×0.1；分 → ×0.01；元/块/null 不换算。
      const factor =
        unit === '万' || unit === '万元'
          ? 10000
          : unit === '毛' || unit === '角'
            ? 0.1
            : unit === '分'
              ? 0.01
              : 1;
      const value = Number((rawValue * factor).toFixed(2));
      // 数字前面紧挨着的短语决定口径：「每斤少5毛」是每斤让价 0.5 元。
      const before = segment.text.slice(Math.max(0, match.index - 12), match.index);
      const perUnit = before.match(PER_UNIT_RE)?.[1];
      const note = DISCOUNT_RE.test(before)
        ? perUnit
          ? `每${perUnit}让价`
          : '让价'
        : undefined;
      amounts.push({
        value,
        currency: 'CNY',
        note,
        context: clip(segment.text, 72),
        segmentId: segment.id
      });
      match = MONEY_RE.exec(segment.text);
      count += 1;
    }
  });
  return amounts.slice(0, 6);
}

function extractCommitments(segments: ConversationSegment[]): CommitmentItem[] {
  return segments
    .filter((segment) => !isPromotionalText(segment.text))
    .filter((segment) => COMMIT_RE.test(segment.text))
    .slice(0, 6)
    .map((segment) => ({
      text: clip(segment.text, 72),
      owner: extractOwner(segment.text) || segment.speaker,
      dueAt: extractDueAt(segment.text),
      segmentId: segment.id
    }));
}

function buildCitations(segments: ConversationSegment[]): Citation[] {
  return segments.slice(0, 6).map((segment) => ({
    segmentId: segment.id,
    quote: clip(segment.text, 64)
  }));
}

function collectMedia(segments: ConversationSegment[]): { highlights: MediaHighlight[]; summary: MediaSummary } {
  const highlights: MediaHighlight[] = [];
  const summary: MediaSummary = {
    total: 0,
    exported: 0,
    available: 0,
    missing: 0,
    failed: 0,
    byKind: {}
  };
  const visit = (segment: ConversationSegment) => {
    (segment.media ?? []).forEach((attachment) => {
      summary.total += 1;
      if (attachment.status === 'exported') summary.exported += 1;
      if (attachment.hasAsset) summary.available += 1;
      if (attachment.status === 'missing') summary.missing += 1;
      if (attachment.status === 'failed') summary.failed += 1;
      summary.byKind[attachment.kind] = (summary.byKind[attachment.kind] ?? 0) + 1;
      highlights.push({
        segmentId: attachment.segmentId ?? segment.id,
        attachmentId: attachment.id,
        fileName: attachment.fileName,
        kind: attachment.kind,
        label: attachment.label
      });
    });
    (segment.forwardedSegments ?? []).forEach(visit);
  };
  segments.forEach(visit);
  return { highlights: highlights.slice(0, 8), summary };
}

/** 与 keyPoints（segments.slice(0, 6)）同索引的媒体引用，供摘要面板内联渲染。 */
function collectKeyPointMedia(segments: ConversationSegment[]): MediaHighlight[][] {
  return segments.slice(0, 6).map((segment) => {
    const refs: MediaHighlight[] = [];
    const visit = (item: ConversationSegment) => {
      (item.media ?? []).forEach((attachment) => {
        refs.push({
          segmentId: attachment.segmentId ?? item.id,
          attachmentId: attachment.id,
          fileName: attachment.fileName,
          kind: attachment.kind,
          label: attachment.label
        });
      });
      (item.forwardedSegments ?? []).forEach(visit);
    };
    visit(segment);
    return refs;
  });
}

export function summarizeSegments(
  segments: ConversationSegment[],
  conversationId: string,
  title = '未命名会话'
): SummaryResult {
  const decisions = segments
    .filter((segment) => !isPromotionalText(segment.text))
    .filter((segment) => DECISION_RE.test(segment.text))
    .slice(0, 5)
    .map((segment) => clip(segment.text, 76));
  const keyPoints = segments.slice(0, 6).map((segment) => `${segment.speaker}：${clip(segment.text, 68)}`);
  const media = collectMedia(segments);
  const keyPointMedia = collectKeyPointMedia(segments);
  const mediaPhrase = media.summary.total > 0
    ? ` 另有 ${media.summary.total} 个媒体附件（可在本机查看 ${media.summary.available} 个，本机缺失 ${media.summary.missing} 个）。`
    : '';
  const brief = `本场“${title}”共记录 ${segments.length} 条内容，重点包括：${keyPoints
    .slice(0, 3)
    .map((item) => clip(item, 42))
    .join('；')}。${mediaPhrase}`;

  return {
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    conversationId,
    brief,
    keyPoints,
    decisions,
    todos: extractTodos(segments),
    amounts: extractAmounts(segments),
    commitments: extractCommitments(segments),
    citations: buildCitations(segments),
    generatedAt: nowIso(),
    promptVersion: SUMMARY_PROMPT_VERSION,
    ...(media.summary.total > 0
      ? { mediaHighlights: media.highlights, mediaSummary: media.summary }
      : {}),
    ...(keyPointMedia.some((refs) => refs.length > 0) ? { keyPointMedia } : {}),
    meta: {
      source: 'rule',
      model: 'rule-based',
      promptVersion: SUMMARY_PROMPT_VERSION,
      inputChars: segments.reduce((total, segment) => total + segment.text.length, 0),
      durationMs: 0,
      truncated: false,
      contentFingerprint: fingerprintSegments(
        segments.map((segment) => ({ id: segment.id, text: segment.text }))
      )
    }
  };
}

export function summarizeConversation(record: ConversationRecord): SummaryResult {
  return summarizeSegments(record.segments, record.id, record.title);
}

export interface QaAnswer {
  answer: string;
  confidence: number;
  citations: Citation[];
  /** 指代不明时附带的可点击选项，界面渲染成按钮；点击后把 value 当作新问题提交。 */
  clarificationOptions?: Array<{ label: string; value: string }>;
}

export function answerQuestion(
  question: string,
  records: ConversationRecord[],
  summaries: SummaryResult[]
): QaAnswer {
  const terms = question.replace(/[？?，。！!、\s]/g, '').split('').filter((char) => char.length > 0);
  const scored = records
    .map((record) => {
      const text = record.segments.map((segment) => segment.text).join(' ');
      const score = terms.reduce((total, term) => total + (text.includes(term) ? 1 : 0), 0);
      return { record, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return {
      answer: '知识库中暂未找到与这个问题直接相关的内容。你可以先导入聊天记录或通话摘要，或换一种更具体的问法。',
      confidence: 0.12,
      citations: []
    };
  }

  const top = scored.slice(0, 3);
  const citations: Citation[] = top.flatMap(({ record }) =>
    record.segments.slice(0, 2).map((segment) => ({ segmentId: segment.id, quote: clip(segment.text, 76) }))
  );
  const relatedSummary = summaries.find((summary) => summary.conversationId === top[0].record.id);
  const answer = `根据 ${top.length} 条相关记录：${top[0].record.title} 中提到了“${clip(
    top[0].record.segments[0]?.text || '',
    96
  )}”。${relatedSummary ? `该会话的结论是：${clip(relatedSummary.brief, 120)}` : ''}`;

  return {
    answer,
    confidence: Math.min(0.95, 0.45 + top[0].score * 0.08),
    citations: citations.slice(0, 5)
  };
}

export * from './taskTools';
