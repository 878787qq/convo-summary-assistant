import { describe, expect, it } from 'vitest';
import type { TaskItem } from '@convo/shared';
import {
  confirmValue,
  formatTaskActionAnswer,
  parseTaskActionCommand,
  resolveTaskAction
} from '../../apps/desktop/src/services/taskAction';

function makeTask(
  id: string,
  title: string,
  status: TaskItem['status'] = 'open',
  dueAt?: string
): TaskItem {
  return {
    id,
    title,
    status,
    dueAt,
    project: 'inbox',
    fingerprint: id,
    createdAt: '2026-11-29T10:00:00+08:00',
    updatedAt: '2026-11-29T10:00:00+08:00',
    ...(status === 'done' ? { completedAt: '2026-11-29T18:00:00+08:00' } : {})
  };
}

const tasks = [
  makeTask('t1', '发工资'),
  makeTask('t2', '报税'),
  makeTask('t3', '交房租', 'done')
];

describe('待办状态动作：确定性执行，杜绝“说完成但没改”', () => {
  it('识别截图里的原话，并真正定位到那条待办', () => {
    const command = parseTaskActionCommand('将待办：发工资标记已完成');
    expect(command).not.toBeNull();
    expect(command!.kind).toBe('complete');
    expect(command!.title).toBe('发工资');

    const plan = resolveTaskAction('将待办：发工资标记已完成', tasks)!;
    expect(plan.taskId).toBe('t1');
    expect(plan.answer).toBe('');
    expect(plan.clarificationOptions).toBeUndefined();
  });

  it('兼容常见说法，但查询句不误触发', () => {
    for (const question of [
      '把发工资设为已完成',
      '标记完成 发工资',
      '完成待办：发工资',
      '发工资标记已完成',
      '发工资设为已完成',
      '发工资已完成'
    ]) {
      expect(parseTaskActionCommand(question), question).not.toBeNull();
      expect(resolveTaskAction(question, tasks)!.taskId, question).toBe('t1');
    }
    for (const question of [
      '哪些待办已完成',
      '发工资完成了吗',
      '发工资的截止日期是什么',
      '删除与赵欣瑜的微信聊天记录'
    ]) {
      expect(resolveTaskAction(question, tasks), question).toBeNull();
    }
  });

  it('找不到待办时明确说未修改，不交给模型编造', () => {
    const plan = resolveTaskAction('将待办：发奖金标记已完成', tasks)!;
    expect(plan.taskId).toBe('');
    expect(plan.answer).toContain('没有找到');
    expect(plan.answer).toContain('未做任何状态修改');
  });

  it('已经完成时是幂等提示，不再伪造一次完成', () => {
    const plan = resolveTaskAction('将待办：交房租标记已完成', tasks)!;
    expect(plan.taskId).toBe('');
    expect(plan.answer).toContain('本来就是已完成状态');
  });

  it('多条同名待办时先让用户选，不猜着改', () => {
    const repeated = [...tasks, makeTask('t4', '发工资')];
    const plan = resolveTaskAction('将待办：发工资标记已完成', repeated)!;
    expect(plan.taskId).toBe('');
    expect(plan.clarificationOptions?.length).toBe(3);

    const confirmed = resolveTaskAction(plan.clarificationOptions![1].value, repeated)!;
    expect(confirmed.taskId).toBe('t4');
    expect(confirmed.title).toBe('发工资');
  });

  it('作废与改期也走确定性解析', () => {
    const voidPlan = resolveTaskAction('把待办：发工资作废', tasks)!;
    expect(voidPlan.kind).toBe('void');
    expect(voidPlan.taskId).toBe('t1');

    for (const question of [
      '将待办：发工资标记已作废',
      '将待办：发工资标记成作废',
      '发工资标记已作废',
      '发工资已作废',
      '发工资已标记作废',
      '将待办：发工资已标记作废',
      // 连接词被吃进标题时的兜底：多出来的“标记完成”全是动作词，剥掉后仍命中同一条。
      '将待办：发工资标记完成作废'
    ]) {
      const plan = resolveTaskAction(question, tasks)!;
      expect(plan.kind, question).toBe('void');
      expect(plan.taskId, question).toBe('t1');
      expect(plan.title, question).toBe('发工资');
    }

    const doneWithMark = resolveTaskAction('发工资已标记完成', tasks)!;
    expect(doneWithMark.kind).toBe('complete');
    expect(doneWithMark.taskId).toBe('t1');
    expect(doneWithMark.title).toBe('发工资');

    const moved = resolveTaskAction('将待办：发工资改期到明天', tasks)!;
    expect(moved.kind).toBe('reschedule');
    expect(moved.taskId).toBe('t1');
    expect(moved.dueAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(confirmValue('reschedule', '发工资', moved.dueAt)).toContain(moved.dueAt!);
  });

  it('回答只用写回后的真实状态，不引用聊天片段', () => {
    const plan = resolveTaskAction('将待办：发工资标记已完成', tasks)!;
    const updated = makeTask('t1', '发工资', 'done', undefined);
    const answer = formatTaskActionAnswer(plan, updated);
    expect(answer).toContain('当前状态：已完成');
    expect(answer).toContain('完成时间');
    expect(answer).not.toContain('依据');
    expect(formatTaskActionAnswer(plan, undefined)).toContain('状态未改变');
  });
});
