import { describe, expect, it } from 'vitest';
import type { ConversationRecord, SummaryResult } from '@convo/shared';
import { createBackupPayload, readBackupPayload } from '../../apps/desktop/src/services/storageRepository';

const record: ConversationRecord = {
  id: 'conv_1',
  sourceType: 'chat-import',
  sourceHash: 'hash',
  title: '测试会话',
  participants: ['我'],
  deviceId: 'desktop-local',
  processingMode: 'local',
  segments: [{ id: 'seg_1', speaker: '我', text: '你好' }],
  consent: {
    granted: true,
    source: 'chat.json',
    notice: '用户确认',
    grantedAt: '2026-11-23T00:00:00.000Z'
  },
  createdAt: '2026-11-23T00:00:00.000Z',
  schemaVersion: 2
};

const summary: SummaryResult = {
  schemaVersion: 1,
  conversationId: 'conv_1',
  brief: '简短摘要',
  keyPoints: ['你好'],
  decisions: [],
  todos: [],
  amounts: [],
  commitments: [],
  citations: [],
  generatedAt: '2026-11-23T00:00:00.000Z',
  promptVersion: 2
};

describe('本地数据备份', () => {
  it('导出后可原样读回会话与摘要', () => {
    const payload = createBackupPayload({ records: [record], summaries: [summary] });
    const restored = readBackupPayload(payload);
    expect(restored.records).toEqual([record]);
    expect(restored.summaries).toEqual([summary]);
  });

  it('拒绝非当前应用的备份文件', () => {
    const payload = JSON.stringify({ kind: 'other-app', version: 1, snapshot: {} });
    expect(() => readBackupPayload(payload)).toThrow('不是当前应用支持的本地数据备份文件');
  });

  it('拒绝结构不完整的备份文件', () => {
    const payload = JSON.stringify({
      kind: 'convo-local-snapshot',
      version: 1,
      exportedAt: '2026-11-23T00:00:00.000Z',
      app: 'convo-summary-assistant',
      snapshot: { records: [{ id: 'bad' }], summaries: [] }
    });
    expect(() => readBackupPayload(payload)).toThrow('结构不完整');
  });
});
