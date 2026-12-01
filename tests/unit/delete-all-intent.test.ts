import { describe, expect, it, vi } from 'vitest';
import type { ConversationRecord } from '@convo/shared';
import {
  looksLikeDeleteCommand,
  parseDeleteRecordIntent
} from '../../apps/desktop/src/services/deleteRecordAction';
import { resolveDeleteRecordIntent } from '../../apps/desktop/src/services/deleteIntentResolver';

function makeRecord(
  id: string,
  title: string,
  sourceType: ConversationRecord['sourceType'],
  sourceDirectory?: string
): ConversationRecord {
  return {
    id,
    sourceType,
    sourceHash: `h-${id}`,
    title,
    participants: [title],
    startedAt: '2026-11-28T10:00:00+08:00',
    endedAt: '2026-11-28T11:00:00+08:00',
    deviceId: 'd',
    processingMode: 'local',
    segments: [],
    ...(sourceDirectory ? { sourceDirectory } : {}),
    consent: { granted: true, scope: 'local', grantedAt: '2026-11-28T10:00:00+08:00' },
    createdAt: '2026-11-28T10:00:00+08:00',
    schemaVersion: 1
  } as unknown as ConversationRecord;
}

const directories = [
  {
    name: '赵欣瑜_20261128_195611_1de77e',
    path: 'C:\\Users\\Administrator\\Documents\\WeChat Exports\\赵欣瑜_20261128_195611_1de77e',
    textFile: '聊天记录.json',
    mediaCount: 12,
    modified: 0
  },
  {
    name: '源宝今天吃什么_20261129_101010_aa11bb',
    path: 'C:\\Users\\Administrator\\Documents\\WeChat Exports\\源宝今天吃什么_20261129_101010_aa11bb',
    textFile: '聊天记录.txt',
    mediaCount: 0,
    modified: 0
  }
];

const records = [
  makeRecord('r1', '赵欣瑜', 'chat-import', directories[0].path),
  makeRecord('r2', '项目沟通', 'manual-paste')
];

describe('agent 删除：全量导出内容', () => {
  it('「删除该软件导出的所有聊天记录」按全量删除解析，不再漏给检索', () => {
    expect(looksLikeDeleteCommand('删除该软件导出的所有聊天记录')).toBe(true);
    const intent = parseDeleteRecordIntent('删除该软件导出的所有聊天记录', records, { directories });
    expect(intent?.kind).toBe('ask');
    expect(intent?.mode).toBe('all');
    expect(intent?.paths).toHaveLength(2);
    expect(intent?.answer).toContain('1 条从导出目录导入的会话');
    expect(intent?.answer).toContain('2 个导出文件夹');
    expect(intent?.answer).toContain('手动粘贴与通话转写的 1 条会话不属于导出内容');
    expect(intent?.clarificationOptions?.[0].value).toBe('确认删除全部导出内容');
  });

  it('确认后返回全量删除，范围就是刚才列出的目录', () => {
    const intent = parseDeleteRecordIntent('确认删除全部导出内容', records, { directories });
    expect(intent?.kind).toBe('confirm');
    expect(intent?.mode).toBe('all');
    expect(intent?.paths).toEqual(directories.map((directory) => directory.path));
  });

  it('「删除所有聊天记录」「把导出的记录全删了」也认', () => {
    expect(parseDeleteRecordIntent('删除所有聊天记录', records, { directories })?.mode).toBe('all');
    expect(parseDeleteRecordIntent('把导出的记录全删了', records, { directories })?.mode).toBe('all');
    expect(parseDeleteRecordIntent('清空所有导出文件夹', records, { directories })?.mode).toBe('all');
  });

  it('口语前缀与其它写法都能落到全量删除', () => {
    for (const question of [
      '帮我删除该软件导出的所有聊天记录',
      '删除本机所有导出记录',
      '把本机导出的内容都清掉',
      '删除所有导出的会话',
      '清空全部已导出的内容'
    ]) {
      expect(looksLikeDeleteCommand(question), question).toBe(true);
      expect(parseDeleteRecordIntent(question, records, { directories })?.mode, question).toBe('all');
    }
  });

  it('「删除本软件所有导出的聊天记录」不再被当成人名「本软件所有导出」', () => {
    const intent = parseDeleteRecordIntent('删除本软件所有导出的聊天记录', records, { directories });
    expect(intent?.mode).toBe('all');
    expect(intent?.answer).toContain('2 个导出文件夹');
    expect(intent?.answer).not.toContain('同名文件夹');
  });

  it('范围词漏网时退回全量确认，而不是「没有同名文件夹」', () => {
    const intent = parseDeleteRecordIntent('删除本软件的聊天记录', records, { directories });
    expect(intent?.mode).toBe('all');
    expect(intent?.answer).not.toContain('应用内没有与');
  });

  it('真正不存在的联系人仍如实说明找不到', () => {
    const intent = parseDeleteRecordIntent('删除与张三的微信聊天记录', records, { directories });
    expect(intent?.mode).toBe('directory');
    expect(intent?.answer).toContain('应用内没有与「张三」的会话');
  });

  it('指向具体某人时仍走单条删除，不会被全量规则吃掉', () => {
    const intent = parseDeleteRecordIntent('删除与赵欣瑜的微信聊天记录', records, { directories });
    expect(intent?.mode).toBe('record');
    expect(intent?.recordId).toBe('r1');
  });

  it('普通提问与没有范围词的删除都返回 null', () => {
    expect(looksLikeDeleteCommand('怎么删除聊天记录')).toBe(false);
    expect(parseDeleteRecordIntent('怎么删除聊天记录', records, { directories })).toBeNull();
    expect(parseDeleteRecordIntent('删除聊天记录', records, { directories })).toBeNull();
  });

  it('没有导出内容时直接说明，不给假确认', () => {
    const intent = parseDeleteRecordIntent('删除该软件导出的所有聊天记录', [], { directories: [] });
    expect(intent?.kind).toBe('cancel');
    expect(intent?.answer).toContain('没有可删除的内容');
  });

  it('编排层不会为全量删除去读每个目录的正文', async () => {
    const inspectDirectory = vi.fn();
    const intent = await resolveDeleteRecordIntent('删除该软件导出的所有聊天记录', records, {
      listDirectories: async () => directories,
      inspectDirectory
    });
    expect(intent?.mode).toBe('all');
    expect(inspectDirectory).not.toHaveBeenCalled();
  });
});
