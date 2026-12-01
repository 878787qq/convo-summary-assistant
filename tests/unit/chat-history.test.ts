import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildConversationTurns,
  clearChatHistory,
  loadChatHistory,
  saveChatHistory
} from '../../apps/desktop/src/services/chatHistoryService';

function installStorage() {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); }
  };
  vi.stubGlobal('window', { localStorage });
  return store;
}

describe('知识库问答对话历史持久化', () => {
  beforeEach(() => { installStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('保存后能读回，切界面不丢', () => {
    const messages = [
      { id: 1, role: 'assistant' as const, text: '你好' },
      { id: 2, role: 'user' as const, text: '李琪骏10:06:19说了什么' },
      { id: 3, role: 'assistant' as const, text: '工资表已发', confidence: 1, citations: [{ segmentId: 's1', quote: '工资表' }] }
    ];
    saveChatHistory(messages);
    expect(loadChatHistory()).toEqual(messages);
  });

  it('清空后读回为空', () => {
    saveChatHistory([{ id: 1, role: 'user', text: 'hi' }]);
    clearChatHistory();
    expect(loadChatHistory()).toEqual([]);
  });

  it('坏数据一律丢弃，不让外部污染界面', () => {
    window.localStorage.setItem('convo-knowledge-chat-history-v1', '{坏数据');
    expect(loadChatHistory()).toEqual([]);
    window.localStorage.setItem('convo-knowledge-chat-history-v1', JSON.stringify([
      { id: 1, role: 'user', text: 'ok' },
      { id: 2, role: 'robot', text: 'bad role' }
    ]));
    expect(loadChatHistory()).toEqual([{ id: 1, role: 'user', text: 'ok' }]);
  });

  it('只保留最近 200 条，避免无限增长', () => {
    const many = Array.from({ length: 230 }, (_, i) => ({ id: i, role: 'user' as const, text: `m${i}` }));
    saveChatHistory(many);
    const loaded = loadChatHistory();
    expect(loaded.length).toBe(200);
    expect(loaded[0].text).toBe('m30');
  });

  it('多轮上下文过滤欢迎语并限制轮数', () => {
    const messages = [
      { id: 1, role: 'assistant' as const, text: '你好，我可以基于' },
      { id: 2, role: 'user' as const, text: 'u1' },
      { id: 3, role: 'assistant' as const, text: 'a1' },
      { id: 4, role: 'user' as const, text: 'u2' }
    ];
    const turns = buildConversationTurns(messages, 2);
    expect(turns.map((t) => t.content)).toEqual(['u1', 'a1', 'u2']);
    expect(turns.some((t) => t.content.startsWith('你好'))).toBe(false);
  });
});
