import { describe, expect, it } from 'vitest';
import type { ConversationRecord } from '@convo/shared';
import {
  batchProgress,
  buildBatchItems,
  formatBatchSummary,
  isDirectoryImported,
  pendingItems,
  summarizeBatch,
  type BatchItem
} from '../../apps/desktop/src/services/importBatch';
import {
  isCancelBatchImport,
  looksLikeBatchImportCommand,
  parseBatchImportQuestion
} from '../../apps/desktop/src/services/importAction';

function makeRecord(id: string, title: string, sourceDirectory?: string): ConversationRecord {
  return {
    id,
    sourceType: 'chat-import',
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
    path: 'C:\\Exports\\赵欣瑜_20261128_195611_1de77e',
    textFile: '聊天记录.json',
    mediaCount: 12,
    modified: 1_700_000_000
  },
  {
    name: '源宝今天吃什么_20261129_101010_aa11bb',
    path: 'C:\\Exports\\源宝今天吃什么_20261129_101010_aa11bb',
    textFile: '聊天记录.txt',
    mediaCount: 3,
    modified: 1_700_000_100
  },
  {
    name: '客户续约_20261130_090909_cc22dd',
    path: 'C:\\Exports\\客户续约_20261130_090909_cc22dd',
    textFile: '聊天记录.json',
    mediaCount: 0,
    modified: 1_700_000_200
  }
];

const records = [makeRecord('r1', '赵欣瑜', directories[0].path)];

describe('批量导入：同一对象多次导出', () => {
  const twice = [
    {
      name: '韩鑫昊_20261201_170847_acfee8',
      path: 'C:////Exports////韩鑫昊_20261201_170847_acfee8',
      textFile: '聊天记录.json',
      mediaCount: 1,
      modified: 1_700_002_000
    },
    {
      name: '韩鑫昊_20261130_214157_c8a621',
      path: 'C:////Exports////韩鑫昊_20261130_214157_c8a621',
      textFile: '聊天记录.json',
      mediaCount: 1,
      modified: 1_700_001_000
    },
    {
      name: '赵欣瑜_20261128_195611_1de77e',
      path: 'C:////Exports////赵欣瑜_20261128_195611_1de77e',
      textFile: '聊天记录.json',
      mediaCount: 12,
      modified: 1_700_000_000
    }
  ];

  it('按对象名归组，组内最新的排第一', () => {
    const items = buildBatchItems(twice, []);
    expect(items.map((item) => item.groupKey)).toEqual(['韩鑫昊', '韩鑫昊', '赵欣瑜']);
    expect(items.slice(0, 2).map((item) => item.groupIndex)).toEqual([1, 2]);
    expect(items[0].groupCount).toBe(2);
    expect(items[2].groupCount).toBe(1);
    expect(items[0].name).toContain('20261201');
    expect(items[1].name).toContain('20261130');
  });

  it('多次导出的每一项仍然可以单独勾选，默认都勾上', () => {
    const items = buildBatchItems(twice, []);
    expect(items.every((item) => item.checked)).toBe(true);
    expect(pendingItems(items)).toHaveLength(3);
  });
});

describe('批量导入：清单与进度', () => {
  it('已导入过的目录默认不勾选，其余默认勾选', () => {
    const items = buildBatchItems(directories, records);
    expect(items).toHaveLength(3);
    const first = items.find((item) => item.path === directories[0].path)!;
    expect(first.alreadyImported).toBe(true);
    expect(first.checked).toBe(false);
    expect(items.filter((item) => item.checked)).toHaveLength(2);
  });

  it('旧数据没有 sourceDirectory 时按标题对齐目录名', () => {
    const legacy = [makeRecord('r0', '赵欣瑜')];
    expect(isDirectoryImported(directories[0], legacy)).toBe(true);
    expect(isDirectoryImported(directories[2], legacy)).toBe(false);
  });

  it('执行队列只跑勾选且未处理完的项，进度按已处理计数', () => {
    const items = buildBatchItems(directories, records);
    const queue = pendingItems(items);
    expect(queue.map((item) => item.name)).not.toContain(directories[0].name);

    const working: BatchItem[] = items.map((item) =>
      item.checked ? { ...item, status: 'done' as const, imported: 1 } : item
    );
    expect(batchProgress(working)).toMatchObject({ total: 3, done: 2, failed: 0, percent: 67 });
    const summary = summarizeBatch(working, '2026-11-30T10:00:00.000Z');
    expect(summary).toMatchObject({ total: 3, done: 2, failed: 0, skipped: 0, records: 2 });
    expect(formatBatchSummary(summary)).toBe('本次批量导入：成功 2 项，共生成 2 条新会话。');
  });

  it('同一聊天对象重复导出时，合并结果写进批量汇总', () => {
    const items = buildBatchItems(directories, records).map((item, index) =>
      index === 0
        ? { ...item, status: 'done' as const, imported: 0, merged: 1, mergedMessages: 12 }
        : item
    );
    items[1] = { ...items[1], status: 'done' as const, imported: 1 };
    const summary = summarizeBatch(items);
    expect(summary.mergedRecords).toBe(1);
    expect(summary.mergedMessages).toBe(12);
    expect(formatBatchSummary(summary)).toContain('1 个聊天对象合并进已有会话并补入 12 条消息');
  });

  it('失败项也计入进度，不会被当成没跑', () => {
    const items = buildBatchItems(directories, records).map((item) =>
      item.checked ? { ...item, status: 'failed' as const, message: '正文缺失' } : item
    );
    expect(batchProgress(items).percent).toBe(67);
    expect(formatBatchSummary(summarizeBatch(items))).toContain('失败 2 项');
  });
});

describe('agent 联动：批量导入命令', () => {
  it('只列待导入目录，并给出可点的确认项', () => {
    expect(looksLikeBatchImportCommand('批量导入')).toBe(true);
    const intent = parseBatchImportQuestion('批量导入', directories, records, null);
    expect(intent?.kind).toBe('ask');
    expect(intent?.paths).toEqual([directories[1].path, directories[2].path]);
    expect(intent?.answer).toContain('还有 2 个导出目录没导入');
    expect(intent?.clarificationOptions?.[0]).toEqual({
      label: '确认批量导入 2 项',
      value: '确认批量导入 2 项'
    });
  });

  it('确认后返回本次执行范围，由工作台入队', () => {
    const intent = parseBatchImportQuestion('确认批量导入 2 项', directories, records, null);
    expect(intent?.kind).toBe('confirm');
    expect(intent?.paths).toHaveLength(2);
  });

  it('取消批量导入单独识别，避免被当成普通删除取消', () => {
    expect(isCancelBatchImport('取消批量导入')).toBe(true);
    expect(isCancelBatchImport('取消删除')).toBe(false);
  });

  it('进度查询只读真实结果，并提示还有多少待导入', () => {
    const intent = parseBatchImportQuestion('导入进度怎么样了', directories, records, {
      at: '2026-11-30T11:00:00.000Z',
      total: 2,
      done: 2,
      failed: 0,
      skipped: 0,
      records: 5
    });
    expect(intent?.kind).toBe('status');
    expect(intent?.answer).toContain('成功 2 项');
    expect(intent?.answer).toContain('共生成 5 条会话');
    expect(intent?.answer).toContain('还有 2 个导出目录没导入');
  });

  it('全部导入过时明确说没有待处理目录', () => {
    const all = [
      makeRecord('r1', '赵欣瑜', directories[0].path),
      makeRecord('r2', '源宝今天吃什么', directories[1].path),
      makeRecord('r3', '客户续约', directories[2].path)
    ];
    const intent = parseBatchImportQuestion('把本机所有导出都导入', directories, all, null);
    expect(intent?.kind).toBe('status');
    expect(intent?.answer).toContain('都已经在应用内');
  });

  it('普通问答不会被当成批量导入', () => {
    expect(looksLikeBatchImportCommand('微信聊天记录怎么导入')).toBe(false);
    expect(parseBatchImportQuestion('微信聊天记录怎么导入', directories, records, null)).toBeNull();
  });
});
