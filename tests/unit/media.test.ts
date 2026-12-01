import { describe, expect, it } from 'vitest';
import { summarizeConversation } from '@convo/agents';
import {
  posterAssetId,
  splitKeyPointMedia,
  type ConversationRecord,
  type MediaHighlight
} from '@convo/shared';
import {
  buildMediaIndex,
  collectMediaAssets,
  disableMediaAssets,
  parseImportPayload,
  type ImportMediaFile
} from '../../apps/desktop/src/services/importService';
import {
  inlineRenderKind,
  OPEN_WITH_SYSTEM_ACTIONS,
  videoNeedsCover
} from '../../apps/desktop/src/components/MediaAttachmentView';

const DATA_URL = `data:image/png;base64,${'A'.repeat(64)}`;

function mediaFile(name = '0002_45731f7b4a4f.png', dataUrl = DATA_URL): ImportMediaFile {
  return { name, dataUrl, mime: 'image/png', size: 48, relativePath: `media/${name}` };
}

function exportJson(messages: unknown[], exported = 1): string {
  return JSON.stringify({
    metadata: {
      chat: '源宝今天吃什么',
      chat_username: '50523205774@chatroom',
      chat_type: 'group',
      message_count: messages.length,
      media: { requested: true, exported, missing: 0, failed: 0 }
    },
    messages
  });
}

const stickerMessage = {
  time: '2026-11-09T23:56:38+08:00',
  sender: '我',
  type: '表情',
  content: '[表情]',
  media: [
    {
      status: 'exported',
      kind: 'sticker',
      label: '表情',
      relative_path: 'media/0002_45731f7b4a4f.png',
      sha256: '45731f7b4a4fe80c25a00192eb57a48de4b7ede3646062e195aef97a212eca97',
      bytes: 46518,
      format: 'png',
      decoder: 'v4-emoticon-aes-cbc'
    }
  ]
};

const missingImageMessage = {
  time: '2026-11-08T23:06:19+08:00',
  sender: '韩鑫昊 （大宝）',
  type: '图片',
  content: '[图片]',
  media: [{ status: 'missing', kind: 'image', label: '图片', reason: 'no_local_cache_matched' }]
};

function parseJsonWithMedia(messages: unknown[], files: ImportMediaFile[] = [mediaFile()]) {
  return parseImportPayload({
    title: '聊天记录',
    text: exportJson(messages),
    sourceType: 'chat-import',
    fileName: '聊天记录.json',
    mediaFiles: files
  });
}

describe('微信导出媒体导入', () => {
  it('把 JSON 里的图片/表情清单解析成可预览附件并写入会话统计', () => {
    const record = parseJsonWithMedia([stickerMessage]);
    const attachment = record.segments[0].media?.[0];
    expect(record.segments[0].kind).toBe('sticker');
    expect(attachment).toMatchObject({
      status: 'exported',
      kind: 'sticker',
      label: '表情',
      fileName: '0002_45731f7b4a4f.png',
      mime: 'image/png',
      hasAsset: true,
      viewable: true,
      sizeBytes: 46518,
      format: 'png'
    });
    expect(attachment?.id.startsWith(`${record.id}/`)).toBe(true);
    expect(attachment?.segmentId).toBe(record.segments[0].id);
    expect(record.mediaSummary).toMatchObject({ total: 1, exported: 1, available: 1, missing: 0 });
    expect(record.warnings).toEqual([]);
  });

  it('本机缺失的附件保留记录但不可预览', () => {
    const record = parseJsonWithMedia([missingImageMessage], []);
    const attachment = record.segments[0].media?.[0];
    expect(attachment).toMatchObject({ status: 'missing', kind: 'image', hasAsset: false, viewable: false });
    expect(attachment?.reason).toBe('no_local_cache_matched');
    expect(record.mediaSummary?.missing).toBe(1);
    expect(record.mediaSummary?.available).toBe(0);
  });

  it('没有随目录导入文件时给出可见警告，不伪装成已导入', () => {
    const record = parseImportPayload({
      title: '聊天记录',
      text: exportJson([stickerMessage]),
      sourceType: 'chat-import',
      fileName: '聊天记录.json'
    });
    expect(record.segments[0].media?.[0].hasAsset).toBe(false);
    expect(record.warnings?.join(' ')).toContain('未导入的文件只保留记录');
  });

  it('从 TXT 的「→ 媒体已导出」行还原附件，且不把清单当聊天正文', () => {
    const text = [
      '会话：项目群',
      '范围：2026-11-09T00:00:00+08:00 至 2026-11-10T00:00:00+08:00（结束时刻不含）',
      '时区：Asia/Shanghai；消息数：2',
      '',
      '[2026-11-09T23:56:38+08:00] [我] [表情]',
      '[表情]',
      '  → 媒体已导出：media/0002_45731f7b4a4f.png（png，46518 字节）',
      '',
      '[2026-11-08T23:06:19+08:00] [韩鑫昊 （大宝）] [图片]',
      '[图片]',
      '  → 媒体：本机无已缓存文件，未导出（不联网补齐）',
      ''
    ].join('\n');
    const record = parseImportPayload({
      title: '聊天记录',
      text,
      sourceType: 'chat-import',
      fileName: '聊天记录.txt',
      mediaFiles: [mediaFile()]
    });
    expect(record.segments).toHaveLength(2);
    expect(record.segments[0].text).toBe('[表情]');
    expect(record.segments[0].media?.[0]).toMatchObject({
      status: 'exported',
      kind: 'sticker',
      fileName: '0002_45731f7b4a4f.png',
      sizeBytes: 46518,
      hasAsset: true,
      viewable: true
    });
    expect(record.segments[1].media?.[0]).toMatchObject({ status: 'missing', hasAsset: false });
    expect(record.mediaSummary).toMatchObject({ total: 2, available: 1, missing: 1 });
    expect(record.segments.some((segment) => segment.text.includes('→ 媒体'))).toBe(false);
  });

  it('拒绝路径穿越、非白名单扩展名、非法 dataUrl 与超大文件', () => {
    const huge = `data:image/png;base64,${'A'.repeat(20)}`;
    const index = buildMediaIndex([
      mediaFile('../outside.png'),
      mediaFile('evil.exe'),
      mediaFile('not-data.png', 'javascript:alert(1)'),
      { name: 'huge.png', dataUrl: huge, mime: 'image/png', size: 999 * 1024 * 1024, relativePath: 'media/huge.png' },
      mediaFile('0002_45731f7b4a4f.png')
    ]);
    expect([...index.keys()]).toEqual(['0002_45731f7b4a4f.png']);
  });

  it('多条消息引用同一个文件时只写入一份媒体数据', () => {
    const record = parseJsonWithMedia([stickerMessage, { ...stickerMessage, time: '2026-11-10T00:01:03+08:00' }]);
    const assets = collectMediaAssets([record], [mediaFile()]);
    expect(assets).toHaveLength(1);
    expect(assets[0].id).toBe(`${record.id}/0002_45731f7b4a4f.png`);
    expect(assets[0].dataUrl).toBe(DATA_URL);
  });

  it('媒体库写入失败时把附件标为不可查看并保留警告', () => {
    const record = parseJsonWithMedia([stickerMessage]);
    const [degraded] = disableMediaAssets([record], '媒体库不可用');
    expect(degraded.segments[0].media?.[0].hasAsset).toBe(false);
    expect(degraded.segments[0].media?.[0].viewable).toBe(false);
    expect(degraded.mediaSummary?.available).toBe(0);
    expect(degraded.warnings).toContain('媒体库不可用');
  });

  it('摘要包含媒体统计与可跳回原文的媒体引用', () => {
    const record: ConversationRecord = parseJsonWithMedia([stickerMessage, missingImageMessage]);
    const summary = summarizeConversation(record);
    expect(summary.brief).toContain('媒体附件');
    expect(summary.mediaSummary).toMatchObject({ total: 2, available: 1, missing: 1 });
    expect(summary.mediaHighlights).toHaveLength(2);
    expect(summary.mediaHighlights?.[0]).toMatchObject({
      segmentId: record.segments[0].id,
      fileName: '0002_45731f7b4a4f.png',
      kind: 'sticker'
    });
    // 媒体二进制绝不进入摘要文本或引用
    expect(JSON.stringify(summary)).not.toContain(DATA_URL);
    expect(JSON.stringify(summary)).not.toContain('base64');
  });

  it('关键要点按索引携带媒体引用，可把 [表情]/[图片] 解析成对应附件', () => {
    const record = parseJsonWithMedia([stickerMessage, missingImageMessage]);
    const summary = summarizeConversation(record);
    expect(summary.promptVersion).toBe(4);
    expect(summary.keyPoints).toHaveLength(2);
    expect(summary.keyPointMedia).toHaveLength(2);
    expect(summary.keyPointMedia?.[0]).toMatchObject([
      {
        segmentId: record.segments[0].id,
        attachmentId: record.segments[0].media?.[0].id,
        kind: 'sticker'
      }
    ]);
    expect(summary.keyPointMedia?.[1]).toMatchObject([{ kind: 'image' }]);
    // 引用里仍然只有 id，没有文件本体
    expect(JSON.stringify(summary)).not.toContain(DATA_URL);
    expect(JSON.stringify(summary)).not.toContain('base64');

    const parts = splitKeyPointMedia(summary.keyPoints[0], summary.keyPointMedia?.[0] ?? []);
    expect(parts[0].text).toContain('我');
    expect(parts.find((part) => part.ref)?.label).toBe('表情');
    expect(parts.find((part) => part.ref)?.ref?.segmentId).toBe(record.segments[0].id);
  });

  it('占位符按顺序匹配同类型附件，缺附件或类型不符时保留原文字且不错位', () => {
    const refs: MediaHighlight[] = [
      { segmentId: 's1', attachmentId: 'a1', fileName: 'a.png', kind: 'image', label: '图片' },
      { segmentId: 's1', attachmentId: 'a2', fileName: 'b.png', kind: 'sticker', label: '表情' }
    ];
    const parts = splitKeyPointMedia('甲：[图片] 乙：[表情] 丙：[图片]', refs);
    expect(parts.filter((part) => part.ref).map((part) => part.ref?.attachmentId)).toEqual(['a1', 'a2']);
    expect(parts.filter((part) => !part.ref).map((part) => part.text).join('')).toContain('[图片]');
    // 类型不匹配的资源不会被拿来顶替
    expect(splitKeyPointMedia('甲：[语音]', refs).some((part) => part.ref)).toBe(false);
    expect(splitKeyPointMedia('纯文本要点', refs)).toEqual([{ text: '纯文本要点' }]);
  });

  it('表情被导出端标成 image 时仍能在关键要点里显示', () => {
    const refs: MediaHighlight[] = [
      { segmentId: 's1', attachmentId: 'a1', fileName: 'a.png', kind: 'image', label: '表情' }
    ];
    expect(splitKeyPointMedia('我：[表情]', refs).find((part) => part.ref)?.ref?.attachmentId).toBe('a1');
  });
});

describe('内嵌媒体渲染方式（严格按 MIME）', () => {
  const base = {
    id: 'conv/media',
    fileName: '0001_b9e93c42284d.mp4',
    label: '视频',
    status: 'exported' as const,
    hasAsset: true,
    viewable: true
  };

  it('mp4 的 dataUrl 判定为视频，绝不当成图片用 <img> 渲染', () => {
    expect(inlineRenderKind({ ...base, mime: 'video/mp4' }, true)).toBe('video');
    expect(inlineRenderKind({ ...base, mime: 'video/x-matroska' }, true)).toBe('video');
  });

  it('图片仍判定为图片，语音/音频判定为音频', () => {
    expect(inlineRenderKind({ ...base, mime: 'image/gif', kind: 'sticker' } as never, true)).toBe('image');
    expect(inlineRenderKind({ ...base, mime: 'audio/mpeg', kind: 'voice' } as never, true)).toBe('audio');
  });

  it('viewable 为 true 但 MIME 不支持内嵌时归为 unsupported，不渲染坏图', () => {
    expect(inlineRenderKind({ ...base, mime: 'application/zip' } as never, true)).toBe('unsupported');
  });

  it('没有 dataUrl 或没有文件本体时不尝试内嵌渲染', () => {
    expect(inlineRenderKind({ ...base, mime: 'video/mp4' }, false)).toBe('unsupported');
    expect(inlineRenderKind({ ...base, mime: 'image/png', hasAsset: false }, true)).toBe('unsupported');
  });

  it('真机视频导出条目的 MIME 由文件名推导为 video/mp4', () => {
    const record = parseImportPayload({
      title: '聊天记录',
      text: exportJson(
        [
          {
            time: '2026-11-24T14:22:23+08:00',
            sender: '蓓牡',
            type: '视频',
            content: '[视频]',
            media: [
              {
                status: 'exported',
                kind: 'video',
                label: '视频',
                relative_path: 'media/0001_b9e93c42284d.mp4',
                bytes: 475070,
                format: 'mp4'
              }
            ]
          }
        ],
        1
      ),
      sourceType: 'chat-import',
      fileName: '聊天记录.json',
      mediaFiles: [
        {
          name: '0001_b9e93c42284d.mp4',
          dataUrl: `data:video/mp4;base64,${'A'.repeat(64)}`,
          mime: 'video/mp4',
          size: 475070,
          relativePath: 'media/0001_b9e93c42284d.mp4'
        }
      ]
    });
    const attachment = record.segments[0].media?.[0];
    expect(attachment).toMatchObject({
      kind: 'video',
      mime: 'video/mp4',
      status: 'exported',
      hasAsset: true,
      viewable: true
    });
    expect(inlineRenderKind(attachment!, true)).toBe('video');
  });
});

describe('H.265 视频封面回退（WebView 无 HEVC 扩展时不显示空白）', () => {
  const h265VideoEntry = {
    status: 'exported',
    kind: 'video',
    label: '视频',
    relative_path: 'media/0001_b9e93c42284d.mp4',
    sha256: 'b9e93c42284d1e52d5d83bd9155a554a5da957100c6043cae63d4c8db32c77ea',
    bytes: 475070,
    format: 'mp4',
    codec: 'hvc1',
    poster_path: 'media/0001_b9e93c42284d_poster.jpg',
    poster_sha256: '5b8ab6fbbba881ece4c80291f560ea3bbecfef379a83c502b6e93bcdf7ebed97',
    note: 'H.265/HEVC 编码，内置播放器可能无法解码画面，请用本机程序打开观看'
  };

  function parseWithPoster() {
    const posterDataUrl = `data:image/jpeg;base64,${'B'.repeat(64)}`;
    return parseImportPayload({
      title: '聊天记录',
      text: exportJson([{
        time: '2026-11-24T14:22:23+08:00',
        sender: '蓓牡',
        type: '视频',
        content: '[视频]',
        media: [h265VideoEntry]
      }], 1),
      sourceType: 'chat-import',
      fileName: '聊天记录.json',
      mediaFiles: [
        {
          name: '0001_b9e93c42284d.mp4',
          dataUrl: `data:video/mp4;base64,${'A'.repeat(64)}`,
          mime: 'video/mp4',
          size: 475070,
          relativePath: 'media/0001_b9e93c42284d.mp4',
          localPath: 'D://WeChat Exports\\蓓牡\\media\\0001_b9e93c42284d.mp4'
        },
        {
          name: '0001_b9e93c42284d_poster.jpg',
          dataUrl: posterDataUrl,
          mime: 'image/jpeg',
          size: 45229,
          relativePath: 'media/0001_b9e93c42284d_poster.jpg'
        }
      ]
    });
  }

  it('导出 JSON 的 codec / poster_path 正确落到附件元数据', () => {
    const record = parseWithPoster();
    const attachment = record.segments[0].media?.[0];
    expect(attachment).toMatchObject({
      kind: 'video',
      codec: 'hvc1',
      posterPath: '0001_b9e93c42284d_poster.jpg',
      hasAsset: true,
      viewable: true
    });
  });

  it('H.265 视频被判定为需要封面回退，普通 mp4 不受影响', () => {
    const record = parseWithPoster();
    const attachment = record.segments[0].media![0];
    expect(videoNeedsCover(attachment)).toBe(true);
    expect(videoNeedsCover({ ...attachment, codec: 'avc1' })).toBe(false);
    expect(videoNeedsCover({ ...attachment, codec: undefined })).toBe(false);
  });

  it('封面作为独立资产存入媒体库，视频本体仍走本机路径', () => {
    const record = parseWithPoster();
    const assets = collectMediaAssets([record], [{
      name: '0001_b9e93c42284d.mp4',
      dataUrl: '',
      mime: 'video/mp4',
      size: 475070,
      relativePath: 'media/0001_b9e93c42284d.mp4',
      localPath: 'D://WeChat Exports\\蓓牡\\media\\0001_b9e93c42284d.mp4'
    }, {
      name: '0001_b9e93c42284d_poster.jpg',
      dataUrl: `data:image/jpeg;base64,${'B'.repeat(64)}`,
      mime: 'image/jpeg',
      size: 45229,
      relativePath: 'media/0001_b9e93c42284d_poster.jpg'
    }]);
    const attachment = record.segments[0].media![0];
    const ids = assets.map((item) => item.id);
    expect(ids).toContain(posterAssetId(attachment.id));
    // 视频本体大于内嵌上限时不应写进 IndexedDB
    expect(ids).not.toContain(attachment.id);
  });

  it('旧导出缺失封面字段时保持兼容，不崩溃也不误判', () => {
    const record = parseImportPayload({
      title: '聊天记录',
      text: exportJson([{
        time: '2026-11-24T14:22:23+08:00',
        sender: '蓓牡',
        type: '视频',
        content: '[视频]',
        media: [{ ...h265VideoEntry, codec: undefined, poster_path: undefined }]
      }], 1),
      sourceType: 'chat-import',
      fileName: '聊天记录.json',
      mediaFiles: []
    });
    const attachment = record.segments[0].media?.[0];
    expect(attachment?.codec).toBeUndefined();
    expect(attachment?.posterPath).toBeUndefined();
    expect(videoNeedsCover(attachment!)).toBe(false);
  });
});

describe('选择打开方式（系统默认关联失效时仍可用）', () => {
  it('提供系统选择界面、打开所在文件夹、系统默认三种兜底方式', () => {
    const ids = OPEN_WITH_SYSTEM_ACTIONS.map((action) => action.id);
    expect(ids).toContain('windows_choose');
    expect(ids).toContain('reveal');
    expect(ids).toContain('system_default');
    for (const action of OPEN_WITH_SYSTEM_ACTIONS) {
      expect(action.label.length).toBeGreaterThan(0);
      expect(action.detail.length).toBeGreaterThan(0);
    }
  });

  it('「让 Windows 选择其他应用」文案明确指向可选任意已安装程序', () => {
    const choose = OPEN_WITH_SYSTEM_ACTIONS.find((action) => action.id === 'windows_choose');
    expect(choose?.label).toContain('其他应用');
    expect(choose?.detail).toContain('已安装程序');
  });

  it('系统默认方式明确提示关联可能失效，避免用户只看到无上下文的错误框', () => {
    const fallback = OPEN_WITH_SYSTEM_ACTIONS.find((action) => action.id === 'system_default');
    expect(fallback?.detail).toContain('找不到应用程序');
  });
});
