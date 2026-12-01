import { describe, expect, it } from 'vitest';
import type { ConversationRecord } from '@convo/shared';
import {
  collectSpeakers,
  collectStatements,
  conversationOptionsFor,
  groupByDate,
  statementsToText
} from '../../apps/desktop/src/services/speakerCatalog';
import { splitExportName } from '../../apps/desktop/src/services/importBatch';

const NOW = new Date('2026-12-02T12:00:00+08:00').getTime();

function makeRecord(id: string, title: string, segments: ConversationRecord['segments']): ConversationRecord {
  return {
    id,
    sourceType: 'chat-import',
    sourceHash: `h-${id}`,
    title,
    participants: [title],
    startedAt: '2026-11-01T10:00:00+08:00',
    endedAt: '2026-12-01T10:00:00+08:00',
    deviceId: 'd',
    processingMode: 'local',
    segments,
    consent: { granted: true, scope: 'local', grantedAt: '2026-11-01T10:00:00+08:00' },
    createdAt: '2026-11-01T10:00:00+08:00',
    schemaVersion: 1
  } as unknown as ConversationRecord;
}

const records: ConversationRecord[] = [
  makeRecord('c1', '与李琪骏的会话', [
    {
      id: 's1',
      speaker: '李琪骏',
      text: '这批货周三能到，先按 20 箱备着',
      startedAt: '2026-11-30T09:12:00+08:00'
    },
    {
      id: 's2',
      speaker: '我',
      text: '收到，我让仓库留位置',
      startedAt: '2026-11-30T09:15:00+08:00'
    },
    {
      id: 's6',
      speaker: '李琪骏',
      text: '十月那批账还没对',
      startedAt: '2026-10-01T10:00:00+08:00'
    },
    {
      id: 's3',
      speaker: '系统',
      text: '以上是打招呼的内容',
      startedAt: '2026-11-30T09:00:00+08:00',
      kind: 'system'
    }
  ]),
  makeRecord('c2', '与仓管的会话', [
    {
      id: 's4',
      speaker: '李琪骏',
      text: '把上个月的出入库单发我一份',
      startedAt: '2026-12-01T18:30:00+08:00'
    },
    {
      id: 's5',
      speaker: '未解析成员',
      text: '这个不该出现在候选人里',
      startedAt: '2026-12-01T18:31:00+08:00'
    }
  ])
];

describe('按人查发言：说话人清单', () => {
  it('跳过系统消息与未解析发言人，按条数排序', () => {
    const speakers = collectSpeakers(records);
    expect(speakers.map((item) => item.name)).toEqual(['李琪骏', '我']);
    expect(speakers[0]).toMatchObject({ count: 3, conversations: 2, lastLabel: '2026-12-01' });
  });

  it('空记录返回空清单，不抛错', () => {
    expect(collectSpeakers([])).toEqual([]);
  });
});

describe('按人查发言：原话筛选', () => {
  it('按时间从新到旧列出，且带上会话与时钟', () => {
    const list = collectStatements(records, '李琪骏', { now: NOW });
    expect(list.map((item) => item.segmentId)).toEqual(['s4', 's1', 's6']);
    expect(list[0]).toMatchObject({
      conversationTitle: '与仓管的会话',
      clock: '18:30',
      dateLabel: '2026-12-01'
    });
  });

  it('时间范围只保留范围内的发言', () => {
    expect(collectStatements(records, '李琪骏', { range: '7d', now: NOW })).toHaveLength(2);
    expect(collectStatements(records, '李琪骏', { range: '30d', now: NOW })).toHaveLength(2);
    expect(collectStatements(records, '李琪骏', { range: '90d', now: NOW })).toHaveLength(3);
  });

  it('关键词与会话筛选可叠加', () => {
    expect(collectStatements(records, '李琪骏', { keyword: '出入库', now: NOW })).toHaveLength(1);
    expect(
      collectStatements(records, '李琪骏', { keyword: '出入库', conversationId: 'c1', now: NOW })
    ).toHaveLength(0);
    expect(collectStatements(records, '李琪骏', { conversationId: 'c2', now: NOW })).toHaveLength(1);
  });

  it('同一片段跨会话不会撞 key', () => {
    const list = collectStatements(records, '李琪骏', { now: NOW });
    expect(new Set(list.map((item) => item.key)).size).toBe(list.length);
  });

  it('会话下拉只列出这个人出现过的会话，并按条数排序', () => {
    const options = conversationOptionsFor(records, '我');
    expect(options).toEqual([{ id: 'c1', title: '与李琪骏的会话', count: 1 }]);
  });
});

describe('按人查发言：展示辅助', () => {
  it('按日期分组，保持倒序', () => {
    const list = collectStatements(records, '李琪骏', { now: NOW });
    const groups = groupByDate(list);
    expect(groups.map((group) => group.date)).toEqual(['2026-12-01', '2026-11-30', '2026-10-01']);
    expect(groups[0].items).toHaveLength(1);
  });

  it('导出文本带上日期、会话与正文', () => {
    const text = statementsToText('我', collectStatements(records, '我', { now: NOW }));
    expect(text).toContain('我 的发言（共 1 条）');
    expect(text).toContain('[2026-11-30 09:15] 与李琪骏的会话');
    expect(text).toContain('收到，我让仓库留位置');
  });
});

describe('按人查发言：导出目录名解析', () => {
  it('拆出对象名与导出时间戳', () => {
    expect(splitExportName('韩鑫昊 （大宝）_20261201_170847_acfee8')).toEqual({
      base: '韩鑫昊 （大宝）',
      stamp: '20261201_170847'
    });
  });

  it('名字本身带下划线也不会被截断', () => {
    expect(splitExportName('客户_续约_20261130_090909_cc22dd').base).toBe('客户_续约');
  });

  it('不符合命名规范的目录原样返回', () => {
    expect(splitExportName('手动导出')).toEqual({ base: '手动导出' });
  });
});
