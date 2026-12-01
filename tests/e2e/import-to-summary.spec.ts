import { describe, expect, it } from 'vitest';
import { summarizeConversation } from '@convo/agents';
import { buildIndex, searchIndex } from '@convo/rag';
import { parseImportPayload } from '../../apps/desktop/src/services/importService';

describe('导入到摘要与检索端到端流程', () => {
  it('导入文本后可生成摘要并检索到相关片段', () => {
    const record = parseImportPayload({
      title: '供应商报价',
      text: '供应商：报价 6.8 万，包含一年维护。\n我：我承诺下周确认合同。',
      sourceType: 'manual-paste'
    });

    const summary = summarizeConversation(record);
    const index = buildIndex([record]);
    const hits = searchIndex(index, '报价是多少', 3);

    expect(record.segments).toHaveLength(2);
    expect(summary.amounts.length).toBeGreaterThan(0);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].chunk.conversationId).toBe(record.id);
  });
});
