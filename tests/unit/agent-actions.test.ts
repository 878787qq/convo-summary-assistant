import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTIONS,
  AGENT_GROUPS,
  actionAvailability,
  actionUnavailableReason,
  buildInstantAnswer,
  findAgentAction,
  resolveAgentIntent,
  type AgentContext
} from '../../apps/desktop/src/services/agentActions';

const context: AgentContext = {
  conversationCount: 3,
  recentTitles: ['与李琪骏的会话', '与王姐的会话', '与仓管的会话'],
  openTasks: [
    { title: '发工资', dueAt: '2026-12-05T09:00:00.000Z' },
    { title: '补货' }
  ],
  goodsSessionCount: 2,
  goodsItemCount: 27,
  selectedGoodsCount: 2,
  selectedGoodsItemCount: 27,
  bridge: { loggedIn: true, remaining: 7 },
  batchCandidateCount: 4
};

describe('智能体功能栏', () => {
  it('每个按钮都有提示词，且分组都在声明范围内', () => {
    for (const action of AGENT_ACTIONS) {
      expect(action.prompt.trim().length).toBeGreaterThan(0);
      expect(AGENT_GROUPS).toContain(action.group);
    }
  });

  it('按钮 id 不重复，且能按 id 取回', () => {
    const ids = AGENT_ACTIONS.map((action) => action.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(findAgentAction('goods')?.run).toBe('goods');
  });

  it('带页签的按钮在回复里给出落地按钮', () => {
    const answer = buildInstantAnswer(findAgentAction('summary')!, context);
    expect(answer.action).toEqual({ label: '打开会话与摘要', tab: 'conversations' });
    expect(answer.text).toContain('3 条会话');
  });

  it('待办为空时明确说清空，有未完成时列出标题与截止日', () => {
    const action = findAgentAction('tasks')!;
    const empty = buildInstantAnswer(action, { ...context, openTasks: [] });
    expect(empty.text).toContain('没有未完成任务');

    const filled = buildInstantAnswer(action, context);
    expect(filled.text).toContain('还有 2 件没完成');
    expect(filled.text).toContain('发工资（截止 2026-12-05）');
    expect(filled.text).toContain('补货');
  });

  it('货品清单没有可识别会话时不假装有数据', () => {
    const answer = buildInstantAnswer(findAgentAction('goods')!, {
      ...context,
      goodsSessionCount: 0,
      goodsItemCount: 0
    });
    expect(answer.text).toContain('还没有识别到');
    expect(answer.action).toBeUndefined();
  });

  it('货品清单有数据时报出会话数与货品数', () => {
    const answer = buildInstantAnswer(findAgentAction('goods')!, context);
    expect(answer.text).toContain('2 条会话');
    expect(answer.text).toContain('27 项货品');
  });

  it('没有清单时打印按钮先引导去生成清单', () => {
    const answer = buildInstantAnswer(findAgentAction('print')!, { ...context, goodsSessionCount: 0 });
    expect(answer.text).toContain('还没有可打印的清单');
    expect(answer.text).toContain('先点「货品清单」');
  });

  it('微信通道按登录态给出不同口径', () => {
    const action = findAgentAction('bridge')!;
    expect(buildInstantAnswer(action, context).text).toContain('还能发 7 条');
    expect(
      buildInstantAnswer(action, { ...context, bridge: { loggedIn: false, remaining: 0 } }).text
    ).toContain('还没登录');
    expect(buildInstantAnswer(action, { ...context, bridge: null }).text).toContain('还没登录');
  });

  it('批量导入没有目录时提示先生成导出目录', () => {
    const answer = buildInstantAnswer(findAgentAction('batch-dir')!, { ...context, batchCandidateCount: 0 });
    expect(answer.text).toContain('没有扫到');
    expect(answer.action?.tab).toBe('workbench');

    const found = buildInstantAnswer(findAgentAction('batch-dir')!, context);
    expect(found.text).toContain('4 个导出目录');
  });
});

describe('把输入识别成功能动作', () => {
  it('按钮提示词原样输入时命中对应动作', () => {
    expect(resolveAgentIntent('帮我看下已有会话的摘要。')?.id).toBe('summary');
    expect(resolveAgentIntent('今天有哪些待办？')?.id).toBe('tasks');
    expect(resolveAgentIntent('抓取本机微信的聊天记录。')?.id).toBe('fetch-wechat');
  });

  it('常见口语指令也命中，但普通提问不误判', () => {
    expect(resolveAgentIntent('帮我看下摘要')?.id).toBe('summary');
    expect(resolveAgentIntent('按人查发言')?.id).toBe('speaker');
    expect(resolveAgentIntent('这个摘要里提到的分歧怎么处理？')).toBeUndefined();
    expect(resolveAgentIntent('李琪骏说过什么')).toBeUndefined();
  });
});

describe('功能按钮的前置条件', () => {
  it('没有货品清单时，打印动作不可用并说明原因', () => {
    const empty = { ...context, goodsSessionCount: 0, goodsItemCount: 0 };
    const print = findAgentAction('print')!;
    expect(actionUnavailableReason(print, empty)).toContain('货品清单');
    expect(actionAvailability(empty).print).toBeTruthy();
  });

  it('已有清单后打印动作恢复可用，其他动作不受影响', () => {
    const available = actionAvailability(context);
    expect(available.print).toBeUndefined();
    expect(Object.keys(available)).toHaveLength(0);
  });

  it('按人查发言指向独立页面', () => {
    const speaker = findAgentAction('speaker')!;
    expect(speaker.tab).toBe('speaker');
    const answer = buildInstantAnswer(speaker, context);
    expect(answer.action).toMatchObject({ tab: 'speaker' });
  });
});

describe('打印只看已勾选的清单', () => {
  const print = findAgentAction('print')!;

  it('还没选过清单时，打印先去让用户勾选，不说「已打开预览」', () => {
    const answered = buildInstantAnswer(print, {
      ...context,
      selectedGoodsCount: 0,
      selectedGoodsItemCount: 0
    });
    expect(answered.text).toContain('已打开货品清单面板');
    expect(answered.text).not.toContain('打印预览');
  });

  it('回复里的份数与货品项数来自已选清单，而不是全部会话', () => {
    const answered = buildInstantAnswer(print, {
      ...context,
      goodsSessionCount: 10,
      goodsItemCount: 44,
      selectedGoodsCount: 5,
      selectedGoodsItemCount: 22
    });
    expect(answered.text).toContain('5 份清单');
    expect(answered.text).toContain('22 项货品');
    expect(answered.text).not.toContain('10 份');
    expect(answered.text).not.toContain('44 项');
  });
});
