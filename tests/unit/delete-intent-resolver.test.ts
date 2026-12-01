import { describe, expect, it, vi } from 'vitest';
import type { ConversationRecord } from '@convo/shared';
import { resolveDeleteRecordIntent } from '../../apps/desktop/src/services/deleteIntentResolver';
import type { ExportDirectoryInspection } from '../../apps/desktop/src/services/importBundle';

function makeRecord(id: string, title: string, participants: string[]): ConversationRecord {
  return {
    id, sourceType: 'wechat', sourceHash: 'h', title, participants,
    startedAt: '2026-11-28T10:00:00+08:00', endedAt: '2026-11-28T11:00:00+08:00',
    deviceId: 'd', processingMode: 'local', segments: [],
    consent: { granted: true, scope: 'local', grantedAt: '2026-11-28T10:00:00+08:00' },
    createdAt: '2026-11-28T10:00:00+08:00', schemaVersion: 1
  } as unknown as ConversationRecord;
}

const directory = {
  name: '赵欣瑜_20261128_195611_1de77e',
  path: 'C:\\Users\\Administrator\\Documents\\WeChat Exports\\赵欣瑜_20261128_195611_1de77e',
  textFile: '聊天记录.json',
  mediaCount: 0,
  modified: 0
};

function inspection(overrides: Partial<ExportDirectoryInspection> = {}): ExportDirectoryInspection {
  return {
    path: directory.path,
    exists: true,
    hasChatLog: true,
    textFile: '聊天记录.json',
    textBytes: 2_097_152,
    mediaCount: 0,
    modified: 0,
    mentions: 12,
    ...overrides
  };
}

describe('agent 删除：先核验磁盘再确认', () => {
  it('应用内会话已删除时，核验导出目录内容后再给出确认选项', async () => {
    const inspectDirectory = vi.fn().mockResolvedValue(inspection());
    const intent = await resolveDeleteRecordIntent('再次删除与赵欣瑜的微信聊天记录', [], {
      listDirectories: async () => [directory],
      inspectDirectory
    });
    expect(inspectDirectory).toHaveBeenCalledWith(directory.path, '赵欣瑜');
    expect(intent!.kind).toBe('ask');
    expect(intent!.mode).toBe('directory');
    expect(intent!.sourceDirectory).toBe(directory.path);
    expect(intent!.answer).toContain('已读取 聊天记录.json（2.0 MB）');
    expect(intent!.answer).toContain('「赵欣瑜」出现 12 次');
  });

  it('目录已不存在时明确说明，不再声称可以删文件', async () => {
    const intent = await resolveDeleteRecordIntent('删除与赵欣瑜的微信聊天记录', [], {
      listDirectories: async () => [directory],
      inspectDirectory: async () => inspection({ exists: false, hasChatLog: false, textBytes: 0 })
    });
    expect(intent!.kind).toBe('cancel');
    expect(intent!.answer).toContain('已经不存在');
    expect(intent!.sourceDirectory).toBeUndefined();
  });

  it('目录列表读取失败时退回只删会话，不猜磁盘路径', async () => {
    const records = [makeRecord('r1', '易丙君', ['易丙君'])];
    const intent = await resolveDeleteRecordIntent('删除与易丙君的聊天记录', records, {
      listDirectories: async () => {
        throw new Error('非桌面端');
      },
      inspectDirectory: async () => inspection()
    });
    expect(intent!.kind).toBe('ask');
    expect(intent!.sourceDirectory).toBeUndefined();
    expect(intent!.answer).toContain('不会动磁盘文件');
  });

  it('普通问题不触发目录扫描', async () => {
    const listDirectories = vi.fn().mockResolvedValue([directory]);
    const intent = await resolveDeleteRecordIntent('赵欣瑜说过什么', [], {
      listDirectories,
      inspectDirectory: async () => inspection()
    });
    expect(intent).toBeNull();
    expect(listDirectories).not.toHaveBeenCalled();
  });

  it('确认执行时不再重复核验目录', async () => {
    const inspectDirectory = vi.fn();
    const intent = await resolveDeleteRecordIntent('确认删除导出文件夹 赵欣瑜_20261128_195611_1de77e', [], {
      listDirectories: async () => [directory],
      inspectDirectory
    });
    expect(intent!.kind).toBe('confirm');
    expect(intent!.sourceDirectory).toBe(directory.path);
    expect(inspectDirectory).not.toHaveBeenCalled();
  });
});
