import { describe, expect, it } from 'vitest';
import { openFileWith } from '../../apps/desktop/src/services/importBundle';

type Call = { cmd: string; args: Record<string, unknown> };

function stubTauri(): Call[] {
  const calls: Call[] = [];
  (globalThis as unknown as { window: unknown }).window = {
    __TAURI_INTERNALS__: {
      invoke: (cmd: string, args: Record<string, unknown>) => {
        calls.push({ cmd, args });
        return Promise.resolve('ok');
      }
    }
  };
  return calls;
}

describe('选择打开方式', () => {
  it('用 camelCase 的 appId 调用 Tauri，避免 missing required key appId', async () => {
    const calls = stubTauri();
    await openFileWith('C:/media/video.mp4', 'vlc');
    expect(calls).toEqual([
      {
        cmd: 'open_file_with',
        args: { path: 'C:/media/video.mp4', appId: 'vlc', outputRoot: null, relativePath: null }
      }
    ]);
  });

  it('内置枚举值同样通过 appId 传递', async () => {
    const calls = stubTauri();
    await openFileWith('C:/media/video.mp4', 'windows_choose');
    expect(calls[0].args.appId).toBe('windows_choose');
  });

  it('把导出根目录与相对路径一并传给 Rust，供旧路径失效时重新定位', async () => {
    const calls = stubTauri();
    await openFileWith(
      'D:/stale/0001_abc.mp4',
      'reveal',
      'C:/Users/Administrator/Documents/WeChat Exports',
      'media/0001_abc.mp4'
    );
    expect(calls[0].args).toEqual({
      path: 'D:/stale/0001_abc.mp4',
      appId: 'reveal',
      outputRoot: 'C:/Users/Administrator/Documents/WeChat Exports',
      relativePath: 'media/0001_abc.mp4'
    });
  });

  it('空白的导出根目录归一化成 null，避免传空字符串', async () => {
    const calls = stubTauri();
    await openFileWith('C:/media/video.mp4', 'vlc', '   ', undefined);
    expect(calls[0].args.outputRoot).toBeNull();
    expect(calls[0].args.relativePath).toBeNull();
  });
});
