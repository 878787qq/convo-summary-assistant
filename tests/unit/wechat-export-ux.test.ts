import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildMediaIndex,
  collectMediaAssets,
  parseImportPayload,
  type ImportMediaFile
} from '../../apps/desktop/src/services/importService';
import {
  appendExportHistory,
  clearExportHistory,
  loadExportHistory,
  parentDirectory
} from '../../apps/desktop/src/services/exportHistory';
import {
  clearExportPreferences,
  loadExportPreferences,
  saveExportPreferences
} from '../../apps/desktop/src/services/wechatExportPreferences';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
  clear() { this.map.clear(); }
}

beforeEach(() => {
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();
});

describe('导出选项记忆', () => {
  it('保存一次后重新读取会恢复会话、时间窗与媒体选择', () => {
    saveExportPreferences({
      consented: true,
      dbDir: 'D:/wx/db_storage',
      keyword: '报名',
      selected: ['a@chatroom', 'b@chatroom'],
      mode: 'resume',
      minutes: 60,
      start: '',
      end: '',
      outputRoot: 'D:/exports',
      allChats: false,
      overlapMinutes: 240,
      messageKeywords: '截止,待办',
      withActivity: true,
      mediaConsented: true,
      mediaKinds: ['video', 'file'],
      strictMedia: false
    });
    const loaded = loadExportPreferences();
    expect(loaded.selected).toEqual(['a@chatroom', 'b@chatroom']);
    expect(loaded.mode).toBe('resume');
    expect(loaded.overlapMinutes).toBe(240);
    expect(loaded.mediaKinds).toEqual(['video', 'file']);
    expect(loaded.strictMedia).toBe(false);
    expect(loaded.outputRoot).toBe('D:/exports');
  });

  it('清空后回到默认选项，损坏的数据也不会导致异常', () => {
    saveExportPreferences({ ...loadExportPreferences(), minutes: 5, allChats: true });
    clearExportPreferences();
    expect(loadExportPreferences().minutes).toBe(60);
    expect(loadExportPreferences().allChats).toBe(false);
    localStorage.setItem('convo-wechat-export-preferences-v1', '{broken');
    expect(loadExportPreferences().mode).toBe('minutes');
  });
});

describe('导出记录与授权页数据连接', () => {
  it('记录真实导出目录与统计，并可由路径取父目录', () => {
    clearExportHistory();
    appendExportHistory({
      chatCount: 2,
      messages: 130,
      mediaExported: 7,
      outputRoot: 'D:/WeChat Exports',
      directories: ['D:/WeChat Exports/项目群'],
      chats: ['项目群', '家人'],
      files: ['D:/WeChat Exports/项目群/聊天记录.json']
    });
    const entries = loadExportHistory();
    expect(entries).toHaveLength(1);
    expect(entries[0].messages).toBe(130);
    expect(parentDirectory(entries[0].files[0])).toBe('D:/WeChat Exports/项目群');
    clearExportHistory();
    expect(loadExportHistory()).toHaveLength(0);
  });
});

describe('视频与其它格式可被抽取并映射为可打开附件', () => {
  it('大视频按本机路径登记，不受 32 MiB 内嵌限制，也不写进媒体库', () => {
    const file: ImportMediaFile = {
      name: '0001_abc.mp4',
      dataUrl: '',
      mime: 'video/mp4',
      size: 120 * 1024 * 1024,
      relativePath: 'media/0001_abc.mp4',
      localPath: 'D:/WeChat Exports/群聊/media/0001_abc.mp4'
    };
    const index = buildMediaIndex([file]);
    expect(index.get('0001_abc.mp4')?.localPath).toBe(file.localPath);

    const json = JSON.stringify({
      metadata: { chat: '群聊', chat_username: 'x@chatroom', chat_type: 'group', message_count: 1 },
      messages: [{
        time: '2026-11-24T10:00:00+08:00', sender: '张三', type: '视频', content: '[视频]',
        media: [{
          status: 'exported', kind: 'video', label: '视频', relative_path: 'media/0001_abc.mp4',
          bytes: file.size, format: 'mp4', sha256: 'a'.repeat(64)
        }]
      }]
    });
    const record = parseImportPayload({
      title: '聊天记录', text: json, sourceType: 'chat-import',
      fileName: '聊天记录.json', mediaFiles: [file]
    });
    const attachment = record.segments[0].media?.[0];
    expect(attachment?.hasAsset).toBe(true);
    expect(attachment?.viewable).toBe(true);
    expect(attachment?.localPath).toBe(file.localPath);
    expect(collectMediaAssets([record], [file])).toHaveLength(0);
  });

  it('压缩包、文档和未知二进制不再被静默丢弃，可执行文件仍被拒绝', () => {
    const names = ['a.rar', 'b.7z', 'c.apk', 'd.odt', 'e.weird'];
    const files: ImportMediaFile[] = names.map((name) => ({
      name, dataUrl: `data:application/octet-stream;base64,${'A'.repeat(64)}`,
      mime: 'application/octet-stream', size: 32, relativePath: `media/${name}`
    }));
    files.push({
      name: 'bad.exe', dataUrl: `data:application/octet-stream;base64,${'A'.repeat(64)}`,
      mime: 'application/octet-stream', size: 32, relativePath: 'media/bad.exe'
    });
    const index = buildMediaIndex(files);
    for (const name of names) expect(index.has(name)).toBe(true);
    expect(index.has('bad.exe')).toBe(false);
  });
});
