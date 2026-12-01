/**
 * 待办的状态动作必须确定性执行，不能交给本地模型“生成一句已完成”。
 * 截图里的幻觉根因：创建待办有动作拦截，而“将待办：发工资标记已完成”没有，
 * 于是模型拿两条无关片段编出“已标记为已完成”，任务中心却没变。
 *
 * 这里只解析明确的动作句式；命中后由 App 调 TaskToolbox 真正写回 tasks.json，
 * 再用写回后的真实状态生成回答， citations 恒为空。
 */
import { resolveDueDate } from '@convo/agents';
import type { TaskItem, TaskStatus } from '@convo/shared';

export type TaskActionKind = 'complete' | 'void' | 'reschedule';

export interface TaskActionCommand {
  kind: TaskActionKind;
  /** 从原话里抽出的待办标题（可能带引号）。 */
  title: string;
  dueAt?: string;
  /** explicit：带「将/把/待办：/标记」等明确动作词；宽松句式只在命中已有任务时才认。 */
  explicit: boolean;
  /** 同名待办多选时，确认值里带上 id，保证确认的是用户点的那一条。 */
  taskId?: string;
}

export interface TaskActionPlan {
  kind: TaskActionKind;
  taskId: string;
  title: string;
  dueAt?: string;
  answer: string;
  clarificationOptions?: Array<{ label: string; value: string }>;
}

// 礼貌前缀整体可选；若把 ? 放在拼接处，只会作用于末尾的 \s*，前缀反而变成必填。
const LEAD = '(?:(?:请|帮我|麻烦|帮忙|帮)\\s*)?';
const STATE = '(?:已完成|完成|做完了|办完了)';
// “标记已作废”“标记成作废”“已作废”里的连接词不能吃进标题。
const MARK = '(?:标记(?:为|成|已)?|设置(?:为|成)?|设为|置为|改成|改为|置成)?';
const VOID_MARK = '(?:已\\s*)?(?:标记(?:为|成)?|设置(?:为|成)?|设为|置为|改成|改为)?(?:已\\s*)?';

// “将待办：发工资标记已完成” / “把发工资设为完成” / “标记完成 发工资”
const DONE_WITH_WORD = new RegExp(
  `^${LEAD}(?:将|把|给)\\s*(?:待办|任务|事项)?\\s*[:：]?\\s*(.+?)\\s*${MARK}\\s*${STATE}\\s*[。.！!?？]?$`,
  'i'
);
const DONE_WITH_COLON = new RegExp(
  `^${LEAD}(?:待办|任务|事项)\\s*[:：]\\s*(.+?)\\s*${MARK}\\s*${STATE}\\s*[。.！!?？]?$`,
  'i'
);
const DONE_WITH_VERB = new RegExp(
  `^${LEAD}(?:标记(?:完成)?|完成|做完)\\s*(?:待办|任务|事项)?\\s*[:：]?\\s*(.+?)\\s*[。.！!?？]?$`,
  'i'
);
// “发工资标记已完成” / “发工资设为已完成”：省掉“将/把”也很常见。
const DONE_SUFFIX = new RegExp(
  `^${LEAD}(.+?)\\s*(?:已\\s*)?(?:标记(?:为|成)?|设为|设置成|改成|改为|置为)\\s*${STATE}\\s*[。.！!?？]?$`,
  'i'
);
// “发工资已完成”只在能找到同名待办时当作动作，避免把陈述句当成指令。
const DONE_LOOSE = /^(.+?)\s*已(?:完成|做完|办完)\s*[。.！!?？]?$/;

const VOID_RE = new RegExp(
  `^${LEAD}(?:将|把)?\\s*(?:待办|任务|事项)\\s*[:：]?\\s*(.+?)\\s*${VOID_MARK}\\s*(?:作废|废弃|取消)\\s*[。.！!?？]?$`,
  'i'
);
// 省掉“待办：”的说法也要认，例如“发工资标记已作废”。
const VOID_SUFFIX = new RegExp(
  `^${LEAD}(.+?)\\s*${VOID_MARK}\\s*(?:作废|废弃)\\s*[。.！!?？]?$`,
  'i'
);

const RESCHEDULE_RE = new RegExp(
  `^${LEAD}(?:将|把)?\\s*(?:待办|任务|事项)\\s*[:：]?\\s*(.+?)\\s*(?:改期|延期|推迟|改到|移到|设到)\\s*(.+?)\\s*[。.！!?？]?$`,
  'i'
);

const CONFIRM_DONE_RE = /^确认将待办「(.+)」标记已完成(?:\s*\(#([^)]+)\))?$/;
const CONFIRM_VOID_RE = /^确认将待办「(.+)」作废(?:\s*\(#([^)]+)\))?$/;
const CONFIRM_RESCHEDULE_RE = /^确认将待办「(.+)」改期到 (.+?)(?:\s*\(#([^)]+)\))?$/;

/** 提问（“哪些待办完成了？”）不是动作，不能误触发状态写入。 */
function isQuestion(question: string): boolean {
  return /哪|什么|多少|是否|有没有|吗|呢|如何|怎么|为什么/.test(question);
}

function cleanTitle(value: string): string {
  return value.trim().replace(/^["'「『]|["'」』]$/g, '').trim();
}

export function confirmValue(
  kind: TaskActionKind,
  title: string,
  dueAt?: string,
  taskId?: string
): string {
  const suffix = taskId ? ` (#${taskId})` : '';
  if (kind === 'complete') return `确认将待办「${title}」标记已完成${suffix}`;
  if (kind === 'void') return `确认将待办「${title}」作废${suffix}`;
  return `确认将待办「${title}」改期到 ${dueAt ?? ''}${suffix}`;
}

/** 只解析句式，不碰任务列表；返回 null 表示应交给 RAG / 本地模型。 */
export function parseTaskActionCommand(question: string): TaskActionCommand | null {
  const trimmed = question.trim().replace(/\s+/g, ' ');
  if (!trimmed || isQuestion(trimmed)) return null;

  const explicitConfirm = parseConfirm(trimmed);
  if (explicitConfirm) return explicitConfirm;

  const reschedule = trimmed.match(RESCHEDULE_RE);
  if (reschedule) {
    const dueAt = resolveDueDate(reschedule[2].trim());
    if (!dueAt) return null;
    return { kind: 'reschedule', title: cleanTitle(reschedule[1]), dueAt, explicit: true };
  }

  const voidMatch = trimmed.match(VOID_RE) ?? trimmed.match(VOID_SUFFIX);
  if (voidMatch) {
    return { kind: 'void', title: cleanTitle(voidMatch[1]), explicit: true };
  }

  for (const [pattern, explicit] of [
    [DONE_WITH_WORD, true],
    [DONE_WITH_COLON, true],
    [DONE_WITH_VERB, true],
    [DONE_SUFFIX, true],
    [DONE_LOOSE, false]
  ] as const) {
    const match = trimmed.match(pattern);
    if (match) {
      const title = cleanTitle(match[1]);
      if (title) return { kind: 'complete', title, explicit };
    }
  }
  return null;
}

function parseConfirm(trimmed: string): TaskActionCommand | null {
  const done = trimmed.match(CONFIRM_DONE_RE);
  if (done) {
    return { kind: 'complete', title: cleanTitle(done[1]), explicit: true, taskId: done[2] };
  }
  const voided = trimmed.match(CONFIRM_VOID_RE);
  if (voided) {
    return { kind: 'void', title: cleanTitle(voided[1]), explicit: true, taskId: voided[2] };
  }
  const moved = trimmed.match(CONFIRM_RESCHEDULE_RE);
  if (moved) {
    const dueAt = resolveDueDate(moved[2].trim());
    if (!dueAt) return null;
    return {
      kind: 'reschedule',
      title: cleanTitle(moved[1]),
      dueAt,
      explicit: true,
      taskId: moved[3]
    };
  }
  return null;
}

function normalized(value: string): string {
  return value.trim().replace(/[\s（）()「」『』"'，,。.:：]/g, '').toLowerCase();
}

/** 确认按钮回传的是精确标题，只做全等；首次命令才允许宽松匹配。 */
function candidates(command: TaskActionCommand, tasks: TaskItem[]): TaskItem[] {
  if (command.taskId) {
    const picked = tasks.filter((task) => task.id === command.taskId);
    if (picked.length > 0) return picked;
  }
  const needle = normalized(command.title);
  if (!needle) return [];
  const exact = tasks.filter((task) => normalized(task.title) === needle);
  if (exact.length > 0) return exact;
  if (!command.explicit || needle.length < 2) return [];

  // 明确命令允许“发工资”这种简称命中“发工资（九月）”，但只在唯一时生效。
  const loose = tasks.filter((task) => normalized(task.title).includes(needle));
  if (loose.length === 1) return loose;

  // 兜底：万一连接词仍被吃进标题（如“发工资标记完成作废”），
  // 只有当多出来的部分全是动作连接词时，才允许剥掉后精确命中一条已有任务。
  const residue = /^(?:标记|已|为|成|完成|作废|废弃|设置|设为|改成|改为|待办|任务|事项|的|了)+$/;
  const byPrefix = tasks.filter((task) => {
    const title = normalized(task.title);
    return title.length >= 2 && needle.startsWith(title) && residue.test(needle.slice(title.length));
  });
  return byPrefix.length === 1 ? byPrefix : [];
}

function statusWord(status: TaskStatus): string {
  return status === 'done' ? '已完成' : status === 'void' ? '已作废' : '未完成';
}

/**
 * 生成执行计划；返回 null 表示不是待办动作。
 * 找不到目标时也要给确定性回答，绝不把“没找到”交给模型自由发挥。
 */
export function resolveTaskAction(
  question: string,
  tasks: TaskItem[]
): TaskActionPlan | null {
  const command = parseTaskActionCommand(question);
  if (!command) return null;
  const matches = candidates(command, tasks);

  if (matches.length === 0) {
    if (!command.explicit) return null;
    return {
      kind: command.kind,
      taskId: '',
      title: command.title,
      dueAt: command.dueAt,
      answer: `任务中心里没有找到与「${command.title}」匹配的待办，未做任何状态修改。请先到任务中心确认这条待办的准确标题。`
    };
  }

  if (matches.length > 1) {
    return {
      kind: command.kind,
      taskId: '',
      title: command.title,
      dueAt: command.dueAt,
      answer: `任务中心有 ${matches.length} 条与「${command.title}」匹配的待办，为避免改错，未做任何状态修改。请选择其中一条：`,
      clarificationOptions: matches.slice(0, 4).map((task) => ({
        label: `${task.title}（${statusWord(task.status)}）`,
        value: confirmValue(command.kind, task.title, command.dueAt, task.id)
      })).concat([{ label: '取消，不修改', value: '取消修改' }])
    };
  }

  const task = matches[0];
  const isConfirm = /^确认将待办/.test(question.trim());
  if (command.kind === 'complete' && task.status === 'done' && !isConfirm) {
    return {
      kind: command.kind,
      taskId: '',
      title: task.title,
      answer: `待办「${task.title}」本来就是已完成状态，无需重复操作；本次没有修改任何内容。`
    };
  }
  if (task.status === 'void') {
    const alreadyVoid = command.kind === 'void';
    return {
      kind: command.kind,
      taskId: '',
      title: task.title,
      answer: alreadyVoid
        ? `待办「${task.title}」本来就已作废，无需重复操作；本次没有修改任何内容。`
        : `待办「${task.title}」已作废，不能再修改；本次没有修改任何内容。`
    };
  }

  return {
    kind: command.kind,
    taskId: task.id,
    title: task.title,
    dueAt: command.dueAt,
    answer: ''
  };
}

/** 只能用写回后的真实任务状态生成回答。 */
export function formatTaskActionAnswer(
  plan: TaskActionPlan,
  updated: TaskItem | undefined
): string {
  if (!updated) {
    return `修改待办「${plan.title}」失败，任务中心没有找到这条任务，状态未改变。`;
  }
  if (plan.kind === 'complete') {
    return `已将待办「${updated.title}」标记为已完成（当前状态：${statusWord(updated.status)}，完成时间 ${updated.completedAt ?? '未记录'}）。`;
  }
  if (plan.kind === 'void') {
    return `已将待办「${updated.title}」作废（当前状态：${statusWord(updated.status)}）。`;
  }
  return `已将待办「${updated.title}」改期到 ${updated.dueAt ?? '未设置'}。`;
}
