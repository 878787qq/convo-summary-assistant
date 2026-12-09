/**
 * 微信语音的本地解码与播放支持。
 *
 * 微信语音是 SILK v3 容器（`#!SILK_V3` 头），WebView2 / Chromium 没有 SILK
 * 解码器，直接把 `data:audio/silk` 塞进 <audio> 只会静默失败。这里用
 * silk-wasm（WASM，随包运行，不联网）解成 16 bit 单声道 PCM，再封成 WAV
 * 交给 <audio>；转写时把同一份 WAV 交给本地 faster-whisper。
 *
 * 采样率：微信语音固定 24 kHz。SILK 容器本身不写采样率，用错会让声音变调、
 * 时长翻倍，所以这里作为常量集中在一处，方便以后遇到 16 kHz 的老语音时调整。
 */
import { decode, getDuration } from 'silk-wasm';
import type { MediaAttachment } from '@convo/shared';

export const WECHAT_SILK_SAMPLE_RATE = 24000;

/** 语音附件：微信语音或任意音频文件。 */
export function isVoiceAttachment(attachment: MediaAttachment): boolean {
  if (attachment.kind === 'voice') return true;
  return (attachment.mime ?? '').toLowerCase().startsWith('audio/');
}

/** 需要 WASM 解码的 SILK 语音（其余音频 WebView 自己能放）。 */
export function isSilkVoice(attachment: MediaAttachment): boolean {
  const format = (attachment.format ?? '').toLowerCase();
  const mime = (attachment.mime ?? '').toLowerCase();
  const name = (attachment.fileName ?? '').toLowerCase();
  return (
    format === 'silk' ||
    format === 'silk_prefixed' ||
    mime === 'audio/silk' ||
    name.endsWith('.silk')
  );
}

/** 把 data URL 还原成字节；不是 data URL 时抛错，避免把路径当内容解。 */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || comma < 0) {
    throw new Error('VOICE_NOT_DATA_URL: 语音内容不是内嵌数据');
  }
  const meta = dataUrl.slice(5, comma);
  const payload = dataUrl.slice(comma + 1);
  if (!/;base64/i.test(meta)) {
    // 少数导入路径会给 URL 编码的文本，这里按 UTF-8 还原，避免直接失败。
    const text = decodeURIComponent(payload);
    return new TextEncoder().encode(text);
  }
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** 16 bit 单声道 PCM 封装成 WAV。 */
export function pcmToWav(pcm: Uint8Array, sampleRate: number, channels = 1, bitsPerSample = 16): Uint8Array {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const buffer = new ArrayBuffer(44 + pcm.length);
  const view = new DataView(buffer);
  const writeText = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeText(36, 'data');
  view.setUint32(40, pcm.length, true);
  new Uint8Array(buffer, 44).set(pcm);
  return new Uint8Array(buffer);
}

/**
 * 微信语音的 SILK v3 头是 `\x02#!SILK_V3`。
 *
 * 别再"剥 0x02 前缀"：那个 0x02 是 SILK v3 容器规范的头部长度标记，不是多余字节。
 * silk-wasm 把整段字节直接交给腾讯官方解码器，剥掉后必报 silk decoding failure；
 * 它自己的 getDuration 也是 `getUint8(0) === 2 ? 10 : 9` 这样两种都认。
 * 这个常量只用于在导入侧识别，前端解码时字节一律原样透传。
 */
const SILK_V3_MAGIC = '#!SILK_V3';

/** 是不是 SILK v3 流（带或不带 0x02 头都算）。 */
export function isSilkBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 10) return false;
  if (String.fromCharCode(...bytes.subarray(0, 9)) === SILK_V3_MAGIC) return true;
  return String.fromCharCode(...bytes.subarray(1, 10)) === SILK_V3_MAGIC;
}

export interface DecodedVoice {
  /** 可直接喂给 <audio> 的 WAV blob URL。 */
  url: string;
  /** WAV 字节，转写时写临时文件用。 */
  wav: Uint8Array;
  durationMs: number;
}

const decodedCache = new Map<string, Promise<DecodedVoice>>();

/**
 * 解码一条 SILK 语音。按附件 id 缓存 Promise，重复点击播放不会重复解码；
 * 失败时把缓存清掉，下次可以重试（例如换了新的导出目录后重新导入）。
 */
export function decodeSilkVoice(attachment: MediaAttachment, dataUrl: string): Promise<DecodedVoice> {
  const cached = decodedCache.get(attachment.id);
  if (cached) return cached;
  const task = (async () => {
    // 字节原样交给解码器：0x02 头必须保留，剥掉会解码失败。
    const silk = dataUrlToBytes(dataUrl);
    if (!isSilkBytes(silk)) throw new Error('VOICE_NOT_SILK: 语音内容不是 SILK v3 流');
    let durationMs = 0;
    try {
      durationMs = getDuration(silk, 20);
    } catch {
      // 时长只是展示用，取不到就交给解码结果兜底。
    }
    const result = await decode(silk, WECHAT_SILK_SAMPLE_RATE);
    const wav = pcmToWav(result.data, WECHAT_SILK_SAMPLE_RATE);
    // 复制成独立 ArrayBuffer 再交给 Blob：解码结果可能挂在 WASM 共享内存上，
    // 直接引用会在下一次解码时被覆盖。
    const buffer = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer;
    const url = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
    return { url, wav, durationMs: durationMs || result.duration || 0 };
  })();
  decodedCache.set(attachment.id, task);
  task.catch(() => decodedCache.delete(attachment.id));
  return task;
}

/** 会话切换时释放 blob URL，避免长时间使用累积内存。 */
export function releaseVoiceCache(): void {
  for (const task of decodedCache.values()) {
    void task.then((value) => URL.revokeObjectURL(value.url)).catch(() => undefined);
  }
  decodedCache.clear();
}

/**
 * 只读时长，不做完整解码。列表里每条语音都要显示 `3"`，而 getDuration 只解析
 * 帧头、几乎不耗 CPU；等用户点播放才做 PCM 解码。
 */
export function readSilkDuration(dataUrl: string): number {
  const silk = dataUrlToBytes(dataUrl);
  if (!isSilkBytes(silk)) return 0;
  return getDuration(silk, 20);
}

/** 毫秒 → 微信风格的 `3"` / `1'05"`。 */
export function formatVoiceDuration(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}"`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}'${String(seconds).padStart(2, '0')}"`;
}

/** WAV 字节 → base64（不含 data: 前缀），交给 Rust 落临时文件。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}
