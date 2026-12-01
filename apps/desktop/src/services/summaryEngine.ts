/**
 * 摘要引擎：优先用真实模型生成结构化摘要，任何一环失败都能退到规则摘要。
 *
 * 降级顺序（每一步都写进 warning，界面可见）：
 *   云端模型 → 本地模型 → 规则摘要
 * 触发降级的原因：未开云端授权、超出预算、模型报错、返回不是合法 JSON。
 */

import { summarizeConversation } from '@convo/agents';
import {
  SUMMARY_PROMPT_VERSION,
  fingerprintSegments,
  normalizeSummary,
  type ConversationRecord,
  type SummaryResult
} from '@convo/shared';
import { ModelError, chatComplete, type ChatMessage, type FetchLike } from './modelClient';
import { loadModelSettings, type ModelSettings } from './modelSettings';
import { gateCloudCall, loadCostSettings } from './costGuard';
import { appendUsage, loadUsage, estimateTokens } from './usageLedger';
import { loadPrivacySettings, redactByLevel, type PrivacySettings } from './privacyPolicy';

/** 送进模型的原文上限（字符）。超了按「头 60% + 尾 40%」保留，中间截断。 */
export const SUMMARY_CONTEXT_CHAR_BUDGET = 14000;

export type SummaryProducer = 'rule' | 'local-model' | 'cloud-model';

export interface SummaryOutcome {
  summary: SummaryResult;
  usedModel: SummaryProducer;
  /** 降级或部分失败的原因；正常路径为 undefined。 */
  warning?: string;
}

const SYSTEM_PROMPT = [
  '你是聊天记录结构化摘要器。只输出一个 JSON 对象，不要输出解释、前后缀或代码块标记。',
  '',
  '输出字段（缺什么就留空数组/空字符串，绝不编造）：',
  '{',
  '  "brief": "一句话说明这次沟通的结果",',
  '  "keyPoints": ["关键信息，每条一句话"],',
  '  "decisions": ["已达成的决定或结论"],',
  '  "todos": [{"text":"要做的事","dueAt":"YYYY-MM-DD","owner":"负责人","segmentId":"片段id"}],',
  '  "amounts": [{"value":12.5,"currency":"CNY","note":"口径说明","context":"原文出处","segmentId":"片段id"}],',
  '  "commitments": [{"text":"谁的什么承诺","owner":"承诺人","dueAt":"YYYY-MM-DD","segmentId":"片段id"}],',
  '  "citations": [{"segmentId":"片段id","quote":"原文摘录"}]',
  '}',
  '',
  '硬规则：',
  '1. 日期必须是绝对值 YYYY-MM-DD；原文说“明天”“下周”时，按会话时间换算，算不出就不填。',
  '2. segmentId 只能取用户消息里方括号中的 id，禁止自己编号。',
  '3. citations 最多 8 条，quote 必须是原文里连续出现的一段话。',
  '4. 促销、表情、无信息量的寒暄不要写进要点。',
  '5. 金额写数字，不要带单位和千分位；不确定口径时写进 note。'
].join('\n');

export interface BuiltPrompt {
  system: string;
  user: string;
  segmentIds: Set<string>;
  usedSegments: number;
  inputChars: number;
  truncated: boolean;
}

function formatLine(speaker: string, text: string, id: string): string {
  return `[${id}] ${speaker}：${text}`;
}

/** 超长会话：保留开头与结尾，中间丢弃，并标记 truncated。 */
function selectSegments(record: ConversationRecord, budget: number) {
  const ids = new Set<string>();
  if (record.segments.length === 0) return { lines: [] as string[], truncated: false };

  const head: string[] = [];
  const tail: string[] = [];
  let total = 0;
  let index = 0;
  // 先从头吃，最多到 60% 预算
  for (; index < record.segments.length; index += 1) {
    const segment = record.segments[index];
    const line = formatLine(segment.speaker, segment.text, segment.id);
    if (total + line.length > budget * 0.6) break;
    head.push(line);
    ids.add(segment.id);
    total += line.length;
  }
  // 再从尾部补到剩余预算
  for (let back = record.segments.length - 1; back > index; back -= 1) {
    const segment = record.segments[back];
    const line = formatLine(segment.speaker, segment.text, segment.id);
    if (total + line.length > budget) break;
    tail.unshift(line);
    ids.add(segment.id);
    total += line.length;
  }
  const truncated = ids.size < record.segments.length;
  return { lines: truncated ? [...head, `…（中间省略 ${record.segments.length - ids.size} 条）…`, ...tail] : [...head, ...tail], truncated };
}

export function buildSummaryPrompt(record: ConversationRecord, privacy: PrivacySettings): BuiltPrompt {
  const { lines, truncated } = selectSegments(record, SUMMARY_CONTEXT_CHAR_BUDGET);
  const segmentIds = new Set(record.segments.map((segment) => segment.id));
  const redacted = lines
    .map((line) => redactByLevel(line, privacy.redaction, privacy.customWords))
    .join('\n');
  const meta = [
    `会话标题：${record.title}`,
    `参与人：${record.participants.join('、') || '未知'}`,
    record.startedAt ? `开始时间：${record.startedAt}` : '',
    record.endedAt ? `结束时间：${record.endedAt}` : '',
    `消息条数：${record.segments.length}`
  ]
    .filter(Boolean)
    .join('\n');

  return {
    system: SYSTEM_PROMPT,
    user: `${meta}\n\n聊天片段（方括号内是片段 id）：\n${redacted}`,
    segmentIds,
    usedSegments: lines.length,
    inputChars: redacted.length,
    truncated
  };
}

/** 从模型输出里抠出 JSON：容忍 ```json 包裹、前后寒暄、尾随逗号。 */
export function parseSummaryPayload(text: string): Record<string, unknown> {
  let body = text.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new ModelError('模型没有返回 JSON 对象', 'BAD_JSON');
  }
  body = body.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
  try {
    const parsed = JSON.parse(body) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new ModelError('模型返回的 JSON 无法解析', 'BAD_JSON');
  }
}

export interface GenerateSummaryInput {
  record: ConversationRecord;
  settings?: ModelSettings;
  onProgress?: (progress: number, label: string) => void;
  fetchImpl?: FetchLike;
  now?: string;
}

/**
 * 生成摘要主入口。永不抛错：最差也会返回规则摘要 + warning。
 */
export async function generateSummary(input: GenerateSummaryInput): Promise<SummaryOutcome> {
  const { record, onProgress } = input;
  const settings = input.settings ?? loadModelSettings();
  const privacy = loadPrivacySettings();
  const cost = loadCostSettings();
  const now = input.now ?? new Date().toISOString();

  const fallbackRule = (warning?: string): SummaryOutcome => ({
    summary: summarizeConversation(record),
    usedModel: 'rule',
    warning
  });

  if (!settings.enabled) return fallbackRule();

  onProgress?.(20, '整理上下文');
  const prompt = buildSummaryPrompt(record, privacy);

  let target: 'local' | 'cloud' | 'rule' = settings.active;
  let warning: string | undefined;

  // 云开关关闭时不允许把内容发出去，直接降本地
  if (target === 'cloud' && !privacy.cloudEnabled) {
    target = 'local';
    warning = '未开启云端授权，本次用本地模型';
  }

  // 预算闸门
  if (target === 'cloud') {
    const gate = gateCloudCall(prompt.system + prompt.user, loadUsage(), cost, {
      maxOutputTokens: settings.cloud.maxOutputTokens,
      nowIso: now
    });
    if (!gate.allowed) {
      warning = gate.reason;
      target = settings.fallbackToLocal ? 'local' : 'rule';
    }
  }

  if (target === 'rule') return fallbackRule(warning);

  const messages: ChatMessage[] = [
    { role: 'system', content: prompt.system },
    { role: 'user', content: prompt.user }
  ];

  const attempt = async (kind: 'local' | 'cloud') => {
    onProgress?.(kind === 'cloud' ? 45 : 55, kind === 'cloud' ? '云端模型生成摘要' : '本地模型生成摘要');
    const startedAt = Date.now();
    const result = await chatComplete({ settings, kind, messages, fetchImpl: input.fetchImpl });
    appendUsage({
      at: now,
      kind,
      model: result.model,
      purpose: 'summary',
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens
    });
    const parsed = parseSummaryPayload(result.text);
    const { summary } = normalizeSummary(parsed, {
      conversationId: record.id,
      segmentIds: prompt.segmentIds,
      now
    });
    const enriched: SummaryResult = {
      ...summary,
      promptVersion: SUMMARY_PROMPT_VERSION,
      generatedAt: now,
      meta: {
        source: kind === 'cloud' ? 'cloud-model' : 'local-model',
        model: result.model,
        promptVersion: SUMMARY_PROMPT_VERSION,
        inputChars: prompt.inputChars,
        promptTokens: result.usage.promptTokens || estimateTokens(prompt.user),
        completionTokens: result.usage.completionTokens || estimateTokens(result.text),
        durationMs: Date.now() - startedAt,
        truncated: prompt.truncated,
        contentFingerprint: fingerprintSegments(
          record.segments.map((segment) => ({ id: segment.id, text: segment.text }))
        )
      }
    };
    return enriched;
  };

  try {
    const summary = await attempt(target);
    onProgress?.(100, '完成');
    return { summary, usedModel: target === 'cloud' ? 'cloud-model' : 'local-model', warning };
  } catch (error) {
    const reason = error instanceof Error ? error.message : '未知错误';
    const fallbackWarning = warning ? `${warning}；${reason}` : reason;

    if (target === 'cloud' && settings.fallbackToLocal) {
      try {
        onProgress?.(60, '云端失败，改用本地模型');
        const summary = await attempt('local');
        onProgress?.(100, '完成');
        return { summary, usedModel: 'local-model', warning: `${fallbackWarning}（已改用本地模型）` };
      } catch (localError) {
        const localReason = localError instanceof Error ? localError.message : '未知错误';
        return fallbackRule(`${fallbackWarning}；本地模型也失败：${localReason}`);
      }
    }

    if (!settings.fallbackToRule) {
      // 用户明确关掉兜底时，仍然给规则摘要，但把错误带出去让界面提示
      return fallbackRule(fallbackWarning);
    }
    return fallbackRule(fallbackWarning);
  }
}
