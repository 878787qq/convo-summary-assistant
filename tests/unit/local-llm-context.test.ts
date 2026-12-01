import { describe, expect, it } from 'vitest';
import { buildLocalContext, classifyIntent, metaAnswer, askWithLocalModel } from '../../apps/desktop/src/services/hubService';
import { isPromotionalText, summarizeSegments } from '@convo/agents';
import { searchIndex, buildIndex } from '@convo/rag';
import type { ConversationRecord, SummaryResult, TaskItem } from '@convo/shared';

function record(id: string, title: string, texts: string[]): ConversationRecord {
  return {
    id,
    title,
    segments: texts.map((text, index) => ({
      id: `${id}_s${index}`,
      speaker: index % 2 === 0 ? '客户' : '我',
      text
    }))
  } as unknown as ConversationRecord;
}

function task(id: string, title: string): TaskItem {
  return {
    id,
    title,
    status: 'open',
    project: 'p1',
    fingerprint: id,
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z',
    dueAt: '2026-11-30'
  };
}

describe('本地模型问答上下文', () => {
  it('把聊天片段、摘要待办和任务中心一起交给模型', () => {
    const records = [record('c1', '续约沟通', ['我们决定续约，金额 128000 元。', '我负责明天发合同。'])];
    const summaries: SummaryResult[] = [summarizeSegments(records[0].segments, 'c1', '续约沟通')];
    const tasks = [task('t1', '整理发票')];

    const { context, citations, matchScore } = buildLocalContext(
      '续约金额和待办',
      records,
      summaries,
      tasks
    );

    expect(context).toContain('【聊天片段】');
    expect(context).toContain('【结构化摘要】');
    expect(context).toContain('【未完成待办】');
    expect(context).toContain('整理发票');
    expect(context).toContain('128000');
    expect(citations.length).toBeGreaterThan(0);
    expect(matchScore).toBeGreaterThan(0);
  });

  it('去掉虚词后不再把「我」「的」当成有效检索词', () => {
    const records = [
      record('noise', '撤回专场', ['"易丙君" 撤回了一条消息', '"冷仔" 撤回了另一条消息']),
      record('target', '待办清单', ['未做的任务是整理发票，下周三前提交财务。'])
    ];
    const hits = searchIndex(buildIndex(records), '我未做的任务', 3);
    expect(hits[0]?.chunk.conversationId).toBe('target');
  });

  it('把「你是谁」识别为元问题，固定回答且不查资料', () => {
    expect(classifyIntent('你是谁')).toBe('meta');
    expect(classifyIntent('你好')).toBe('meta');
    expect(classifyIntent('你能做什么')).toBe('meta');
    const answer = metaAnswer();
    expect(answer.answer).toContain('本地离线问答助手');
    expect(answer.citations).toHaveLength(0);
  });

  it('覆盖元问题的常见漏网说法并说明可读资料', () => {
    for (const question of ['你能做到什么', '能做到什么', '你可以做什么', '有哪些功能', '能读取哪些资料', '能读取的接口有哪些', '有哪些数据源']) {
      expect(classifyIntent(question), question).toBe('meta');
    }
    const answer = metaAnswer();
    expect(answer.answer).toContain('金额');
    expect(answer.answer).toContain('待办');
    expect(answer.answer).toContain('没有对外的数据接口');
  });

  it('无匹配时不把全部待办塞给模型，也不生成假答案', async () => {
    const records = [record('c1', '推广群', ['奖学金活动今天结束了！明天开课就涨价，博哥C语言。'])];
    const summaries: SummaryResult[] = [summarizeSegments(records[0].segments, 'c1', '推广群')];
    const tasks = [task('t1', '整理发票')];

    const built = buildLocalContext('上周的会议纪要', records, summaries, tasks);
    expect(built.hasEvidence).toBe(false);
    expect(built.context).not.toContain('整理发票');

    const answer = await askWithLocalModel('上周的会议纪要', records, summaries, tasks);
    expect(answer.answer).toContain('没有与这个问题相关的信息');
    expect(answer.citations).toHaveLength(0);
  });

  it('元问题不触发本地模型调用', async () => {
    const records = [record('c1', '续约沟通', ['我们决定续约，金额 128000 元。'])];
    const summaries: SummaryResult[] = [summarizeSegments(records[0].segments, 'c1', '续约沟通')];
    const answer = await askWithLocalModel('你是谁', records, summaries, []);
    expect(answer.answer).toContain('本地离线问答助手');
  });

  it('营销群发消息不再被抽成待办', () => {
    expect(isPromotionalText('奖学金活动今天结束了！明天开课就涨价，博哥C语言。')).toBe(true);
    expect(isPromotionalText('王者万象棋联动，充值送礼，夺宝币等你来拿。')).toBe(true);
    const segments = [
      { id: 's1', speaker: '群友', text: '奖学金活动今天结束了！明天开课就涨价，博哥C语言。' },
      { id: 's2', speaker: '我', text: '我明天要提交发票给财务。' }
    ] as unknown as Parameters<typeof summarizeSegments>[0];
    const summary = summarizeSegments(segments, 'c1', '群聊');
    expect(summary.todos.some((todo) => todo.text.includes('奖学金'))).toBe(false);
    expect(summary.todos.some((todo) => todo.text.includes('提交发票'))).toBe(true);
  });
});
