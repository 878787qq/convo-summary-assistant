import { describe, expect, it } from 'vitest';
import {
  REMOTE_REFUSED,
  formatConversationReply,
  formatStatusReply,
  formatTaskReply,
  parseRemoteCommand
} from '../../apps/desktop/src/services/wechatRemote';

describe('微信遥控指令判定', () => {
  it('认出常用查询词', () => {
    expect(parseRemoteCommand('状态').kind).toBe('status');
    expect(parseRemoteCommand('在吗？').kind).toBe('status');
    expect(parseRemoteCommand('最近会话').kind).toBe('conversations');
    expect(parseRemoteCommand('待办').kind).toBe('tasks');
    expect(parseRemoteCommand('帮助').kind).toBe('help');
  });

  it('「抓取」不会被会话查询抢走', () => {
    expect(parseRemoteCommand('抓取微信聊天记录').kind).toBe('fetch');
    expect(parseRemoteCommand('同步一下微信').kind).toBe('fetch');
    expect(parseRemoteCommand('聊天记录').kind).toBe('conversations');
  });

  it('危险动作直接拒绝，不落到任何执行分支', () => {
    const result = parseRemoteCommand('删除全部会话');
    expect(result.kind).toBe('refused');
    expect(parseRemoteCommand('清空聊天记录').kind).toBe('refused');
    expect(parseRemoteCommand('彻底清除数据').kind).toBe('refused');
    if (result.kind === 'refused') expect(result.reason).toBe(REMOTE_REFUSED);
  });

  it('空消息和闲聊都归到未知', () => {
    expect(parseRemoteCommand('   ').kind).toBe('unknown');
    expect(parseRemoteCommand('今天天气不错').kind).toBe('unknown');
  });
});

describe('微信遥控回复格式', () => {
  it('状态回复写清剩余额度', () => {
    const text = formatStatusReply({
      conversationCount: 7,
      loggedIn: true,
      remaining: 6,
      lastInboundAt: 0
    });
    expect(text).toContain('已导入会话：7 个');
    expect(text).toContain('本窗口剩余可发：6 条');
    expect(text).toContain('还没收到过消息');
  });

  it('会话列表最多列 5 条并说明剩余数量', () => {
    const text = formatConversationReply(['A', 'B', 'C', 'D', 'E', 'F', 'G'], 7);
    expect(text).toContain('1. A');
    expect(text).toContain('5. E');
    expect(text).not.toContain('F');
    expect(text).toContain('还有 2 个未列出');
  });

  it('没有会话时给出下一步而不是空列表', () => {
    expect(formatConversationReply([], 0)).toContain('抓取');
  });

  it('待办为空时明确说没有', () => {
    expect(formatTaskReply([])).toBe('今天没有未完成的待办。');
    expect(formatTaskReply(['交水费', '买牛奶'])).toContain('2. 买牛奶');
  });
});
