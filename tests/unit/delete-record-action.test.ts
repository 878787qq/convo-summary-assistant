import { describe, expect, it } from 'vitest';
import type { ConversationRecord } from '@convo/shared';
import { matchRecord, parseDeleteRecordIntent, pathKey } from '../../apps/desktop/src/services/deleteRecordAction';

function makeRecord(
  id: string,
  title: string,
  participants: string[],
  sourceDirectory?: string,
  rangeEnd?: string
): ConversationRecord {
  return {
    id, sourceType: 'wechat', sourceHash: 'h', title, participants,
    startedAt: '2026-11-28T10:00:00+08:00', endedAt: '2026-11-28T11:00:00+08:00',
    deviceId: 'd', processingMode: 'local', segments: [], sourceDirectory,
    sourceMeta: rangeEnd ? { chat: title, rangeEnd } : undefined,
    consent: { granted: true, scope: 'local', grantedAt: '2026-11-28T10:00:00+08:00' },
    createdAt: '2026-11-28T10:00:00+08:00', schemaVersion: 1
  } as unknown as ConversationRecord;
}

const records = [
  makeRecord('r1', '韩鑫昊（大宝）', ['韩鑫昊（大宝）']),
  makeRecord('r2', 'zuo耶班群聊', ['李琪骏', '韩鑫昊']),
  makeRecord('r3', '易丙君', ['易丙君']),
  makeRecord('r4', '赵欣瑜', ['赵欣瑜']),
  makeRecord('r5', '韩鑫昊（大宝）', ['韩鑫昊（大宝）'], 'C:\\Users\\Administrator\\Documents\\WeChat Exports\\韩鑫昊（大宝）_20261128_193248_f4eaeb')
];

describe('删除聊天记录动作（不可逆，必须确认）', () => {
  it('解析删除命令并宽松匹配会话标题', () => {
    expect(matchRecord('韩鑫昊', records)!.id).toBe('r1');
    expect(matchRecord('zuo耶班群', records)!.id).toBe('r2');
    expect(matchRecord('不存在的人', records)).toBeUndefined();
  });

  it('首次删除请求只反问确认，不携带 recordId 执行信号', () => {
    const intent = parseDeleteRecordIntent('删除与韩鑫昊的聊天记录', records);
    expect(intent).not.toBeNull();
    expect(intent!.kind).toBe('ask');
    expect(intent!.answer).toContain('不可恢复');
    expect(intent!.clarificationOptions?.length).toBe(2);
    expect(intent!.clarificationOptions![0].value).toContain('确认删除');
  });

  it('识别“微信聊天记录”与“把…删了”等真实说法', () => {
    for (const question of [
      '删除与赵欣瑜的微信聊天记录',
      '删除赵欣瑜的微信聊天记录',
      '把与赵欣瑜的微信聊天记录删了'
    ]) {
      const intent = parseDeleteRecordIntent(question, records);
      expect(intent, question).not.toBeNull();
      expect(intent!.answer).toContain('不可恢复');
      expect(intent!.clarificationOptions?.[0].value).toContain('确认删除');
    }
  });

  it('用户点确认选项后才返回 recordId', () => {
    const intent = parseDeleteRecordIntent('确认删除 韩鑫昊（大宝） 的聊天记录', records);
    expect(intent!.kind).toBe('confirm');
    expect(intent!.recordId).toBe('r1');
    expect(parseDeleteRecordIntent('确认删除赵欣瑜的微信聊天记录', records)!.recordId).toBe('r4');
  });

  it('取消与未匹配目标都不会执行删除', () => {
    expect(parseDeleteRecordIntent('取消删除', records)!.kind).toBe('cancel');
    expect(parseDeleteRecordIntent('删除与陌生人的聊天记录', records)!.recordId).toBeUndefined();
  });

  it('有导出目录时，确认文案明确包含“回收站”和实际路径', () => {
    const target = records.find((record) => record.id === 'r5')!;
    const intent = parseDeleteRecordIntent(`删除与${target.title}的微信聊天记录`, [target])!;
    expect(intent.kind).toBe('ask');
    expect(intent.sourceDirectory).toBe(target.sourceDirectory);
    expect(intent.answer).toContain('回收站');
    expect(intent.answer).toContain(target.sourceDirectory!);
    expect(intent.clarificationOptions![0].label).toContain('含导出文件');
    expect(parseDeleteRecordIntent('确认删除 韩鑫昊（大宝） 的聊天记录', [target])!.sourceDirectory)
      .toBe(target.sourceDirectory);
  });

  it('没有导出目录时只提示仅删会话，不伪造路径', () => {
    const target = records.find((record) => record.id === 'r4')!;
    const intent = parseDeleteRecordIntent(`删除与${target.title}的微信聊天记录`, [target])!;
    expect(intent.sourceDirectory).toBeUndefined();
    expect(intent.answer).toContain('不会动磁盘文件');
    expect(intent.clarificationOptions![0].label).toContain('仅会话');
  });

  it('旧快照可按唯一同名导出目录兜底，多个同名目录时不猜', () => {
    const target = records.find((record) => record.id === 'r4')!;
    const unique = [{
      name: '赵欣瑜_20261128_195611_1de77e',
      path: 'C:\\Users\\Administrator\\Documents\\WeChat Exports\\赵欣瑜_20261128_195611_1de77e'
    }];
    expect(parseDeleteRecordIntent('删除与赵欣瑜的微信聊天记录', [target], { directories: unique })!.sourceDirectory)
      .toBe(unique[0].path);

    const ambiguous = [
      unique[0],
      { name: '赵欣瑜_20261128_201000_abcdef', path: 'C:\\Exports\\赵欣瑜_20261128_201000_abcdef' }
    ];
    const intent = parseDeleteRecordIntent('删除与赵欣瑜的微信聊天记录', [target], { directories: ambiguous })!;
    expect(intent.sourceDirectory).toBeUndefined();
    expect(intent.answer).toContain('2 个同名导出目录');
  });

  it('同名多次导出时，用导出截止时间对齐目录名，避免删错', () => {
    const target = makeRecord(
      'r6',
      '赵欣瑜',
      ['赵欣瑜'],
      undefined,
      '2026-11-28T19:56:11+08:00'
    );
    const directories = [
      { name: '赵欣瑜_20261128_201618_b8050c', path: 'C:\\Exports\\赵欣瑜_20261128_201618_b8050c' },
      { name: '赵欣瑜_20261128_195611_1de77e', path: 'C:\\Exports\\赵欣瑜_20261128_195611_1de77e' }
    ];
    const intent = parseDeleteRecordIntent('删除与赵欣瑜的微信聊天记录', [target], { directories })!;
    expect(intent.sourceDirectory).toBe('C:\\Exports\\赵欣瑜_20261128_195611_1de77e');
    expect(intent.clarificationOptions![0].label).toContain('含导出文件');
  });

  it('普通问题不误判为删除命令', () => {
    expect(parseDeleteRecordIntent('韩鑫昊说过什么', records)).toBeNull();
    expect(parseDeleteRecordIntent('我的待办有哪些', records)).toBeNull();
  });

  it('识别「再次/重新」前缀，不再把删除命令漏给本地模型', () => {
    for (const question of [
      '再次删除与赵欣瑜的微信聊天记录',
      '重新删除与赵欣瑜的微信聊天记录',
      '帮我再次删除与赵欣瑜的微信聊天记录',
      '再麻烦你删除赵欣瑜的微信聊天记录'
    ]) {
      const intent = parseDeleteRecordIntent(question, records);
      expect(intent, question).not.toBeNull();
      expect(intent!.kind, question).toBe('ask');
      expect(intent!.target, question).toBe('赵欣瑜');
    }
  });

  it('应用内会话已删除时，仍能在磁盘上找到同名导出目录并只删文件', () => {
    const withoutRecord = records.filter((record) => record.id !== 'r4');
    const directory = {
      name: '赵欣瑜_20261128_195611_1de77e',
      path: 'C:\\Users\\Administrator\\Documents\\WeChat Exports\\赵欣瑜_20261128_195611_1de77e'
    };
    const intent = parseDeleteRecordIntent('再次删除与赵欣瑜的微信聊天记录', withoutRecord, {
      directories: [directory]
    })!;
    expect(intent.kind).toBe('ask');
    expect(intent.mode).toBe('directory');
    expect(intent.recordId).toBeUndefined();
    expect(intent.sourceDirectory).toBe(directory.path);
    expect(intent.answer).toContain('应用内已经没有与「赵欣瑜」的会话');
    expect(intent.answer).toContain(directory.path);
    expect(intent.answer).toContain('回收站');
    expect(intent.clarificationOptions![0].label).toContain('导出文件夹');

    const confirmed = parseDeleteRecordIntent(intent.clarificationOptions![0].value, withoutRecord, {
      directories: [directory]
    })!;
    expect(confirmed.kind).toBe('confirm');
    expect(confirmed.mode).toBe('directory');
    expect(confirmed.recordId).toBeUndefined();
    expect(confirmed.sourceDirectory).toBe(directory.path);
  });

  it('会话和目录都找不到时，明确说明检查过本机目录且不删任何东西', () => {
    const intent = parseDeleteRecordIntent('删除与陌生人的聊天记录', [], { directories: [] })!;
    expect(intent.kind).toBe('ask');
    expect(intent.sourceDirectory).toBeUndefined();
    expect(intent.directoryTargets).toBeUndefined();
    expect(intent.answer).toContain('没有同名文件夹');
  });

  it('用真实核验结果说明目录里有什么，而不是只凭目录名', () => {
    const withoutRecord = records.filter((record) => record.id !== 'r4');
    const directory = { name: '赵欣瑜_20261128_195611_1de77e', path: 'C:\\Exports\\赵欣瑜_20261128_195611_1de77e' };
    const intent = parseDeleteRecordIntent('删除与赵欣瑜的微信聊天记录', withoutRecord, {
      directories: [directory],
      inspections: {
        [pathKey(directory.path)]: {
          path: directory.path,
          exists: true,
          hasChatLog: true,
          textFile: '聊天记录.json',
          textBytes: 1_258_291,
          mediaCount: 2,
          modified: 0,
          mentions: 37
        }
      }
    })!;
    expect(intent.answer).toContain('已读取 聊天记录.json（1.2 MB）');
    expect(intent.answer).toContain('「赵欣瑜」出现 37 次');
    expect(intent.answer).toContain('media/ 附件 2 个');
  });

  it('目录存在但没有聊天记录时拒绝删除', () => {
    const directory = { name: '赵欣瑜_20261128_195611_1de77e', path: 'C:\\Exports\\赵欣瑜_20261128_195611_1de77e' };
    const intent = parseDeleteRecordIntent('删除与赵欣瑜的微信聊天记录', [], {
      directories: [directory],
      inspections: {
        [pathKey(directory.path)]: {
          path: directory.path,
          exists: true,
          hasChatLog: false,
          textFile: '',
          textBytes: 0,
          mediaCount: 0,
          modified: 0,
          mentions: 0
        }
      }
    })!;
    expect(intent.kind).toBe('cancel');
    expect(intent.answer).toContain('没有聊天记录.json');
    expect(intent.clarificationOptions).toBeUndefined();
  });

  it('同名导出目录有多个时列出来让用户选，不直接删', () => {
    const directories = [
      { name: '赵欣瑜_20261128_195611_1de77e', path: 'C:\\Exports\\赵欣瑜_20261128_195611_1de77e' },
      { name: '赵欣瑜_20261128_201618_b8050c', path: 'C:\\Exports\\赵欣瑜_20261128_201618_b8050c' }
    ];
    const intent = parseDeleteRecordIntent('删除与赵欣瑜的微信聊天记录', [], { directories })!;
    expect(intent.sourceDirectory).toBeUndefined();
    expect(intent.directoryTargets?.length).toBe(2);
    expect(intent.clarificationOptions?.length).toBe(3);
    expect(intent.answer).toContain('2 个同名导出目录');

    const picked = parseDeleteRecordIntent(intent.clarificationOptions![1].value, [], { directories })!;
    expect(picked.kind).toBe('confirm');
    expect(picked.sourceDirectory).toBe(directories[1].path);
  });
});
