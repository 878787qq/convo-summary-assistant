import { describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  dataUrlToBytes,
  formatVoiceDuration,
  isSilkBytes,
  isSilkVoice,
  isVoiceAttachment,
  pcmToWav
} from '../../apps/desktop/src/services/voiceAudio';
import type { MediaAttachment } from '@convo/shared';

function attachment(overrides: Partial<MediaAttachment>): MediaAttachment {
  return {
    id: 'record/voice.silk',
    fileName: 'voice.silk',
    kind: 'voice',
    label: '语音',
    mime: 'audio/silk',
    status: 'exported',
    hasAsset: true,
    viewable: true,
    ...overrides
  } as MediaAttachment;
}

describe('微信语音解码的纯函数', () => {
  it('时长按微信习惯显示：不足一分钟用秒，超过用分秒', () => {
    expect(formatVoiceDuration(1200)).toBe('1"');
    expect(formatVoiceDuration(2400)).toBe('2"');
    expect(formatVoiceDuration(59_400)).toBe('59"');
    expect(formatVoiceDuration(65_000)).toBe("1'05\"");
    // 空文件或异常值不能显示 0"，至少按 1" 兜底
    expect(formatVoiceDuration(0)).toBe('1"');
  });

  it('PCM 封装成 WAV：头正确，长度与采样数一致', () => {
    const pcm = new Uint8Array(4800); // 100ms @ 24kHz 单声道 16bit
    const wav = pcmToWav(pcm, 24000);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const text = (offset: number, length: number) =>
      String.fromCharCode(...wav.subarray(offset, offset + length));
    expect(wav.length).toBe(44 + pcm.length);
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 4)).toBe('WAVE');
    expect(text(12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // 单声道
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint32(28, true)).toBe(48000); // 字节率
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(pcm.length);
  });

  it('data URL 还原成字节，且拒绝非内嵌内容', () => {
    const bytes = new Uint8Array([1, 2, 3, 250]);
    const dataUrl = `data:audio/wav;base64,${bytesToBase64(bytes)}`;
    expect([...dataUrlToBytes(dataUrl)]).toEqual([...bytes]);
    expect(() => dataUrlToBytes('C:/Users/me/voice.silk')).toThrow(/VOICE_NOT_DATA_URL/);
  });

  it('识别语音附件与 SILK 容器', () => {
    expect(isVoiceAttachment(attachment({}))).toBe(true);
    expect(isVoiceAttachment(attachment({ kind: 'image', mime: 'image/jpeg' }))).toBe(false);
    expect(isSilkVoice(attachment({}))).toBe(true);
    expect(isSilkVoice(attachment({ mime: 'audio/mpeg', format: 'mp3', fileName: 'a.mp3' }))).toBe(false);
    // 有些导出只留下扩展名，格式字段为空
    expect(isSilkVoice(attachment({ mime: '', format: undefined, fileName: 'voice.silk' }))).toBe(true);
  });

  it('SILK 头带 0x02 也合法：那是容器标记，不能当多余字节剥掉', () => {
    const body = new Uint8Array(64);
    const magic = '#!SILK_V3';
    const plain = new Uint8Array(9 + body.length);
    for (let i = 0; i < magic.length; i += 1) plain[i] = magic.charCodeAt(i);
    const prefixed = new Uint8Array(1 + plain.length);
    prefixed[0] = 0x02;
    prefixed.set(plain, 1);

    expect(isSilkBytes(plain)).toBe(true);
    expect(isSilkBytes(prefixed)).toBe(true);
    // 剥掉 0x02 的头是同一段字节，但解码器不认——所以判定必须两种都接受。
    expect(isSilkBytes(prefixed.subarray(1))).toBe(true);
    expect(isSilkBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBe(false);
    expect(isSilkBytes(new Uint8Array(4))).toBe(false);
  });
});
