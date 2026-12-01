import { afterEach, describe, expect, it } from 'vitest';
import type { ConversationRecord, SummaryResult, TaskItem } from '@convo/shared';
import {
  createBackupPayload, readBackupPayload, storageRepository
} from '../../apps/desktop/src/services/storageRepository';
import {
  createTaskFile, isTaskItem, mergeTasks, parseTaskFile
} from '../../apps/desktop/src/services/taskStore';

const record = {
  id: 'conv_1', sourceType: 'chat-import', sourceHash: 'hash', title: '测试会话',
  participants: ['我'], deviceId: 'desktop-local', processingMode: 'local',
  segments: [{ id: 'seg_1', speaker: '我', text: '交报名表' }],
  consent: {
    granted: true, source: 'chat.json', notice: '用户确认', grantedAt: '2026-11-24T00:00:00.000Z'
  },
  createdAt: '2026-11-24T00:00:00.000Z', schemaVersion: 2
} as ConversationRecord;

const summary: SummaryResult = {
  schemaVersion: 1,
  conversationId: 'conv_1', brief: '摘要', keyPoints: ['交报名表'], decisions: [],
  todos: [], amounts: [], commitments: [], citations: [],
  generatedAt: '2026-11-24T00:00:00.000Z', promptVersion: 2
};

const task: TaskItem = {
  id: 'task_1', title: '交报名表', status: 'open', project: 'conv_1',
  fingerprint: 'a3b2699f', createdAt: '2026-11-24T01:00:00.000Z',
  updatedAt: '2026-11-24T01:00:00.000Z', dueAt: '2026-11-25',
  source: { conversationId: 'conv_1', quote: '请于周三前交报名表' }
};

let originalWindow: unknown;
afterEach(() => {
  (globalThis as Record<string, unknown>).window = originalWindow;
});

function installStorage(seed: Record<string, string>) {
  originalWindow = (globalThis as Record<string, unknown>).window;
  const store = new Map(Object.entries(seed));
  (globalThis as Record<string, unknown>).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); }
    }
  };
  return store;
}

describe('0.3.0 快照 v2 与备份兼容', () => {
  it('v2 备份原样带回任务，v1 备份补空任务数组', () => {
    const v2 = createBackupPayload({ records: [record], summaries: [summary], tasks: [task] });
    const parsed = JSON.parse(v2);
    // 0.5.0 起快照升到 v3（摘要结构冻结），导出仍是 v1/v2 兼容读取
    expect(parsed.version).toBe(3);
    expect(readBackupPayload(v2).tasks).toEqual([task]);

    const v1 = JSON.stringify({
      kind: 'convo-local-snapshot', version: 1,
      exportedAt: '2026-11-23T00:00:00.000Z', app: 'convo-summary-assistant',
      snapshot: { records: [record], summaries: [summary] }
    });
    const restored = readBackupPayload(v1);
    expect(restored.records).toEqual([record]);
    expect(restored.tasks).toEqual([]);
  });

  it('v1 备份里结构不完整的记录仍然被拒绝', () => {
    const broken = JSON.stringify({
      kind: 'convo-local-snapshot', version: 1, exportedAt: 'x',
      app: 'convo-summary-assistant',
      snapshot: { records: [{ id: 'bad' }], summaries: [] }
    });
    expect(() => readBackupPayload(broken)).toThrow('结构不完整');
  });

  it('任务结构不合法的 v2 备份被拒绝', () => {
    const bad = JSON.stringify({
      kind: 'convo-local-snapshot', version: 2, exportedAt: 'x',
      app: 'convo-summary-assistant',
      snapshot: { records: [], summaries: [], tasks: [{ id: 'x' }] }
    });
    expect(() => readBackupPayload(bad)).toThrow('结构不完整');
  });

  it('localStorage 从 v1 自动迁移到 v2，不丢会话与摘要', () => {
    const store = installStorage({
      'convo-assistant-snapshot-v1': JSON.stringify({ records: [record], summaries: [summary] })
    });
    const loaded = storageRepository.load();
    expect(loaded.records).toEqual([record]);
    expect(loaded.summaries).toEqual([summary]);
    expect(loaded.tasks).toEqual([]);
    expect(store.has('convo-assistant-snapshot-v2')).toBe(true);

    storageRepository.save({ records: [], summaries: [], tasks: [task] });
    expect(storageRepository.load().tasks).toEqual([task]);
    storageRepository.clear();
    expect(store.has('convo-assistant-snapshot-v2')).toBe(false);
    expect(store.has('convo-assistant-snapshot-v1')).toBe(false);
  });
});

describe('共享任务文件与双向合并', () => {
  it('createTaskFile / parseTaskFile 往返且拒绝坏结构', () => {
    const file = createTaskFile([task], '2026-11-24T02:00:00.000Z');
    const text = JSON.stringify(file);
    expect(file.schemaVersion).toBe(1);
    expect(parseTaskFile(text)).toEqual([task]);
    expect(parseTaskFile('{broken')).toEqual([]);
    expect(parseTaskFile('{"tasks":{}}')).toEqual([]);
    expect(parseTaskFile('{"tasks":[{"id":"x"}]}')).toEqual([]);
    expect(isTaskItem(task)).toBe(true);
  });

  it('按 updatedAt 取较新版本，新增项不会被覆盖', () => {
    const newer: TaskItem = { ...task, status: 'done', updatedAt: '2026-11-24T03:00:00.000Z' };
    const remoteOnly: TaskItem = {
      ...task, id: 'task_mcp', title: 'MCP 新建', updatedAt: '2026-11-24T02:30:00.000Z'
    };
    const merged = mergeTasks([task], [newer, remoteOnly]);
    expect(merged).toHaveLength(2);
    expect(merged.find((item) => item.id === 'task_1')?.status).toBe('done');
    expect(merged.find((item) => item.id === 'task_mcp')?.title).toBe('MCP 新建');
  });

  it('本地较新时不被远端旧状态回退', () => {
    const local: TaskItem = { ...task, status: 'done', updatedAt: '2026-11-24T05:00:00.000Z' };
    const remote: TaskItem = { ...task, status: 'open', updatedAt: '2026-11-24T02:00:00.000Z' };
    expect(mergeTasks([local], [remote])[0].status).toBe('done');
  });
});
