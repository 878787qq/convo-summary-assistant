import { describe, expect, it } from 'vitest';
import {
  parseImportPayload,
  type ImportMediaFile
} from '../../apps/desktop/src/services/importService';

const FILE = '0001_a32e2c67e292.jpg';
const DATA_URL = `data:image/jpeg;base64,${'B'.repeat(64)}`;

function mediaFile(): ImportMediaFile {
  return { name: FILE, dataUrl: DATA_URL, mime: 'image/jpeg', size: 6166, relativePath: `media/${FILE}` };
}

function exportJson(messages: unknown[]): string {
  return JSON.stringify({
    metadata: {
      chat: '源宝今天吃什么',
      chat_username: '50523205774@chatroom',
      chat_type: 'group',
      message_count: messages.length,
      media: { requested: true, exported: 1, missing: 0, failed: 0 }
    },
    messages
  });
}

const thumbnailEntry = {
  status: 'exported',
  kind: 'image',
  label: '图片',
  relative_path: `media/${FILE}`,
  sha256: 'a32e2c67e292f0b0b0f0b0f0b0f0b0f0b0f0b0f0b0f0b0f0b0f0b0f0b0',
  bytes: 6166,
  format: 'jpeg',
  decoder: 'v4-dat-aes-ecb+xor+thumbnail',
  note: '仅本机缓存的缩略图（96×210），原图/中图未下载，未联网补齐',
  thumbnail: true
};

function imageMessage(media: unknown[]) {
  return {
    time: '2026-11-08T23:06:19+08:00',
    sender: '韩鑫昊 （大宝）',
    type: '图片',
    content: '[图片]',
    media
  };
}

function parseJson(messages: unknown[]) {
  return parseImportPayload({
    title: '聊天记录',
    text: exportJson(messages),
    sourceType: 'chat-import',
    fileName: '聊天记录.json',
    mediaFiles: [mediaFile()]
  });
}

function parseTxt(exportedLine: string) {
  const text = [
    '会话：源宝今天吃什么',
    '范围：2026-11-08T00:00:00+08:00 至 2026-11-09T00:00:00+08:00（结束时刻不含）',
    '时区：Asia/Shanghai；消息数：1',
    '',
    '[2026-11-08T23:06:19+08:00] [韩鑫昊 （大宝）] [图片]',
    '[图片]',
    exportedLine,
    ''
  ].join('\n');
  return parseImportPayload({
    title: '聊天记录',
    text,
    sourceType: 'chat-import',
    fileName: '聊天记录.txt',
    mediaFiles: [mediaFile()]
  });
}

describe('本机缩略图的导入与标注', () => {
  it('JSON 里 thumbnail=true 的附件可预览并保留标注', () => {
    const record = parseJson([imageMessage([thumbnailEntry])]);
    const attachment = record.segments[0].media?.[0];
    expect(attachment).toMatchObject({
      status: 'exported',
      thumbnail: true,
      hasAsset: true,
      viewable: true,
      format: 'jpeg',
      sizeBytes: 6166
    });
    expect(attachment?.note).toContain('仅本机缓存的缩略图');
    expect(record.mediaSummary).toMatchObject({ exported: 1, missing: 0, available: 1 });
  });

  it('旧导出没有 thumbnail 字段时，从 note 也能识别', () => {
    const { thumbnail, ...legacy } = thumbnailEntry;
    const record = parseJson([imageMessage([legacy])]);
    expect(record.segments[0].media?.[0].thumbnail).toBe(true);
    expect(thumbnail).toBe(true);
  });

  it('普通图片不会被误标成缩略图', () => {
    const plain = { ...thumbnailEntry, thumbnail: undefined, note: '普通图片' };
    const record = parseJson([imageMessage([plain])]);
    expect(record.segments[0].media?.[0].thumbnail).toBeUndefined();
  });

  it('TXT 的「；仅本机缩略图」后缀不会掉进聊天正文', () => {
    const record = parseTxt(
      `  → 媒体已导出：media/${FILE}（jpeg，6166 字节）；仅本机缩略图，原图未下载`
    );
    const segment = record.segments[0];
    expect(segment.media?.[0]).toMatchObject({
      status: 'exported',
      thumbnail: true,
      format: 'jpeg',
      sizeBytes: 6166,
      hasAsset: true
    });
    expect(JSON.stringify(segment)).not.toContain('媒体已导出');
  });

  it('旧格式 TXT（无后缀）仍然完整解析', () => {
    const record = parseTxt(`  → 媒体已导出：media/${FILE}（jpeg，6166 字节）`);
    const attachment = record.segments[0].media?.[0];
    expect(attachment).toMatchObject({
      status: 'exported',
      format: 'jpeg',
      sizeBytes: 6166,
      hasAsset: true
    });
    expect(attachment?.thumbnail).toBeUndefined();
  });
});
