import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildAgentTurns,
  createAgentConversation,
  loadAgentConversations,
  makeAgentEntry,
  saveAgentConversations,
  titleFromPrompt
} from '../../apps/desktop/src/services/agentChatStore';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
  clear() { this.map.clear(); }
}

beforeEach(() => {
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();
});

describe('智能体对话存储', () => {
  it('第一句用户输入会截成标题', () => {
    expect(titleFromPrompt('  今天   有哪些待办？ ')).toBe('今天 有哪些待办？');
    expect(titleFromPrompt('一二三四五六七八九十一二三四五六七八九十')).toBe('一二三四五六七八九十一二三四五六七八…');
    expect(titleFromPrompt('   ')).toBe('新对话');
  });

  it('保存后能读回，并保留落地按钮与选项', () => {
    const conversation = createAgentConversation();
    conversation.messages.push(
      makeAgentEntry('user', '看下待办'),
      makeAgentEntry('assistant', '还有 2 件', {
        action: { label: '打开任务中心', tab: 'tasks' },
        choices: [{ label: '只看今天', value: '今天有哪些待办？' }]
      })
    );
    saveAgentConversations([conversation]);

    const loaded = loadAgentConversations();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].messages[1].action).toEqual({ label: '打开任务中心', tab: 'tasks' });
    expect(loaded[0].messages[1].choices?.[0].value).toBe('今天有哪些待办？');
  });

  it('坏数据整条丢弃，不抛异常', () => {
    (globalThis as unknown as { localStorage: MemoryStorage }).localStorage.setItem(
      'convo-agent-conversations-v1',
      JSON.stringify([{ id: 'ok', title: '正常', at: 1, messages: [] }, { id: '' }, 'x', null])
    );
    const loaded = loadAgentConversations();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe('ok');
  });

  it('没有存储时返回空数组', () => {
    expect(loadAgentConversations()).toEqual([]);
  });

  it('多轮上下文只取最近的对话', () => {
    const conversation = createAgentConversation();
    for (let index = 0; index < 10; index += 1) {
      conversation.messages.push(makeAgentEntry(index % 2 === 0 ? 'user' : 'assistant', `第 ${index} 句`));
    }
    const turns = buildAgentTurns(conversation, 2);
    expect(turns).toHaveLength(4);
    expect(turns[0].content).toBe('第 6 句');
  });
});
