import { describe, expect, it } from 'vitest';
import type { ConversationRecord, ConversationSegment } from '@convo/shared';
import {
  chatKeyOf,
  describeMergeNotice,
  findMergeTarget,
  mergeRecord
} from '../../apps/desktop/src/services/mergeImport';

function segment(id: string, time: string, speaker: string, text: string): ConversationSegment {
  return { id, speaker, text, startedAt: time, kind: 'text' };
}

function record(
  id: string,
  title: string,
  chatUsername: string,
  segments: ConversationSegment[],
  extra: Partial<ConversationRecord> = {}
): ConversationRecord {
  return {
    id,
    sourceType: 'chat-import',
    sourceHash: `${id}-hash`,
    title,
    participants: [...new Set(segments.map((item) => item.speaker))],
    deviceId: 'desktop-local',
    processingMode: 'local',
    segments,
    consent: { granted: true, source: '聊天记录.json', notice: '本机处理', grantedAt: '2026-11-01T00:00:00.000Z' },
    createdAt: '2026-11-01T00:00:00.000Z',
    schemaVersion: 3,
    sourceFormat: 'wechat-json',
    sourceDirectory: `C:/Exports/${id}`,
    sourceMeta: {
      chat: title,
      chatUsername,
      chatType: 'private',
      timezone: 'Asia/Shanghai',
      messageCount: segments.length
    },
    ...extra
  };
}

describe('重复导入：判断是不是同一个聊天对象', () => {
  it('以微信会话 ID 为准，不看标题', () => {
    const old = record('conv_old', '川香阁火锅-李总', 'wxid_lizong', [
      segment('a', '2026-11-01T10:00:00+08:00', '李总', '红花椒 5 斤')
    ]);
    const renamed = record('conv_new', '川香阁（新备注）', 'wxid_lizong', [
      segment('b', '2026-11-02T10:00:00+08:00', '李总', '二荆条 8 斤')
    ]);
    expect(chatKeyOf(old)).toBe('wx:wxid_lizong');
    expect(findMergeTarget([old], renamed)?.id).toBe('conv_old');
  });

  it('没有会话 ID 的旧数据按同格式 + 同名兜底', () => {
    const old = record('conv_old', '老街烧烤摊-赵哥', '', [
      segment('a', '2026-11-01T10:00:00+08:00', '赵哥', '孜然 2 斤')
    ]);
    const incoming = record('conv_new', '老街烧烤摊-赵哥', '', [
      segment('b', '2026-11-02T10:00:00+08:00', '赵哥', '辣椒面 3 斤')
    ]);
    expect(chatKeyOf(old)).toBe('title:老街烧烤摊-赵哥');
    expect(findMergeTarget([old], incoming)?.id).toBe('conv_old');
  });

  it('手动粘贴的普通文本不会被当成同一个聊天对象', () => {
    const plain: ConversationRecord = {
      ...record('conv_plain', '随手记', '', [segment('a', '2026-11-01T10:00:00+08:00', '我', '记一下')]),
      sourceFormat: 'plain-text',
      sourceType: 'manual-paste'
    };
    expect(chatKeyOf(plain)).toBeUndefined();
    expect(findMergeTarget([plain], { ...plain, id: 'conv_other' })).toBeUndefined();
  });
});

describe('重复导入：合并正文', () => {
  const existing = record('conv_old', '川香阁火锅-李总', 'wxid_lizong', [
    segment('a1', '2026-11-01T10:00:00+08:00', '李总', '红花椒 5 斤'),
    segment('a2', '2026-11-01T10:05:00+08:00', '我', '好，明天送到')
  ]);
  const incoming = record('conv_new', '川香阁火锅-李总（后厨）', 'wxid_lizong', [
    segment('b1', '2026-11-01T10:05:00+08:00', '我', '好，明天送到'),
    segment('b2', '2026-11-03T09:00:00+08:00', '李总', '再加二荆条 8 斤')
  ]);

  it('按「时间 + 发送人 + 正文」去重，并按时间排序', () => {
    const { record: merged, added } = mergeRecord(existing, incoming);
    expect(added).toBe(1);
    expect(merged.segments).toHaveLength(3);
    expect(merged.segments.map((item) => item.text)).toEqual([
      '红花椒 5 斤',
      '好，明天送到',
      '再加二荆条 8 斤'
    ]);
    expect(merged.endedAt).toBe('2026-11-03T09:00:00+08:00');
  });

  it('沿用旧会话 id 与创建时间，名称/备注按最新导出更新', () => {
    const { record: merged, changes } = mergeRecord(existing, incoming, { sourceName: '川香阁_20261103' });
    expect(merged.id).toBe('conv_old');
    expect(merged.createdAt).toBe(existing.createdAt);
    expect(merged.title).toBe('川香阁火锅-李总（后厨）');
    expect(merged.chatProfile?.displayName).toBe('川香阁火锅-李总（后厨）');
    expect(merged.chatProfile?.username).toBe('wxid_lizong');
    expect(merged.mergeNotice).toMatchObject({ added: 1, total: 3, sourceName: '川香阁_20261103' });
    expect(changes.some((line) => line.startsWith('名称：'))).toBe(true);
    expect(describeMergeNotice(merged.mergeNotice!)).toContain('新增 1 条消息');
  });

  it('没有新消息时说明「按时间去重」，不会假装新增', () => {
    const { record: merged, added } = mergeRecord(existing, {
      ...incoming,
      title: existing.title,
      segments: [segment('b1', '2026-11-01T10:05:00+08:00', '我', '好，明天送到')]
    });
    expect(added).toBe(0);
    expect(merged.segments).toHaveLength(2);
    expect(merged.mergeNotice?.changes).toContain('已按时间去重，没有新增消息');
  });

  it('合并后媒体统计按新正文重算', () => {
    const withMedia = {
      ...incoming,
      segments: [
        {
          ...segment('b3', '2026-11-04T09:00:00+08:00', '李总', '[图片]'),
          kind: 'image' as const,
          media: [
            {
              id: 'conv_new/IMG_0001.jpg',
              fileName: 'IMG_0001.jpg',
              kind: 'image' as const,
              label: '图片',
              mime: 'image/jpeg',
              status: 'exported' as const,
              hasAsset: true,
              viewable: true
            }
          ]
        }
      ]
    };
    const { record: merged } = mergeRecord(existing, withMedia);
    expect(merged.mediaSummary?.total).toBe(1);
    expect(merged.mediaSummary?.available).toBe(1);
  });
});
