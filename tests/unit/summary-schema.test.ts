import { describe, expect, it } from 'vitest';
import {
  SUMMARY_LIMITS,
  SUMMARY_SCHEMA_VERSION,
  canonicalSummaryJson,
  fingerprintSegments,
  isSummaryStale,
  migrateSummary,
  normalizeSummary
} from '@convo/shared';

const base = {
  conversationId: 'conv_1',
  brief: '客户确认下周一到货',
  keyPoints: ['客户：周三之前要给报价', '老板：可以先报个区间'],
  decisions: ['按 12 元每斤报价'],
  todos: [{ text: '发报价单', dueAt: '2026-12-03' }],
  amounts: [{ value: 12, currency: 'CNY', context: '每斤报价' }],
  commitments: [{ text: '我们负责送货' }],
  citations: [{ segmentId: 'seg_1', quote: '周三之前' }],
  generatedAt: '2026-12-01T10:00:00.000Z',
  promptVersion: 4
};

describe('normalizeSummary', () => {
  it('补齐 schemaVersion 与默认字段', () => {
    const { summary } = normalizeSummary(base);
    expect(summary.schemaVersion).toBe(SUMMARY_SCHEMA_VERSION);
    expect(summary.conversationId).toBe('conv_1');
    expect(summary.todos[0]).toEqual({ text: '发报价单', dueAt: '2026-12-03' });
  });

  it('缺少会话 ID 时直接报错，不产出半条数据', () => {
    expect(() => normalizeSummary({ brief: 'x' })).toThrow('conversationId');
  });

  it('丢弃「明天」这类相对日期，并记录问题', () => {
    const { summary, issues } = normalizeSummary({
      ...base,
      todos: [{ text: '回访', dueAt: '明天' }]
    });
    expect(summary.todos[0].dueAt).toBeUndefined();
    expect(issues.some((issue) => issue.path === 'todos[0].dueAt')).toBe(true);
  });

  it('接受 ISO 日期时间并保留', () => {
    const { summary } = normalizeSummary({
      ...base,
      todos: [{ text: '回访', dueAt: '2026-12-05T09:30' }]
    });
    expect(summary.todos[0].dueAt).toBe('2026-12-05T09:30');
  });

  it('要点去重且按上限截断', () => {
    const many = Array.from({ length: SUMMARY_LIMITS.keyPoints + 5 }, (_, index) => `要点${index}`);
    const { summary } = normalizeSummary({ ...base, keyPoints: [...many, '要点0'] });
    expect(summary.keyPoints).toHaveLength(SUMMARY_LIMITS.keyPoints);
    expect(new Set(summary.keyPoints).size).toBe(summary.keyPoints.length);
  });

  it('超长 brief 截断而不是丢弃', () => {
    const { summary } = normalizeSummary({ ...base, brief: '很'.repeat(1000) });
    expect(summary.brief.length).toBeLessThanOrEqual(SUMMARY_LIMITS.brief);
    expect(summary.brief.endsWith('…')).toBe(true);
  });

  it('未知片段 ID 的引用被剔除', () => {
    const { summary, issues } = normalizeSummary(
      {
        ...base,
        citations: [
          { segmentId: 'seg_1', quote: '周三之前' },
          { segmentId: 'seg_missing', quote: '不存在的引用' }
        ]
      },
      { segmentIds: new Set(['seg_1']) }
    );
    expect(summary.citations).toHaveLength(1);
    expect(issues.some((issue) => issue.path === 'citations[1].segmentId')).toBe(true);
  });

  it('keyPointMedia 与 keyPoints 对齐', () => {
    const { summary, issues } = normalizeSummary(
      {
        ...base,
        keyPoints: ['A', 'B'],
        keyPointMedia: [[], []]
      },
      { segmentIds: new Set(['seg_1']) }
    );
    expect(summary.keyPointMedia).toHaveLength(2);
    expect(issues.some((issue) => issue.path === 'keyPointMedia')).toBe(false);
  });

  it('keyPointMedia 长度不一致时按要点数对齐并报告', () => {
    const { summary, issues } = normalizeSummary({
      ...base,
      keyPoints: ['A', 'B', 'C'],
      keyPointMedia: [[]]
    });
    expect(summary.keyPointMedia).toHaveLength(3);
    expect(issues.some((issue) => issue.path === 'keyPointMedia')).toBe(true);
  });

  it('兼容旧数据的字符串待办', () => {
    const { summary } = normalizeSummary({ ...base, todos: ['跟进尾款'] });
    expect(summary.todos[0]).toEqual({ text: '跟进尾款' });
  });

  it('金额不是数字时跳过该条', () => {
    const { summary, issues } = normalizeSummary({
      ...base,
      amounts: [{ value: '十块', context: '报价' }, { value: 8, context: '运费' }]
    });
    expect(summary.amounts).toHaveLength(1);
    expect(issues.some((issue) => issue.path === 'amounts[0].value')).toBe(true);
  });

  it('元信息缺字段时补安全默认值', () => {
    const { summary } = normalizeSummary({ ...base, meta: { source: 'cloud-model' } });
    expect(summary.meta?.source).toBe('cloud-model');
    expect(summary.meta?.model).toBe('unknown');
    expect(summary.meta?.truncated).toBe(false);
  });

  it('未知来源标记为 imported 而不是丢弃整条摘要', () => {
    const { summary, issues } = normalizeSummary({ ...base, meta: { source: '外星模型' } });
    expect(summary.meta?.source).toBe('imported');
    expect(issues.some((issue) => issue.path === 'meta.source')).toBe(true);
  });
});

describe('migrateSummary', () => {
  it('给没有版本号的老摘要补上版本', () => {
    const migrated = migrateSummary({ conversationId: 'c', brief: 'x' }) as { schemaVersion: number };
    expect(migrated.schemaVersion).toBe(SUMMARY_SCHEMA_VERSION);
  });

  it('已是当前版本时原样返回', () => {
    const input = { ...base, schemaVersion: SUMMARY_SCHEMA_VERSION };
    expect(migrateSummary(input)).toBe(input);
  });

  it('非对象输入原样返回，交给上层报错', () => {
    expect(migrateSummary('not-a-summary')).toBe('not-a-summary');
  });
});

describe('canonicalSummaryJson', () => {
  it('字段顺序不同也得到同样的字符串', () => {
    const a = normalizeSummary(base).summary;
    const b = normalizeSummary({ ...base }).summary;
    expect(canonicalSummaryJson(a)).toBe(canonicalSummaryJson(b));
  });

  it('内容不同则字符串不同', () => {
    const a = normalizeSummary(base).summary;
    const b = normalizeSummary({ ...base, brief: '改了' }).summary;
    expect(canonicalSummaryJson(a)).not.toBe(canonicalSummaryJson(b));
  });
});

describe('内容指纹', () => {
  const segments = [
    { id: 'seg_1', text: '周三之前给报价' },
    { id: 'seg_2', text: '好' }
  ];

  it('同一内容指纹稳定', () => {
    expect(fingerprintSegments(segments)).toBe(fingerprintSegments([...segments]));
  });

  it('新增片段后指纹变化', () => {
    expect(fingerprintSegments(segments)).not.toBe(
      fingerprintSegments([...segments, { id: 'seg_3', text: '追加' }])
    );
  });

  it('摘要带指纹时可判断是否过期', () => {
    const fingerprint = fingerprintSegments(segments);
    const { summary } = normalizeSummary({
      ...base,
      meta: { source: 'rule', model: 'rule-based', promptVersion: 4, inputChars: 10, durationMs: 1, truncated: false, contentFingerprint: fingerprint }
    });
    expect(isSummaryStale(summary, fingerprint)).toBe(false);
    expect(isSummaryStale(summary, fingerprintSegments([...segments, { id: 'seg_3', text: 'x' }]))).toBe(true);
  });

  it('老摘要没有指纹时返回未知', () => {
    expect(isSummaryStale(normalizeSummary(base).summary, 'whatever')).toBeUndefined();
  });
});
