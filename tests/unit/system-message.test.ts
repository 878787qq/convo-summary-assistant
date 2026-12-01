import { describe, expect, it } from 'vitest';
import { parseImportPayload } from '../../apps/desktop/src/services/importService';

function importJson(messages: unknown[], metadata: Record<string, unknown> = {}) {
  return parseImportPayload({
    title: '聊天记录',
    text: JSON.stringify({
      metadata: {
        chat: '源宝今天吃什么',
        chat_username: 'synthetic@chatroom',
        chat_type: 'group',
        message_count: messages.length,
        ...metadata
      },
      messages
    }),
    sourceType: 'chat-import',
    fileName: '聊天记录.json'
  });
}

const rename = {
  time: '2026-11-09T23:56:33+08:00',
  sender: '系统',
  sender_username: '',
  local_type: '10000',
  type: '修改群名',
  content: '你修改群名为 “源宝今天吃什么”'
};

const recall = {
  time: '2026-11-09T23:59:59+08:00',
  sender: '系统',
  sender_username: '',
  local_type: '10002',
  type: '撤回',
  content: '“合成成员甲” 撤回了一条消息'
};

describe('系统消息按微信原生格式识别', () => {
  it('新版导出：is_system / system_event 显式标记为系统提示', () => {
    const record = importJson([
      { ...rename, is_system: true, system_event: 'group_rename' },
      { ...recall, is_system: true, system_event: 'recall' }
    ]);
    expect(record.segments.map((segment) => segment.kind)).toEqual(['system', 'system']);
    expect(record.segments.map((segment) => segment.speaker)).toEqual(['系统', '系统']);
    // 微信原生提示不带「修改群名」这类类型徽章。
    expect(record.segments.every((segment) => segment.kindLabel === undefined)).toBe(true);
    expect(record.segments[0].text).toBe('你修改群名为 “源宝今天吃什么”');
    expect(record.segments[1].text).toBe('“合成成员甲” 撤回了一条消息');
  });

  it('旧版导出：没有 is_system 时靠 sender=系统 + 事件标签 / local_type 兜底', () => {
    const record = importJson([rename, recall]);
    expect(record.segments.map((segment) => segment.kind)).toEqual(['system', 'system']);
    expect(record.segments.every((segment) => segment.kindLabel === undefined)).toBe(true);
  });

  it('所有微信系统事件标签都识别为系统提示，不再渲染成带头像的普通气泡', () => {
    const labels = [
      '拍一拍', '撤回', '加入群聊', '移出群聊', '退出群聊', '修改群名', '群公告',
      '群管理员', '群主变更', '解散群聊', '添加好友', '红包', '转账/收款', '通话',
      '置顶', '系统消息'
    ];
    const record = importJson(
      labels.map((label, index) => ({
        time: `2026-11-09T23:${String(index).padStart(2, '0')}:00+08:00`,
        sender: '系统',
        type: label,
        content: `合成提示 ${index}`
      }))
    );
    expect(record.segments).toHaveLength(labels.length);
    expect(record.segments.every((segment) => segment.kind === 'system')).toBe(true);
  });

  it('成员消息不会因 type 恰好叫「通话」而被误判为系统提示', () => {
    const record = importJson([
      { time: '2026-11-09T23:00:00+08:00', sender: '合成成员甲', type: '通话', content: '合成正文' }
    ]);
    expect(record.segments[0].kind).not.toBe('system');
    expect(record.segments[0].speaker).toBe('合成成员甲');
  });

  it('合并转发里的系统提示也统一识别', () => {
    const record = importJson([
      {
        time: '2026-11-09T23:00:00+08:00',
        sender: '我',
        type: '合并转发',
        content: '',
        forwarded_messages: [rename]
      }
    ]);
    expect(record.segments[0].forwardedSegments?.[0].kind).toBe('system');
  });
});

describe('发送方未解析提示不再误报', () => {
  it('旧版导出的 unresolved_sender_count=4 全是系统提示：不再出现「发送方未能解析」警告', () => {
    const record = importJson(
      [rename, rename, rename, recall],
      { unresolved_sender_count: 4 }
    );
    expect(record.warnings ?? []).toEqual([]);
  });

  it('真正未匹配到通讯录的成员消息仍然如实提示，且说明系统提示不计入', () => {
    const record = importJson([
      { time: '2026-11-09T23:00:00+08:00', sender: '', type: '文本', content: '合成正文' },
      rename
    ]);
    const warnings = record.warnings ?? [];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('1 条消息');
    expect(warnings[0]).toContain('系统提示本身没有发送人');
    expect(record.segments[0].speaker).toBe('未解析的发送方');
    expect(record.segments[0].kind).not.toBe('system');
  });

  it('不显示误导性的「已标记为未解析的发送方」旧文案', () => {
    const record = importJson([rename, recall], { unresolved_sender_count: 4 });
    expect(JSON.stringify(record.warnings ?? [])).not.toContain('已标记为');
  });
});

describe('TXT 导入的系统提示', () => {
  it('[时间] [系统] [修改群名] 解析为系统提示，不带类型徽章', () => {
    const text = [
      '会话：源宝今天吃什么',
      '范围：2026-11-09T00:00:00+08:00 至 2026-11-10T00:00:00+08:00（结束时刻不含）',
      '时区：Asia/Shanghai；消息数：2',
      '合并转发中展开的原始消息数：0',
      '',
      '[2026-11-09T23:56:33+08:00] [系统] [修改群名]',
      '你修改群名为 “源宝今天吃什么”',
      '',
      '[2026-11-09T23:59:59+08:00] [系统] [撤回]',
      '“合成成员甲” 撤回了一条消息',
      ''
    ].join('\n');
    const record = parseImportPayload({
      title: '聊天记录',
      text,
      sourceType: 'chat-import',
      fileName: '聊天记录.txt'
    });
    expect(record.sourceFormat).toBe('wechat-txt');
    expect(record.segments.map((segment) => segment.kind)).toEqual(['system', 'system']);
    expect(record.segments.every((segment) => segment.kindLabel === undefined)).toBe(true);
  });
});

describe('拍一拍消息（截图场景）', () => {
  const patText = '“鞋子会飞” 拍了拍 “李琪骏（熊大）” 说请我喝百香果';

  it('旧导出的分享卡片式拍一拍识别为系统消息，消除未解析发送方', () => {
    const record = importJson([
      {
        time: '2026-11-28T10:07:55+08:00',
        sender: '',
        sender_username: '',
        local_type: '49',
        type: '分享卡片',
        content: patText
      }
    ]);
    expect(record.segments).toHaveLength(1);
    expect(record.segments[0].kind).toBe('system');
    expect(record.segments[0].speaker).toBe('系统');
    expect(record.segments[0].text).toContain('拍了拍');
    expect(record.segments[0].kindLabel).toBeUndefined();
    expect(JSON.stringify(record.warnings ?? [])).not.toContain('未匹配到发送人');
  });

  it('新导出带 is_system 标记的拍一拍同样按系统渲染', () => {
    const record = importJson([
      {
        time: '2026-11-28T10:07:55+08:00',
        sender: '系统',
        local_type: '10000',
        type: '拍一拍',
        content: patText,
        is_system: true,
        system_event: 'pat'
      }
    ]);
    expect(record.segments[0].kind).toBe('system');
    expect(record.segments[0].text).toContain('拍了拍');
  });

  it('普通分享卡片不会被误判为拍一拍', () => {
    const record = importJson([
      { time: '2026-11-28T10:08:00+08:00', sender: '', type: '分享卡片', content: '某 App 的分享链接' }
    ]);
    expect(record.segments[0].kind).not.toBe('system');
  });
});
