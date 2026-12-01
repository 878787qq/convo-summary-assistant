import { describe, expect, it } from 'vitest';
import { summarizeSegments } from '@convo/agents';

const segments = [
  { id: 'a', speaker: '客户', text: '我们决定续约，费用金额 128000 元，明天发合同。' },
  { id: 'b', speaker: '我', text: '我负责整理发票，下周三前提交财务。' },
  { id: 'c', speaker: '客户', text: '我保证提供本地部署文档。' }
];

describe('结构化摘要', () => {
  it('抽取结论、待办、金额与承诺', () => {
    const summary = summarizeSegments(segments, 'conv_1', '续约沟通');

    expect(summary.decisions.length).toBeGreaterThan(0);
    expect(summary.todos.length).toBeGreaterThan(0);
    expect(summary.amounts[0].value).toBe(128000);
    expect(summary.commitments.length).toBeGreaterThan(0);
    expect(summary.citations[0].segmentId).toBe('a');
  });
});

describe('金额口径', () => {
  it('「每斤少5毛」按 0.5 元记，并标注口径，而不是 ¥5', () => {
    const summary = summarizeSegments(
      [
        {
          id: 'x',
          speaker: '我',
          text: '陈老板，这价格已经是大客户价了，花椒每斤少5毛，辣椒段每斤少3毛，再多真不行了。'
        }
      ],
      'conv_2',
      '让价沟通'
    );
    expect(summary.amounts.map((item) => item.value)).toEqual([0.5, 0.3]);
    expect(summary.amounts[0].note).toBe('每斤让价');
  });

  it('斤数、箱数不会被当成金额', () => {
    const summary = summarizeSegments(
      [
        {
          id: 'y',
          speaker: '客户',
          text: '花椒5斤，二荆条干辣椒段8斤，香叶2斤，八角3斤，老抽2箱，价格你看着给。'
        }
      ],
      'conv_3',
      '订货'
    );
    expect(summary.amounts).toHaveLength(0);
  });

  it('总价、抹零这类真实金额仍然识别', () => {
    const summary = summarizeSegments(
      [
        { id: 'z', speaker: '我', text: '这批货总价3860，给您抹到3800整。' },
        { id: 'w', speaker: '客户', text: '费用金额128000元，分两期。' }
      ],
      'conv_4',
      '结算'
    );
    const values = summary.amounts.map((item) => item.value);
    expect(values).toContain(3800);
    expect(values).toContain(128000);
  });
});
