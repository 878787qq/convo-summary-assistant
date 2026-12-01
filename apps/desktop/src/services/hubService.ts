import { answerQuestion, resolveDueDate, type QaAnswer } from '@convo/agents';
import { buildIndex, searchIndex } from '@convo/rag';
import type { Citation, ConversationRecord, SummaryResult, TaskItem } from '@convo/shared';
import { askLocalModel } from './llmService';
import { generateSummary } from './summaryEngine';
import { tokenize } from '@convo/rag';

export type QuestionIntent = 'meta' | 'task' | 'general';

const META_PATTERNS = [
  /^你好|^您好|^嗨|^哈喽|^hello|^hi\b/i,
  /你是谁|你叫什么|你的名字|介绍(一下)?你自己|自我介绍/,
  /你能做什么|你有什么功能|你会什么|你能干什么|怎么用|使用说明|帮助我什么/,
  /能做到什么|可以做(些)?什么|能够做(些)?什么|有哪些功能|都有什么功能/,
  /能读取|可读取|能访问|能看(到|见)?(什么|哪些)|能了解(什么|哪些)|接口(有)?哪些|有哪些接口|数据源|数据来源|能查(询)?(什么|哪些)|资料(有)?哪些/
];
const TASK_PATTERN = /未做|没做|待办|任务|要做|还有哪些事|需要我做|todo|安排了什么|截止日期|截止时间的/i;

/** 创建待办的动作命令：必须带明确的创建动词，避免把「有哪些待办」这类查询误判成动作。 */
const CREATE_TASK_RE = /^(?:请|帮我|麻烦|帮忙)?\s*(?:创建|新建|添加|新增|加|建)\s*(?:一个|一条|个)?\s*(?:待办|任务|事项|todo)\s*[:：]?\s*([\s\S]+)$/i;
const CREATE_TASK_LOOSE_RE = /^(?:请|帮我|麻烦|帮忙)?\s*(?:把|将)\s*([\s\S]+?)\s*(?:加入|加到|放进|添加到)\s*(?:待办|任务|事项|todo)\s*$/i;
const OWNER_RE = /(?:负责人|责任人|由)\s*([\u4e00-\u9fa5]{2,4})(?:\s*负责|\s*跟进)?/;
const DATE_WORD_RE = /今天|今日|明天|明日|后天|下下周[一二三四五六日天]|下周[一二三四五六日天]?|本周[一二三四五六日天]?|周[一二三四五六日天]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}-\d{1,2}-\d{1,2}/;

export interface CreateTaskCommand {
  title: string;
  dueAt?: string;
  owner?: string;
  /** 原话，写入 task.source.quote 供追溯。 */
  quote: string;
}

/**
 * 从用户原话里解析「创建待办」动作。只识别创建命令，普通查询/闲聊返回 null。
 * 日期用 @convo/agents 的 resolveDueDate 归一成绝对日期；负责人只在显式出现时提取。
 */
export function parseCreateTaskCommand(question: string): CreateTaskCommand | null {
  const trimmed = question.trim();
  const strict = trimmed.match(CREATE_TASK_RE);
  const loose = strict ? null : trimmed.match(CREATE_TASK_LOOSE_RE);
  if (!strict && !loose) return null;

  let payload = (strict ? strict[1] : loose?.[1] ?? '').trim();
  if (!payload) return null;

  let dueAt: string | undefined;
  const dateMatch = payload.match(DATE_WORD_RE);
  if (dateMatch) {
    dueAt = resolveDueDate(dateMatch[0]);
    payload = payload.replace(dateMatch[0], ' ');
  }

  let owner: string | undefined;
  const ownerMatch = payload.match(OWNER_RE);
  if (ownerMatch) {
    owner = ownerMatch[1];
    payload = payload.replace(ownerMatch[0], ' ');
  }

  const title = payload
    .replace(/^[\s,，。.、:：;；!！?？]+|[\s,，。.、:：;；!！?？]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title) return null;
  return { title, ...(dueAt ? { dueAt } : {}), ...(owner ? { owner } : {}), quote: trimmed };
}

/** 把一次创建动作的结果渲染成给用户的确认答复，不附引用、置信度满值。 */
export function formatCreateTaskAnswer(
  title: string,
  duplicate: boolean,
  dueAt?: string,
  owner?: string
): string {
  const meta = [dueAt ? `截止 ${dueAt}` : '', owner ? `负责人 ${owner}` : ''].filter(Boolean).join('，');
  const suffix = meta ? `（${meta}）` : '';
  return duplicate
    ? `「${title}」已在任务中心，未重复创建${suffix}。`
    : `已创建待办「${title}」${suffix}，已加入任务中心。`;
}

/** 区分元问题（问助手自身）、任务查询、其他资料查询。 */
export function classifyIntent(question: string): QuestionIntent {
  const trimmed = question.trim();
  if (META_PATTERNS.some((pattern) => pattern.test(trimmed))) return 'meta';
  if (TASK_PATTERN.test(trimmed)) return 'task';
  return 'general';
}

/** 元问题不查资料、不调模型，直接用固定回答。 */
export function metaAnswer(): QaAnswer {
  return {
    answer: [
      '我是 Convo Insight 的本地离线问答助手，回答由本机模型生成并附原文片段供核对，全程不联网。',
      '我能读取的资料来自你已导入的聊天记录与通话记录，具体包括四类：',
      '1. 聊天与通话的原文片段（可从中回答某件事说了什么、谁说的）；',
      '2. 摘要里抽取的金额、结论/决定、承诺；',
      '3. 待办事项与截止日期；',
      '4. 任务中心的未完成任务。',
      '你还可以直接让我列出某个人说过的话，例如“李琪骏说过什么”；如果说“我/他”这种指代不明确，我会先问清楚你指谁。',
      '也可以让我创建待办，例如“帮我创建待办：发工资，下周五，负责人张三”，我会写进任务中心。',
      '待办的状态变更也是直接执行而非生成文字：例如“将待办：发工资标记已完成”“把待办：报税作废”“将待办：交房租改期到明天”；我会改完再按任务中心的真实状态回答，找不到或有多条同名时会先说明，不会假称已完成。',
      '也可以让我删除某条会话，例如“删除与李琪骏的微信聊天记录”；确认后会把应用内会话与对应导出文件夹一起移入回收站（会话列表里的删除键只删应用内记录）。',
      '删除前我会先到磁盘上核验导出目录：确认文件夹存在、里面有聊天记录.json、正文里确实出现这个名字，再报出依据；会话已经删过但文件夹还在时，可以只删文件夹。',
      '目前没有对外的数据接口，也不会访问网络或本机上未导入的其他数据。',
      '你可以直接问我：某件事的金额、结论、谁承诺了什么，或我还有哪些未完成的待办。'
    ].join('\n'),
    confidence: 1,
    citations: []
  };
}

function overlaps(questionTerms: string[], text: string): boolean {
  if (questionTerms.length === 0) return false;
  const lowered = text.toLowerCase();
  return questionTerms.some((term) => term.length >= 2 && lowered.includes(term));
}

export interface ProcessResult {
  summary: SummaryResult;
  chunkCount: number;
  /** 实际产出这条摘要的是谁：规则 / 本地模型 / 云端模型。 */
  usedModel?: 'rule' | 'local-model' | 'cloud-model';
  /** 降级原因（例如云端额度用尽），界面提示用。 */
  warning?: string;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export async function processRecord(
  record: ConversationRecord,
  onProgress: (progress: number, label: string) => void
): Promise<ProcessResult> {
  onProgress(12, '读取内容');
  await sleep(160);
  onProgress(38, '本地转写与切片');
  await sleep(220);
  // 摘要走模型引擎：未启用模型或调用失败时自动回退规则摘要，
  // warning 会带回界面，让用户知道这条摘要不是模型生成的。
  const outcome = await generateSummary({ record, onProgress: (progress, label) => onProgress(progress, label) });
  onProgress(92, '建立检索索引');
  const index = buildIndex([record]);
  await sleep(120);
  onProgress(100, '完成');
  return {
    summary: outcome.summary,
    chunkCount: index.chunks.length,
    usedModel: outcome.usedModel,
    warning: outcome.warning
  };
}

/** 保留旧入口，仅供浏览器预览/兼容旧测试；桌面端走本地模型。 */
export function askWithRag(
  question: string,
  records: ConversationRecord[],
  summaries: SummaryResult[]
): QaAnswer {
  const index = buildIndex(records);
  const hits = searchIndex(index, question, 3);
  const answer = answerQuestion(question, records, summaries);
  if (hits.length === 0) return answer;
  const related = hits
    .map((hit) => `相关片段：${hit.chunk.text.slice(0, 92)}`)
    .join(' | ');
  return { ...answer, answer: `${answer.answer} ${related}` };
}

function clip(value: string, max = 120): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** 把聊天片段、摘要字段和任务中心拼成本地模型可读的证据材料。 */
export function buildLocalContext(
  question: string,
  records: ConversationRecord[],
  summaries: SummaryResult[],
  tasks: TaskItem[]
): { context: string; citations: Citation[]; matchScore: number; hasEvidence: boolean } {
  const intent = classifyIntent(question);
  if (intent === 'meta') {
    return { context: '', citations: [], matchScore: 1, hasEvidence: false };
  }

  const terms = tokenize(question);
  const hits = searchIndex(buildIndex(records), question, 6);
  const snippets = hits.map(
    (hit, index) => `[片段${index + 1}] ${clip(hit.chunk.text, 260)}`
  );

  const structured: string[] = [];
  const structuredCitations: Citation[] = [];
  summaries.forEach((summary) => {
    const title = records.find((record) => record.id === summary.conversationId)?.title ?? summary.conversationId;
    summary.todos.forEach((todo) => {
      if (!overlaps(terms, todo.text) && intent !== 'task') return;
      const due = todo.dueAt ? `，截止 ${todo.dueAt}` : '';
      const owner = todo.owner ? `，负责人 ${todo.owner}` : '';
      structured.push(`- 待办（${title}${due}${owner}）：${clip(todo.text, 120)}`);
      if (todo.segmentId) structuredCitations.push({ segmentId: todo.segmentId, quote: clip(todo.text, 76) });
    });
    summary.commitments.forEach((item) => {
      if (!overlaps(terms, item.text) && intent !== 'task') return;
      structured.push(`- 承诺（${title}${item.dueAt ? `，截止 ${item.dueAt}` : ''}）：${clip(item.text, 120)}`);
    });
    summary.decisions.forEach((item) => {
      if (!overlaps(terms, item)) return;
      structured.push(`- 决定（${title}）：${clip(item, 120)}`);
    });
    summary.amounts.forEach((item) => {
      if (!overlaps(terms, item.context) && !overlaps(terms, String(item.value))) return;
      structured.push(
      `- 金额（${title}）：${item.value} ${item.currency}${item.note ? `（${item.note}）` : ''}；${clip(item.context, 120)}`
    );
    });
  });

  const openTasks = tasks
    .filter((task) => task.status === 'open')
    .filter((task) => intent === 'task' || overlaps(terms, `${task.title} ${task.notes ?? ''}`))
    .slice(0, 40)
    .map((task) => {
      const due = task.dueAt ? `，截止 ${task.dueAt}` : '';
      const owner = task.owner ? `，负责人 ${task.owner}` : '';
      const notes = task.notes ? `；备注 ${clip(task.notes, 60)}` : '';
      return `- ${clip(task.title, 100)}${due}${owner}${notes}`;
    });

  const hasEvidence = hits.length > 0 || structured.length > 0 || openTasks.length > 0;
  const context = [
    `【聊天片段】\n${snippets.join('\n') || '（无）'}`,
    `【结构化摘要】\n${structured.slice(0, 60).join('\n') || '（无）'}`,
    `【未完成待办】\n${openTasks.join('\n') || '（无）'}`
  ].join('\n\n');

  const citations = [
    ...hits.slice(0, 5).map((hit) => ({
      segmentId: hit.chunk.segmentIds[0] ?? hit.chunk.id,
      quote: clip(hit.chunk.text, 76)
    })),
    ...structuredCitations.slice(0, 5)
  ].slice(0, 8);

  const matchScore = hits.length > 0 ? Math.min(0.95, 0.35 + hits[0].score * 0.5) : 0;
  return { context, citations, matchScore, hasEvidence };
}

/** 桌面端问答：检索证据后交给本机 llama.cpp 生成，失败时不回退到假答案。 */
export async function askWithLocalModel(
  question: string,
  records: ConversationRecord[],
  summaries: SummaryResult[],
  tasks: TaskItem[],
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
): Promise<QaAnswer> {
  if (classifyIntent(question) === 'meta') return metaAnswer();

  const { context, citations, matchScore, hasEvidence } = buildLocalContext(question, records, summaries, tasks);
  if (!hasEvidence) {
    return {
      answer: '知识库中没有与这个问题相关的信息。请换一种更具体的问法，或先导入包含相关内容的聊天记录。',
      confidence: 0,
      citations: []
    };
  }
  try {
    const answer = await askLocalModel(question, context, history);
    return { answer, confidence: matchScore, citations };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      answer: `本地模型暂时无法回答（${detail}）。请确认模型已启动；若无匹配资料，可换一种更具体的问法。`,
      confidence: 0,
      citations: []
    };
  }
}
