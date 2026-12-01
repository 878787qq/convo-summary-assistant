import { describe, expect, it } from 'vitest';
import {
  formatCreateTaskAnswer,
  metaAnswer,
  parseCreateTaskCommand
} from '../../apps/desktop/src/services/hubService';

describe('智能体问答的创建待办动作', () => {
  it('识别「帮我创建待办：发工资」并抽出标题', () => {
    const cmd = parseCreateTaskCommand('帮我创建待办：发工资');
    expect(cmd).not.toBeNull();
    expect(cmd?.title).toBe('发工资');
    expect(cmd?.quote).toBe('帮我创建待办：发工资');
    expect(cmd?.dueAt).toBeUndefined();
    expect(cmd?.owner).toBeUndefined();
  });

  it('抽出截止日期并归一成绝对日期', () => {
    const cmd = parseCreateTaskCommand('创建待办：明天发工资');
    expect(cmd?.title).toBe('发工资');
    expect(cmd?.dueAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('抽出显式负责人并从标题中剔除', () => {
    const cmd = parseCreateTaskCommand('帮我创建待办：发工资，负责人张三');
    expect(cmd?.title).toBe('发工资');
    expect(cmd?.owner).toBe('张三');
  });

  it('同时抽出标题、日期与负责人', () => {
    const cmd = parseCreateTaskCommand('新建任务：下周五发工资，负责人李四');
    expect(cmd?.title).toBe('发工资');
    expect(cmd?.owner).toBe('李四');
    expect(cmd?.dueAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('支持「把 X 加入待办」的说法', () => {
    const cmd = parseCreateTaskCommand('把发工资加入待办');
    expect(cmd?.title).toBe('发工资');
  });

  it('普通查询和闲聊不误判为创建动作', () => {
    for (const question of [
      '我有哪些待办？',
      '发工资的金额是多少',
      '你好',
      '帮我总结一下续约沟通',
      '未做的任务有哪些'
    ]) {
      expect(parseCreateTaskCommand(question), question).toBeNull();
    }
  });

  it('确认文案区分新建与重复', () => {
    expect(formatCreateTaskAnswer('发工资', false)).toContain('已创建待办');
    expect(formatCreateTaskAnswer('发工资', true)).toContain('未重复创建');
    expect(formatCreateTaskAnswer('发工资', false, '2026-12-05', '张三')).toContain('负责人 张三');
  });

  it('元问题自述包含创建待办能力', () => {
    expect(metaAnswer().answer).toContain('创建待办');
  });
});
