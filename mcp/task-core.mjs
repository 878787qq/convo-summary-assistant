/**
 * 本地任务工具层（MCP 侧纯 JS 实现，零依赖）。
 *
 * 语义与 packages/agents/src/taskTools.ts 严格对齐：同一份 tasks.json、
 * 同一套去重三查 / 绝对日期 / 状态机。tests/unit/task-mcp.test.ts 会用
 * 同一组输入交叉验证两侧结果，防止两份实现漂移。
 *
 * 全程只操作内存与本机文件，不发起任何网络请求。
 */
import { SCHEMA_VERSION } from './task-store.mjs';

const S = { type: 'string' };
const B = { type: 'boolean' };
const N = { type: 'number' };

function schema(properties, required = []) {
  return { type: 'object', properties, required };
}

/** 智能体可见的工具清单；与 @convo/shared 的 TASK_TOOL_NAMES 一一对应。 */
export const TASK_TOOL_DEFINITIONS = [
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

export const TASK_TOOL_NAMES = TASK_TOOL_DEFINITIONS.map((item) => item.name);

/* ---------------- 与 TS 一致的哈希 / 归一化 ---------------- */

export function simpleHash(input) {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function normalizeTitle(value) {
  return (value ?? '')
    .replace(/[\s，。！？、；：·「」『』“”‘’（）【】\[\]{}.,!?;:'"()\-—_\/\\]/g, '')
    .toLowerCase();
}

export function taskFingerprint(input) {
  return simpleHash([(input.project ?? 'inbox').trim(), normalizeTitle(input.title ?? '')].join('|'));
}

/* ---------------- 日期：相对表达一律转成绝对日期 ---------------- */

const WEEKDAYS = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0,
  '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 0
};

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfDay(base) {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate());
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function resolveDueDate(value, base = new Date()) {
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

/* ---------------- 工具箱 ---------------- */

function taskMatchesKeyword(task, needle) {
  return [task.title, task.notes, task.owner, task.source?.quote, task.source?.speaker,
    task.source?.conversationTitle]
    .some((value) => (value ?? '').toLowerCase().includes(needle.toLowerCase()));
}

function keywordScore(task, needle) {
  let score = 0;
  if (task.title.toLowerCase().includes(needle)) score += 3;
  if ((task.notes ?? '').toLowerCase().includes(needle)) score += 2;
  if ((task.source?.quote ?? '').toLowerCase().includes(needle)) score += 1;
  return score;
}

function asText(value) {
  return typeof value === 'string' ? value : '';
}

function asNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export class TaskCore {
  constructor(tasks = [], options = {}) {
    this.tasks = [...tasks];
    this.now = options.now ?? (() => new Date().toISOString());
    this.makeId = options.makeId ?? (() =>
      `task_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
    this.baseDate = options.baseDate ?? new Date();
    this.changed = false;
  }

  all() {
    return this.tasks.slice();
  }

  listProjects() {
    const groups = new Map();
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

  matches(task, query) {
    if (query.project && task.project !== query.project) return false;
    if (query.dueBefore && task.dueAt && task.dueAt > query.dueBefore) return false;
    if (query.keyword && !taskMatchesKeyword(task, query.keyword)) return false;
    if (!query.includeVoid && task.status === 'void' && query.status !== 'void') return false;
    return true;
  }

  query(statuses, query, order) {
    const filtered = this.tasks.filter((task) => statuses.includes(task.status) && this.matches(task, query));
    filtered.sort((a, b) => {
      if (order === 'completed') return (b.completedAt ?? '').localeCompare(a.completedAt ?? '');
      if (a.dueAt && b.dueAt) return a.dueAt.localeCompare(b.dueAt) || a.createdAt.localeCompare(b.createdAt);
      if (a.dueAt) return -1;
      if (b.dueAt) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    });
    return query.limit && query.limit > 0 ? filtered.slice(0, query.limit) : filtered;
  }

  listOpenTasks(query = {}) {
    return this.query(['open'], query, 'due');
  }

  listCompletedTasks(query = {}) {
    return this.query(['done'], query, 'completed');
  }

  searchTasks(keyword, options = {}) {
    const needle = keyword.trim().toLowerCase();
    if (!needle) return [];
    const hits = this.tasks.filter((task) =>
      (task.status !== 'void' || options.includeVoid) && taskMatchesKeyword(task, needle));
    hits.sort((a, b) => keywordScore(b, needle) - keywordScore(a, needle));
    return options.limit && options.limit > 0 ? hits.slice(0, options.limit) : hits;
  }

  findDuplicate(input) {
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
      if (similar) return { task: similar, matchedBy: similar.status === 'done' ? 'completed' : 'keyword' };
    }
    return null;
  }

  createTask(input) {
    const title = (input.title ?? '').trim();
    if (!title) throw new Error('任务标题不能为空');
    const normalized = {
      ...input,
      title,
      project: (input.project ?? 'inbox').trim() || 'inbox',
      dueAt: resolveDueDate(input.dueAt, this.baseDate)
    };
    const existing = this.findDuplicate(normalized);
    if (existing) return { task: existing.task, duplicate: true, matchedBy: existing.matchedBy };

    const stamp = this.now();
    const task = {
      id: this.makeId(),
      title,
      status: 'open',
      project: normalized.project,
      fingerprint: taskFingerprint(normalized),
      createdAt: stamp,
      updatedAt: stamp
    };
    if (normalized.dueAt) task.dueAt = normalized.dueAt;
    if (normalized.owner) task.owner = normalized.owner;
    if (normalized.notes) task.notes = normalized.notes;
    if (normalized.source) task.source = normalized.source;
    this.tasks.push(task);
    this.changed = true;
    return { task, duplicate: false, matchedBy: 'none' };
  }

  mutate(id, patch) {
    const index = this.tasks.findIndex((task) => task.id === id);
    if (index < 0) return null;
    const next = { ...this.tasks[index], ...patch, updatedAt: this.now() };
    this.tasks[index] = next;
    this.changed = true;
    return next;
  }

  completeTask(id) {
    const current = this.tasks.find((task) => task.id === id);
    if (!current || current.status === 'void') return null;
    if (current.status === 'done') return current;
    return this.mutate(id, { status: 'done', completedAt: this.now() });
  }

  voidTask(id, reason) {
    const current = this.tasks.find((task) => task.id === id);
    if (!current || current.status === 'void') return null;
    return this.mutate(id, { status: 'void', voidReason: reason });
  }

  rescheduleTask(id, dueAt) {
    const current = this.tasks.find((task) => task.id === id);
    if (!current || current.status === 'void') return null;
    const resolved = resolveDueDate(dueAt, this.baseDate);
    if (!resolved) return null;
    return this.mutate(id, { dueAt: resolved });
  }

  /** 衔接校验：旧的未完成项必须仍在、已完成或已作废，不允许凭空消失。 */
  reconcile(previousOpenIds) {
    const report = { stillOpen: [], completed: [], voided: [], missing: [] };
    for (const id of previousOpenIds) {
      const task = this.tasks.find((item) => item.id === id);
      if (!task) report.missing.push(id);
      else if (task.status === 'open') report.stillOpen.push(id);
      else if (task.status === 'done') report.completed.push(id);
      else report.voided.push(id);
    }
    return report;
  }

  dispatch(name, args = {}) {
    switch (name) {
      case 'list_task_projects':
        return this.listProjects();
      case 'list_open_tasks':
        return this.listOpenTasks({
          project: asText(args.project) || undefined,
          keyword: asText(args.keyword) || undefined,
          dueBefore: asText(args.dueBefore) || undefined,
          limit: asNumber(args.limit)
        });
      case 'list_completed_tasks':
        return this.listCompletedTasks({
          project: asText(args.project) || undefined,
          keyword: asText(args.keyword) || undefined,
          limit: asNumber(args.limit)
        });
      case 'search_tasks':
        return this.searchTasks(asText(args.keyword), {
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
        return this.createTask({
          title: asText(args.title),
          dueAt: asText(args.dueAt) || undefined,
          owner: asText(args.owner) || undefined,
          project: asText(args.project) || undefined,
          notes: asText(args.notes) || undefined,
          source
        });
      }
      case 'complete_task':
        return this.completeTask(asText(args.id));
      case 'void_task':
        return this.voidTask(asText(args.id), asText(args.reason));
      case 'reschedule_task':
        return this.rescheduleTask(asText(args.id), asText(args.dueAt));
      default:
        throw new Error(`未知任务工具：${String(name)}`);
    }
  }
}

/** 每次调用都基于传入的最新 store；写操作返回新 store 供调用方落盘。 */
export function runTool(store, name, args = {}, options = {}) {
  const core = new TaskCore(store.tasks ?? [], options);
  const result = core.dispatch(name, args);
  return {
    store: {
      schemaVersion: SCHEMA_VERSION,
      updatedAt: core.changed ? core.now() : (store.updatedAt ?? ''),
      tasks: core.all()
    },
    result,
    changed: core.changed
  };
}
