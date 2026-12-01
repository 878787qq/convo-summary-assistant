import { describe, expect, it } from 'vitest';
import { parseImportPayload } from '../../apps/desktop/src/services/importService';

function importJson(messages: unknown[]) {
  return parseImportPayload({
    title: '聊天记录',
    text: JSON.stringify({
      metadata: {
        chat: '合成群',
        chat_username: 'synthetic@chatroom',
        chat_type: 'group',
        message_count: messages.length
      },
      messages
    }),
    sourceType: 'chat-import',
    fileName: '聊天记录.json'
  });
}

const baseQuote = {
  time: '2026-11-10T00:02:05+08:00',
  sender: '合成发言人',
  type: '引用消息'
};

describe('引用消息结构化展示', () => {
  it('新导出：用 quoted_sender / quoted_content 生成引用块，正文只留标题', () => {
    const record = importJson([
      {
        ...baseQuote,
        content: '合成回复 [↩ 合成备注（当时：合成旧昵称）: 合成原文]',
        app_message: {
          app_type: 57,
          kind: 'quote',
          label: '引用消息',
          title: '合成回复',
          quoted_sender: '合成备注（当时：合成旧昵称）',
          quoted_content: '合成原文',
          quoted_type: 1,
          summary: '合成回复 [↩ 合成备注（当时：合成旧昵称）: 合成原文]'
        }
      }
    ]);
    const segment = record.segments[0];
    expect(segment.text).toBe('合成回复');
    expect(segment.reference?.sender).toBe('合成备注（当时：合成旧昵称）');
    expect(segment.reference?.content).toBe('合成原文');
    expect(segment.text).not.toContain('[↩');
    expect(segment.text).not.toContain(']');
  });

  it('旧导出：群聊 ID 不显示为署名，方括号尾缀也不再出现在正文', () => {
    const record = importJson([
      {
        ...baseQuote,
        content: '合成回复 [↩ 10000000001@chatroom: 合成原文]',
        app_message: {
          app_type: 57,
          kind: 'quote',
          label: '引用消息',
          title: '合成回复',
          quoted_sender: '10000000001@chatroom',
          quoted_content: '合成原文',
          summary: '合成回复 [↩ 10000000001@chatroom: 合成原文]'
        }
      }
    ]);
    const segment = record.segments[0];
    expect(segment.text).toBe('合成回复');
    expect(segment.reference?.sender).toBeUndefined();
    expect(segment.reference?.content).toBe('合成原文');
    expect(segment.text).not.toContain('@chatroom');
    expect(segment.text).not.toContain(']');
  });

  it('缺少 title 时从正文剥离 [↩ …] 尾缀', () => {
    const record = importJson([
      {
        ...baseQuote,
        content: '合成回复 [↩ 合成旧昵称: 合成原文]',
        app_message: {
          kind: 'quote',
          quoted_sender: '合成旧昵称',
          quoted_content: '合成原文',
          summary: '合成回复 [↩ 合成旧昵称: 合成原文]'
        }
      }
    ]);
    expect(record.segments[0].text).toBe('合成回复');
    expect(record.segments[0].reference?.sender).toBe('合成旧昵称');
  });

  it('系统消息与群公告正文不被引用逻辑改写', () => {
    const record = importJson([
      {
        time: '2026-11-09T23:59:13+08:00',
        sender: '系统',
        type: '修改群名',
        content: '"合成成员甲"修改群名为“合成群名乙”'
      },
      {
        time: '2026-11-09T23:54:47+08:00',
        sender: '我',
        type: '群公告',
        content: '群公告 | 合成公告正文'
      }
    ]);
    expect(record.segments[0].text).toBe('"合成成员甲"修改群名为“合成群名乙”');
    expect(record.segments[1].text).toBe('群公告 | 合成公告正文');
    expect(record.segments[0].reference).toBeUndefined();
    expect(record.segments[1].reference).toBeUndefined();
  });
});
