import { describe, expect, it } from 'vitest';
import {
  TASK_TOOL_DEFINITIONS,
  TaskToolbox,
  normalizeTitle,
  resolveDueDate,
  runTaskTool,
  taskFingerprint
} from '@convo/agents';
import {
  TASK_TOOL_NAMES,
  type ConversationRecord,
  type SummaryResult,
  type TaskItem
} from '@convo/shared';

const BASE = new Date(2026, 10, 24); // 2026-11-24，周二

function makeToolbox(tasks: TaskItem[] = []) {
  let counter = 0;
  const changes: TaskItem[][] = [];
  const toolbox = new TaskToolbox({
    tasks,
    baseDate: BASE,
    now: () => `2026-11-24T0${counter++}:00:00.000Z`,
    makeId: () => `task_${changes.length}_${counter}`,
    onChange: (next) => changes.push(next)
  });
  return { toolbox, changes };
}

function summary(todos: Array<{ text: string; dueAt?: string; owner?: string; segmentId?: string }>): SummaryResult {
  return {
    conversationId: 'conv_1',
    brief: '测试会话',
    keyPoints: [],
    decisions: [],
    todos,
    amounts: [],
    commitments: [],
    citations: [],
    generatedAt: '2026-11-24T00:00:00.000Z',
    promptVersion: 4
  };
}

function record(): ConversationRecord {
  return {
    id: 'conv_1',
    sourceType: 'chat-import',
    sourceHash: 'hash',
    title: '高三一班家长群',
    participants: ['班主任'],
    deviceId: 'local',
    processingMode: 'local',
    segments: [
      {
        id: 's1',
        speaker: '班主任',
        text: '请在11月28日前把学籍表交给班主任，收到免回复。',
        startedAt: '2026-11-24T08:00:00+08:00'
      }
    ],
    consent: {
      granted: true,
      source: 'local',
      notice: '测试夹具',
      grantedAt: '2026-11-24T08:00:00+08:00'
    },
    createdAt: '2026-11-24T08:00:00+08:00',
    schemaVersion: 3
  };
}

describe('绝对日期换算', () => {
  it('把相对词转成绝对日期，不保留「今天/明天」', () => {
    expect(resolveDueDate('今天', BASE)).toBe('2026-11-24');
    expect(resolveDueDate('明天', BASE)).toBe('2026-11-25');
    expect(resolveDueDate('后天', BASE)).toBe('2026-11-26');
    expect(resolveDueDate('周三', BASE)).toBe('2026-11-25');
    expect(resolveDueDate('下周三前提交', BASE)).toBe('2026-12-02');
  });

  it('处理年月日与已是绝对日期的输入', () => {
    expect(resolveDueDate('11月28日', BASE)).toBe('2026-11-28');
    expect(resolveDueDate('2026-12-01', BASE)).toBe('2026-12-01');
    expect(resolveDueDate('1月5日', BASE)).toBe('2027-01-05');
  });

  it('无法确定的表达返回空，绝不猜测', () => {
    expect(resolveDueDate('尽快', BASE)).toBeUndefined();
    expect(resolveDueDate('', BASE)).toBeUndefined();
    expect(resolveDueDate(undefined, BASE)).toBeUndefined();
  });
});

describe('五类任务能力', () => {
  it('能力 1：列项目并统计未完成/已完成', () => {
    const { toolbox } = makeToolbox();
    toolbox.createTask({ title: '交学籍表', project: 'conv_1' });
    toolbox.createTask({ title: '报名运动会', project: 'conv_2' });
    const done = toolbox.createTask({ title: '交费', project: 'conv_1' });
    toolbox.completeTask(done.task.id);

    const projects = toolbox.listProjects();
    expect(projects.find((p) => p.id === 'conv_1')).toMatchObject({ openCount: 1, doneCount: 1 });
    expect(projects.find((p) => p.id === 'conv_2')).toMatchObject({ openCount: 1, doneCount: 0 });
  });

  it('能力 2：查未完成，按绝对截止日期升序，无日期排最后', () => {
    const { toolbox } = makeToolbox();
    toolbox.createTask({ title: '无日期事项' });
    toolbox.createTask({ title: '晚截止', dueAt: '2026-12-10' });
    toolbox.createTask({ title: '早截止', dueAt: '明天' });

    expect(toolbox.listOpenTasks().map((task) => task.title)).toEqual(['早截止', '晚截止', '无日期事项']);
    expect(toolbox.listOpenTasks({ dueBefore: '2026-12-01' }).map((task) => task.title)).toEqual([
      '早截止',
      '无日期事项'
    ]);
  });

  it('能力 3：查已完成，按完成时间倒序', () => {
    const { toolbox } = makeToolbox();
    const a = toolbox.createTask({ title: '甲' });
    const b = toolbox.createTask({ title: '乙' });
    toolbox.completeTask(a.task.id);
    toolbox.completeTask(b.task.id);

    expect(toolbox.listCompletedTasks().map((task) => task.title)).toEqual(['乙', '甲']);
    expect(toolbox.listCompletedTasks()[0].completedAt).toBeTruthy();
    expect(toolbox.listOpenTasks()).toHaveLength(0);
  });

  it('能力 4：搜任务可命中原文与负责人，默认排除作废项', () => {
    const { toolbox } = makeToolbox();
    toolbox.createTask({
      title: '回执',
      owner: '王同学',
      source: { conversationId: 'conv_1', quote: '请家长提交回执单' }
    });
    const voided = toolbox.createTask({ title: '误传的接龙' });
    toolbox.voidTask(voided.task.id, '群里已澄清发错了');

    expect(toolbox.searchTasks('回执单').map((task) => task.title)).toEqual(['回执']);
    expect(toolbox.searchTasks('王同学')).toHaveLength(1);
    expect(toolbox.searchTasks('误传')).toHaveLength(0);
    expect(toolbox.searchTasks('误传', { includeVoid: true })).toHaveLength(1);
  });

  it('能力 5：新建与完成，完成是幂等的，作废需原因', () => {
    const { toolbox, changes } = makeToolbox();
    const created = toolbox.createTask({ title: '交学籍表', dueAt: '明天' });
    expect(created.duplicate).toBe(false);
    expect(created.task.status).toBe('open');
    expect(created.task.dueAt).toBe('2026-11-25');
    expect(changes).toHaveLength(1);

    const first = toolbox.completeTask(created.task.id);
    const second = toolbox.completeTask(created.task.id);
    expect(first?.status).toBe('done');
    expect(second?.completedAt).toBe(first?.completedAt);
    expect(changes).toHaveLength(2); // 第二次不重复写入

    const voided = toolbox.voidTask(created.task.id, '已完成的任务被撤销');
    expect(voided?.voidReason).toBe('已完成的任务被撤销');
  });
});

describe('去重三查与状态闭环', () => {
  it('指纹命中：同一清单同一标题不重复建', () => {
    const { toolbox } = makeToolbox();
    toolbox.createTask({ title: '提交学籍表', project: 'conv_1' });
    const again = toolbox.createTask({ title: '提交学籍表！', project: 'conv_1' });

    expect(again.duplicate).toBe(true);
    expect(again.matchedBy).toBe('fingerprint');
    expect(normalizeTitle('提交学籍表！')).toBe(normalizeTitle('提交学籍表'));
    expect(toolbox.all()).toHaveLength(1);
  });

  it('关键词命中：同事项的细微改写不重复建', () => {
    const { toolbox } = makeToolbox();
    toolbox.createTask({ title: '提交财务报表给王总' });
    const again = toolbox.createTask({ title: '提交财务报表给王总吧' });

    expect(again.duplicate).toBe(true);
    expect(again.matchedBy).toBe('keyword');
    expect(toolbox.all()).toHaveLength(1);
  });

  it('已完成命中：已打勾的不重建也不再提醒', () => {
    const { toolbox } = makeToolbox();
    const created = toolbox.createTask({ title: '交费' });
    toolbox.completeTask(created.task.id);
    const again = toolbox.createTask({ title: '交费' });

    expect(again.duplicate).toBe(true);
    expect(again.matchedBy).toBe('completed');
    expect(again.task.status).toBe('done');
  });

  it('作废项允许重新建；改期不产生新任务', () => {
    const { toolbox } = makeToolbox();
    const created = toolbox.createTask({ title: '报名活动', dueAt: '明天' });
    toolbox.voidTask(created.task.id, '群里说发错了');
    const rebuilt = toolbox.createTask({ title: '报名活动', dueAt: '下周三' });
    expect(rebuilt.duplicate).toBe(false);
    expect(toolbox.all()).toHaveLength(2);

    const rescheduled = toolbox.rescheduleTask(rebuilt.task.id, '12月10日');
    expect(rescheduled?.dueAt).toBe('2026-12-10');
    expect(toolbox.all()).toHaveLength(2);
    expect(taskFingerprint({ title: '报名活动', project: 'inbox' })).toBe(rebuilt.task.fingerprint);
  });

  it('衔接校验：旧的未完成项不允许凭空消失', () => {
    const { toolbox } = makeToolbox();
    const a = toolbox.createTask({ title: '甲' });
    const b = toolbox.createTask({ title: '乙' });
    const c = toolbox.createTask({ title: '丙' });
    toolbox.completeTask(b.task.id);
    toolbox.voidTask(c.task.id, '范围外');

    const report = toolbox.reconcile([a.task.id, b.task.id, c.task.id, 'task_gone']);
    expect(report.stillOpen).toEqual([a.task.id]);
    expect(report.completed).toEqual([b.task.id]);
    expect(report.voided).toEqual([c.task.id]);
    expect(report.missing).toEqual(['task_gone']);
  });
});

describe('从摘要提升为可写任务', () => {
  it('原文逐字照抄、相对日期绝对化、重复导入不重复建', () => {
    const { toolbox } = makeToolbox();
    const data = summary([{ text: '交学籍表', dueAt: '11月28日', owner: '班主任', segmentId: 's1' }]);
    const records = [record()];

    const first = toolbox.promoteFromSummary(data, records);
    expect(first.created).toHaveLength(1);
    expect(first.created[0].dueAt).toBe('2026-11-28');
    expect(first.created[0].source?.quote).toBe('请在11月28日前把学籍表交给班主任，收到免回复。');
    expect(first.created[0].source?.conversationTitle).toBe('高三一班家长群');
    expect(first.created[0].source?.speaker).toBe('班主任');
    expect(first.created[0].project).toBe('conv_1');

    const second = toolbox.promoteFromSummary(data, records);
    expect(second.created).toHaveLength(0);
    expect(second.duplicates).toHaveLength(1);
    expect(toolbox.all()).toHaveLength(1);
  });
});

describe('智能体工具契约', () => {
  it('工具定义覆盖全部工具名，且带 JSON object schema', () => {
    const names = TASK_TOOL_DEFINITIONS.map((tool) => tool.name).sort();
    expect(names).toEqual([...TASK_TOOL_NAMES].sort());
    expect(TASK_TOOL_DEFINITIONS.every((tool) => tool.inputSchema.type === 'object')).toBe(true);
    expect(TASK_TOOL_DEFINITIONS.find((tool) => tool.name === 'create_task')?.inputSchema.required).toEqual(['title']);
  });

  it('统一 dispatch 可完成建任务 → 查未完成 → 勾完成闭环', () => {
    const { toolbox } = makeToolbox();
    const created = runTaskTool(toolbox, 'create_task', {
      title: '交学籍表',
      dueAt: '明天',
      conversationId: 'conv_1',
      quote: '请在明天前交学籍表'
    }) as { task: TaskItem; duplicate: boolean };

    expect(created.duplicate).toBe(false);
    expect((created.task.source?.quote ?? '')).toBe('请在明天前交学籍表');
    expect(runTaskTool(toolbox, 'list_open_tasks', {}) as TaskItem[]).toHaveLength(1);

    const completed = runTaskTool(toolbox, 'complete_task', { id: created.task.id }) as TaskItem;
    expect(completed.status).toBe('done');
    expect(runTaskTool(toolbox, 'list_completed_tasks', {}) as TaskItem[]).toHaveLength(1);
    expect(runTaskTool(toolbox, 'search_tasks', { keyword: '学籍表' }) as TaskItem[]).toHaveLength(1);
    expect(() => runTaskTool(toolbox, 'nope' as never, {})).toThrow(/未知任务工具/);
  });
});

describe('已作废待办的删除与撤销', () => {
  it('只允许删除已作废任务，删除后可按原内容撤销', () => {
    const { toolbox, changes } = makeToolbox();
    const open = toolbox.createTask({ title: '发工资' }).task;

    // 进行中的待办不允许直接删，必须先作废，避免任务中心误点即消失。
    expect(toolbox.deleteTask(open.id)).toBeNull();
    expect(toolbox.all()).toHaveLength(1);

    toolbox.voidTask(open.id, '通知已撤回');
    const removed = toolbox.deleteTask(open.id);
    expect(removed?.id).toBe(open.id);
    expect(toolbox.all()).toHaveLength(0);
    expect(changes.at(-1)).toHaveLength(0);

    const restored = toolbox.restoreTask(removed!);
    expect(restored?.title).toBe('发工资');
    expect(toolbox.all()).toHaveLength(1);
    // 重复撤销不会产生第二条。
    expect(toolbox.restoreTask(removed!)).toBeNull();
    expect(toolbox.all()).toHaveLength(1);
  });
});
