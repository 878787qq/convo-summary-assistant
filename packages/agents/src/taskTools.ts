import {
  createId,
  simpleHash,
  type ConversationRecord,
  type CreateTaskInput,
  type SummaryResult,
  type TaskItem,
  type TaskProject,
  type TaskQuery,
  type TaskStatus,
  type TaskToolName,
  type TaskSource
} from '@convo/shared';

/**
 * 本地任务工具层。
 *
 * 把「列项目 / 查未完成 / 查已完成 / 搜任务 / 新建与完成」这五类能力实现成
 * 一组带 JSON Schema 的 typed 工具，供软件内部或本地 stdio MCP 调用。
 * 全程只在内存与本机存储之间读写，不发起任何网络请求。
 */

export interface TaskToolDefinition {
  name: TaskToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

const S = { type: 'string' };
const B = { type: 'boolean' };
const N = { type: 'number' };

function schema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required };
}

/** 智能体可见的工具清单。schema 与 runTaskTool 的参数一一对应。 */
export const TASK_TOOL_DEFINITIONS: TaskToolDefinition[] = [
  {
    name: 'list_task_projects',
    description: '列出本机所有任务清单（按会话或自建清单分组）及未完成/已完成数量。',
    inputSchema: schema({})
  },
  {
    name: 'list_open_tasks',
    description: '查询未完成任务，按绝对截止日期升序；可按清单、关键词、截止日筛选。',
    inputSchema: schema({ project: S, keyword: S, dueBefore: S, limit: N })
  },
  {
    name: 'list_completed_tasks',
    description: '查询已完成任务，按完成时间倒序；用于去重与状态回写。',
    inputSchema: schema({ project: S, keyword: S, limit: N })
  },
  {
    name: 'search_tasks',
    description: '跨清单关键词检索任务，命中标题、备注、负责人或通知原文。',
    inputSchema: schema({ keyword: S, includeVoid: B, limit: N }, ['keyword'])
  },
  {
    name: 'create_task',
    description: '新建任务。自动做未完成/已完成/关键词三查去重；相对日期转成绝对日期；重复时返回既有任务。',
    inputSchema: schema(
      { title: S, dueAt: S, owner: S, project: S, notes: S, quote: S, conversationId: S, segmentId: S },
      ['title']
    )
  },
  {
    name: 'complete_task',
    description: '把任务标记为已完成，写入完成时间；重复调用是幂等的。',
    inputSchema: schema({ id: S }, ['id'])
  },
  {
    name: 'void_task',
    description: '把任务标记为作废（澄清误传、范围外等），必须给出原因。',
    inputSchema: schema({ id: S, reason: S }, ['id', 'reason'])
  },
  {
    name: 'reschedule_task',
    description: '修改任务截止日期；相对日期转成绝对日期。同一事项改期不新建任务。',
    inputSchema: schema({ id: S, dueAt: S }, ['id', 'dueAt'])
  }
];

/* ---------------- 日期：相对表达一律转成绝对日期 ---------------- */

const WEEKDAYS: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0,
  '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 0
};

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfDay(base: Date): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate());
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

/**
 * 把「明天」「下周三」「11月28日」等转成 YYYY-MM-DD。
 * 无法确定的表达返回 undefined——宁可没有日期，也不写一个会过期的相对词。
 */
export function resolveDueDate(value: string | undefined, base: Date = new Date()): string | undefined {
  const raw = (value ?? '').trim();
  if (!raw) return undefined;

  const iso = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return `${iso[1]}-${pad(Number(iso[2]))}-${pad(Number(iso[3]))}`;

  const monthDay = raw.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      let candidate = new Date(base.getFullYear(), month - 1, day);
      if (candidate < startOfDay(base)) candidate = new Date(base.getFullYear() + 1, month - 1, day);
      return formatDate(candidate);
    }
  }

  const today = startOfDay(base);
  if (/今天|今日|本日/.test(raw)) return formatDate(today);
  if (/明天|明日/.test(raw)) return formatDate(addDays(today, 1));
  if (/后天/.test(raw)) return formatDate(addDays(today, 2));

  const week = raw.match(/(下周|下星期|下礼拜|本周|这周|周|星期|礼拜)([一二三四五六日天1-7])/);
  if (week) {
    const target = WEEKDAYS[week[2]];
    if (target === undefined) return undefined;
    const offsetFromMonday = (target + 6) % 7;
    if (/^下/.test(week[1])) {
      const thisMonday = addDays(today, -((today.getDay() + 6) % 7));
      return formatDate(addDays(addDays(thisMonday, 7), offsetFromMonday));
    }
    const delta = (target - today.getDay() + 7) % 7;
    return formatDate(addDays(today, delta));
  }

  return undefined;
}

/* ---------------- 去重 ---------------- */

export function normalizeTitle(value: string): string {
  return value
    .replace(/[\s，。！？、；：·「」『』“”‘’（）【】\[\]{}.,!?;:'"()\-—_\/\\]/g, '')
    .toLowerCase();
}

/** 指纹只按清单 + 归一化标题，不含日期：同一事项改期仍是同一条任务。 */
export function taskFingerprint(input: Pick<CreateTaskInput, 'title' | 'project'>): string {
  return simpleHash([(input.project ?? 'inbox').trim(), normalizeTitle(input.title ?? '')].join('|'));
}

export type DuplicateMatch = 'fingerprint' | 'keyword' | 'completed';

export interface CreateTaskResult {
  task: TaskItem;
  duplicate: boolean;
  matchedBy: DuplicateMatch | 'none';
}

/* ---------------- 工具箱 ---------------- */

export interface TaskToolboxOptions {
  tasks?: TaskItem[];
  /** 每次写入后回调，由调用方决定落到 localStorage / IndexedDB / 文件。 */
  onChange?: (tasks: TaskItem[]) => void;
  now?: () => string;
  makeId?: () => string;
  /** 相对日期换算基准，便于测试与「按导出时间解释」场景。 */
  baseDate?: Date;
}

export interface PromotionReport {
  created: TaskItem[];
  duplicates: CreateTaskResult[];
  skipped: string[];
}

export interface ReconcileReport {
  stillOpen: string[];
  completed: string[];
  voided: string[];
  /** 既不在库里、也没有完成/作废记录：衔接校验不允许出现非空。 */
  missing: string[];
}

export class TaskToolbox {
  private tasks: TaskItem[];
  private readonly onChange?: (tasks: TaskItem[]) => void;
  private readonly now: () => string;
  private readonly makeId: () => string;
  private readonly baseDate: Date;

  constructor(options: TaskToolboxOptions = {}) {
    this.tasks = [...(options.tasks ?? [])];
    this.onChange = options.onChange;
    this.now = options.now ?? (() => new Date().toISOString());
    this.makeId = options.makeId ?? (() => createId('task'));
    this.baseDate = options.baseDate ?? new Date();
  }

  all(): TaskItem[] {
    return this.tasks.slice();
  }

  private commit(): void {
    this.onChange?.(this.all());
  }

  /** 能力 1：列项目。 */
  listProjects(): TaskProject[] {
    const groups = new Map<string, TaskProject>();
    for (const task of this.tasks) {
      const entry = groups.get(task.project) ?? {
        id: task.project,
        title: task.source?.conversationTitle ?? task.project,
        openCount: 0,
        doneCount: 0
      };
      if (task.status === 'open') entry.openCount += 1;
      if (task.status === 'done') entry.doneCount += 1;
      groups.set(task.project, entry);
    }
    return [...groups.values()].sort((a, b) => b.openCount - a.openCount || a.id.localeCompare(b.id));
  }

  private matches(task: TaskItem, query: TaskQuery): boolean {
    if (query.project && task.project !== query.project) return false;
    if (query.dueBefore && task.dueAt && task.dueAt > query.dueBefore) return false;
    if (query.keyword && !taskMatchesKeyword(task, query.keyword)) return false;
    if (!query.includeVoid && task.status === 'void' && query.status !== 'void') return false;
    return true;
  }

  private query(statuses: TaskStatus[], query: TaskQuery, order: 'due' | 'completed'): TaskItem[] {
    const filtered = this.tasks.filter(
      (task) => statuses.includes(task.status) && this.matches(task, query)
    );
    filtered.sort((a, b) => {
      if (order === 'completed') return (b.completedAt ?? '').localeCompare(a.completedAt ?? '');
      if (a.dueAt && b.dueAt) return a.dueAt.localeCompare(b.dueAt) || a.createdAt.localeCompare(b.createdAt);
      if (a.dueAt) return -1;
      if (b.dueAt) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    });
    return query.limit && query.limit > 0 ? filtered.slice(0, query.limit) : filtered;
  }

  /** 能力 2：查未完成。 */
  listOpenTasks(query: TaskQuery = {}): TaskItem[] {
    return this.query(['open'], query, 'due');
  }

  /** 能力 3：查已完成。 */
  listCompletedTasks(query: TaskQuery = {}): TaskItem[] {
    return this.query(['done'], query, 'completed');
  }

  /** 能力 4：跨清单搜任务（未完成 + 已完成一起查，用于去重）。 */
  searchTasks(keyword: string, options: { includeVoid?: boolean; limit?: number } = {}): TaskItem[] {
    const needle = keyword.trim().toLowerCase();
    if (!needle) return [];
    const hits = this.tasks.filter(
      (task) =>
        (!task.status || task.status !== 'void' || options.includeVoid) &&
        taskMatchesKeyword(task, needle)
    );
    hits.sort((a, b) => keywordScore(b, needle) - keywordScore(a, needle));
    return options.limit && options.limit > 0 ? hits.slice(0, options.limit) : hits;
  }

  /** 三查：指纹 → 关键词 → 已完成；作废项允许重新建。 */
  private findDuplicate(input: CreateTaskInput): { task: TaskItem; matchedBy: DuplicateMatch } | null {
    const active = this.tasks.filter((task) => task.status !== 'void');
    const fingerprint = taskFingerprint(input);
    const exact = active.find((task) => task.fingerprint === fingerprint);
    if (exact) return { task: exact, matchedBy: exact.status === 'done' ? 'completed' : 'fingerprint' };

    const normalized = normalizeTitle(input.title);
    if (normalized.length >= 4) {
      const similar = active.find((task) => {
        const other = normalizeTitle(task.title);
        if (!other) return false;
        const shortest = Math.min(normalized.length, other.length);
        return shortest >= 6 && (normalized.includes(other) || other.includes(normalized));
      });
      if (similar) {
        return { task: similar, matchedBy: similar.status === 'done' ? 'completed' : 'keyword' };
      }
    }
    return null;
  }

  /** 能力 5a：新建任务（含去重三查）。 */
  createTask(input: CreateTaskInput): CreateTaskResult {
    const title = (input.title ?? '').trim();
    if (!title) throw new Error('任务标题不能为空');
    const normalized: CreateTaskInput = {
      ...input,
      title,
      project: (input.project ?? 'inbox').trim() || 'inbox',
      dueAt: resolveDueDate(input.dueAt, this.baseDate)
    };

    const existing = this.findDuplicate(normalized);
    if (existing) return { task: existing.task, duplicate: true, matchedBy: existing.matchedBy };

    const stamp = this.now();
    const task: TaskItem = {
      id: this.makeId(),
      title,
      status: 'open',
      project: normalized.project as string,
      fingerprint: taskFingerprint(normalized),
      createdAt: stamp,
      updatedAt: stamp
    };
    if (normalized.dueAt) task.dueAt = normalized.dueAt;
    if (normalized.owner) task.owner = normalized.owner;
    if (normalized.notes) task.notes = normalized.notes;
    if (normalized.source) task.source = normalized.source;
    this.tasks.push(task);
    this.commit();
    return { task, duplicate: false, matchedBy: 'none' };
  }

  private mutate(id: string, patch: Partial<TaskItem>): TaskItem | null {
    const index = this.tasks.findIndex((task) => task.id === id);
    if (index < 0) return null;
    const next: TaskItem = { ...this.tasks[index], ...patch, updatedAt: this.now() };
    this.tasks[index] = next;
    this.commit();
    return next;
  }

  /** 能力 5b：标记完成（幂等）。 */
  completeTask(id: string): TaskItem | null {
    const current = this.tasks.find((task) => task.id === id);
    if (!current || current.status === 'void') return null;
    if (current.status === 'done') return current;
    return this.mutate(id, { status: 'done', completedAt: this.now() });
  }

  voidTask(id: string, reason: string): TaskItem | null {
    const current = this.tasks.find((task) => task.id === id);
    if (!current || current.status === 'void') return null;
    return this.mutate(id, { status: 'void', voidReason: reason });
  }

  rescheduleTask(id: string, dueAt: string): TaskItem | null {
    const current = this.tasks.find((task) => task.id === id);
    if (!current || current.status === 'void') return null;
    const resolved = resolveDueDate(dueAt, this.baseDate);
    if (!resolved) return null;
    return this.mutate(id, { dueAt: resolved });
  }

  /**
   * 彻底删除一条任务实体（只允许删已作废项）。
   * 作废只是标记，误建或已撤回的事项需要能真正清掉；进行中的待办不允许直接删，
   * 必须先作废，避免任务中心里“点一下就没了”的误操作。
   */
  deleteTask(id: string): TaskItem | null {
    const index = this.tasks.findIndex((task) => task.id === id);
    if (index < 0) return null;
    if (this.tasks[index].status !== 'void') return null;
    const removed = this.tasks.splice(index, 1)[0];
    this.commit();
    return removed;
  }

  /** 撤销删除：把刚删掉的任务按原内容放回去（界面上的「撤销」）。 */
  restoreTask(task: TaskItem): TaskItem | null {
    if (!task || this.tasks.some((item) => item.id === task.id)) return null;
    this.tasks.push({ ...task });
    this.commit();
    return task;
  }

  /** 把摘要里的只读 todos 提升为可写任务，原文按 segmentId 逐字照抄。 */
  promoteFromSummary(summary: SummaryResult, records: ConversationRecord[] = []): PromotionReport {
    const report: PromotionReport = { created: [], duplicates: [], skipped: [] };
    const record = records.find((item) => item.id === summary.conversationId);
    const segments = records.flatMap((item) => item.segments);
    for (const todo of summary.todos) {
      const title = (todo.text ?? '').trim();
      if (!title) {
        report.skipped.push('(空标题)');
        continue;
      }
      const segment = todo.segmentId ? segments.find((item) => item.id === todo.segmentId) : undefined;
      const source: TaskSource = {
        conversationId: summary.conversationId,
        quote: segment?.text ?? title
      };
      if (record?.title) source.conversationTitle = record.title;
      if (todo.segmentId) source.segmentId = todo.segmentId;
      const speaker = segment?.speaker ?? todo.owner;
      if (speaker) source.speaker = speaker;
      if (segment?.startedAt) source.occurredAt = segment.startedAt;
      const result = this.createTask({
        title,
        dueAt: todo.dueAt,
        owner: todo.owner,
        project: summary.conversationId,
        source
      });
      if (result.duplicate) report.duplicates.push(result);
      else report.created.push(result.task);
    }
    return report;
  }

  /** 衔接校验：旧的未完成项必须仍在、已完成或已作废，不允许凭空消失。 */
  reconcile(previousOpenIds: string[]): ReconcileReport {
    const report: ReconcileReport = { stillOpen: [], completed: [], voided: [], missing: [] };
    for (const id of previousOpenIds) {
      const task = this.tasks.find((item) => item.id === id);
      if (!task) report.missing.push(id);
      else if (task.status === 'open') report.stillOpen.push(id);
      else if (task.status === 'done') report.completed.push(id);
      else report.voided.push(id);
    }
    return report;
  }
}

function taskMatchesKeyword(task: TaskItem, needle: string): boolean {
  return [task.title, task.notes, task.owner, task.source?.quote, task.source?.speaker, task.source?.conversationTitle]
    .some((value) => (value ?? '').toLowerCase().includes(needle.toLowerCase()));
}

function keywordScore(task: TaskItem, needle: string): number {
  let score = 0;
  if (task.title.toLowerCase().includes(needle)) score += 3;
  if ((task.notes ?? '').toLowerCase().includes(needle)) score += 2;
  if ((task.source?.quote ?? '').toLowerCase().includes(needle)) score += 1;
  return score;
}

/* ---------------- 统一 dispatch：智能体/MCP 只调这一个入口 ---------------- */

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function runTaskTool(toolbox: TaskToolbox, name: TaskToolName, args: Record<string, unknown> = {}): unknown {
  switch (name) {
    case 'list_task_projects':
      return toolbox.listProjects();
    case 'list_open_tasks':
      return toolbox.listOpenTasks({
        project: asText(args.project) || undefined,
        keyword: asText(args.keyword) || undefined,
        dueBefore: asText(args.dueBefore) || undefined,
        limit: asNumber(args.limit)
      });
    case 'list_completed_tasks':
      return toolbox.listCompletedTasks({
        project: asText(args.project) || undefined,
        keyword: asText(args.keyword) || undefined,
        limit: asNumber(args.limit)
      });
    case 'search_tasks':
      return toolbox.searchTasks(asText(args.keyword), {
        includeVoid: args.includeVoid === true,
        limit: asNumber(args.limit)
      });
    case 'create_task': {
      const quote = asText(args.quote);
      const source = quote || asText(args.conversationId)
        ? {
            conversationId: asText(args.conversationId) || 'manual',
            quote: quote || asText(args.title),
            ...(asText(args.segmentId) ? { segmentId: asText(args.segmentId) } : {})
          }
        : undefined;
      return toolbox.createTask({
        title: asText(args.title),
        dueAt: asText(args.dueAt) || undefined,
        owner: asText(args.owner) || undefined,
        project: asText(args.project) || undefined,
        notes: asText(args.notes) || undefined,
        source
      });
    }
    case 'complete_task':
      return toolbox.completeTask(asText(args.id));
    case 'void_task':
      return toolbox.voidTask(asText(args.id), asText(args.reason));
    case 'reschedule_task':
      return toolbox.rescheduleTask(asText(args.id), asText(args.dueAt));
    default:
      throw new Error(`未知任务工具：${String(name)}`);
  }
}
