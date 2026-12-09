/**
 * 微信语音气泡：本地解码 SILK 后播放，并可一键转文字。
 *
 * 为什么不用 <audio src="data:audio/silk">：WebView2 没有 SILK 解码器，
 * 会静默失败（气泡能显示但点了没声）。这里先用 silk-wasm 解成 WAV，
 * 再交给 <audio>；同一份 WAV 也用于本地转写，不产生第二次解码。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, FileAudio, Loader2, Pause, Play, Wand2 } from 'lucide-react';
import { cn } from '@convo/ui';
import type { MediaAttachment } from '@convo/shared';
import { useMediaDataUrls } from '../services/mediaAssets';
import {
  bytesToBase64,
  decodeSilkVoice,
  formatVoiceDuration,
  isSilkVoice,
  readSilkDuration,
  type DecodedVoice
} from '../services/voiceAudio';
import { asrWriteTempAudio, describeAsrError, runAsr } from '../services/asrService';
import { openLocalPath } from '../services/importBundle';

/** 无缓存 / 导出失败时的说明。语音的「未缓存」和图片不一样，要告诉用户怎么补。 */
function missingVoiceText(attachment: MediaAttachment): string {
  if (attachment.status === 'missing') {
    return '语音还没缓存到本机 · 在微信里点开这条语音播放一次，再重新抓取即可导出';
  }
  if (attachment.status === 'failed') {
    return `语音导出失败${attachment.reason ? ` · ${attachment.reason}` : ''}`;
  }
  if (!attachment.hasAsset) return '语音文件没有随这次导入提供，重新导入导出目录即可';
  return '';
}

export function VoiceAttachmentList({
  attachments,
  mine = false,
  compact = false
}: {
  attachments: MediaAttachment[];
  mine?: boolean;
  compact?: boolean;
}) {
  const urls = useMediaDataUrls(attachments);
  if (attachments.length === 0) return null;
  return (
    <div className={cn('flex flex-col gap-1.5', compact ? 'mt-1' : 'mt-2')}>
      {attachments.map((attachment) => (
        <VoiceBubble
          key={attachment.id}
          attachment={attachment}
          mine={mine}
          dataUrl={attachment.hasAsset ? urls[attachment.id] : undefined}
          compact={compact}
        />
      ))}
    </div>
  );
}

function VoiceBubble({
  attachment,
  mine,
  dataUrl,
  compact
}: {
  attachment: MediaAttachment;
  mine: boolean;
  dataUrl?: string;
  compact: boolean;
}) {
  const [decoded, setDecoded] = useState<DecodedVoice | null>(null);
  const [durationHint, setDurationHint] = useState(0);
  const [decoding, setDecoding] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [transcript, setTranscript] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeError, setTranscribeError] = useState('');
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      audio?.pause();
    };
  }, []);

  /*
    微信的语音条一定带时长，哪怕还没点播放。这里只解析 SILK 帧头拿时长
    （不解码 PCM），失败就退回「语音」两个字，不假装知道时长。
  */
  useEffect(() => {
    if (!dataUrl || decoded || !isSilkVoice(attachment)) return;
    try {
      const value = readSilkDuration(dataUrl);
      if (value > 0) setDurationHint(value);
    } catch {
      // 容器异常时保持「语音」占位，播放时再给明确错误
    }
  }, [attachment, dataUrl, decoded]);

  const prepare = useCallback(async (): Promise<DecodedVoice> => {
    if (decoded) return decoded;
    if (!dataUrl) throw new Error('VOICE_NO_ASSET: 本机没有这条语音的文件');
    setDecoding(true);
    setError('');
    try {
      const value = await decodeSilkVoice(attachment, dataUrl);
      setDecoded(value);
      return value;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(
        /VOICE_NOT_DATA_URL/.test(message)
          ? '这条语音的文件格式不完整，已无法本地解码。'
          : `语音解码失败：${message}`
      );
      throw cause;
    } finally {
      setDecoding(false);
    }
  }, [attachment, dataUrl, decoded]);

  const toggle = async () => {
    if (playing) {
      audioRef.current?.pause();
      return;
    }
    try {
      const value = await prepare();
      const audio = audioRef.current;
      if (!audio) return;
      if (audio.src !== value.url) audio.src = value.url;
      audio.currentTime = 0;
      await audio.play();
      setPlaying(true);
    } catch {
      // 错误已在 prepare 里落到界面上
    }
  };

  const transcribe = async () => {
    setTranscribing(true);
    setTranscribeError('');
    try {
      const value = await prepare();
      const path = await asrWriteTempAudio(bytesToBase64(value.wav), 'wav');
      const result = await runAsr(path, { language: 'zh' });
      const text = (result.segments ?? [])
        .map((segment) => segment.text)
        .join('')
        .trim();
      setTranscript(text || '这段语音里没有识别到说话内容（可能是音乐或环境噪音）。');
    } catch (cause) {
      setTranscribeError(describeAsrError(cause));
    } finally {
      setTranscribing(false);
    }
  };

  const copyTranscript = async () => {
    try {
      await navigator.clipboard.writeText(transcript);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setTranscribeError('复制失败，请手动选中文字复制');
    }
  };

  const missing = missingVoiceText(attachment);
  const durationMs = decoded?.durationMs || durationHint;
  const durationLabel = durationMs > 0 ? formatVoiceDuration(durationMs) : '语音';
  const seconds = durationMs > 0 ? Math.max(1, Math.round(durationMs / 1000)) : 3;
  const bubbleWidth = Math.min(compact ? 210 : 260, 104 + seconds * 7);

  if (missing) {
    return (
      <div
        className={cn(
          'flex max-w-[280px] items-start gap-2 rounded-xl px-2.5 py-2 text-[11px] leading-5',
          mine
            ? 'bg-white/12 text-white/85'
            : 'border border-dashed border-[#9CA3AF]/40 bg-white/60 text-[#6B7280]'
        )}
      >
        <FileAudio size={14} className="mt-0.5 shrink-0" />
        <span>
          <span className="font-medium">{attachment.label || '语音'}</span> · {missing}
        </span>
      </div>
    );
  }

  return (
    <div className={cn('flex flex-col gap-1', mine ? 'items-end' : 'items-start')}>
      <div
        className={cn(
          'flex items-center gap-2 rounded-2xl px-2.5 py-2 shadow-sm',
          mine
            ? 'rounded-tr-md bg-white/18 text-white'
            : 'rounded-tl-md border border-white/80 bg-white/85 text-[#374151]'
        )}
        style={{ width: bubbleWidth }}
      >
        <button
          type="button"
          onClick={() => void toggle()}
          disabled={decoding}
          aria-label={playing ? '暂停语音' : '播放语音'}
          title={decoding ? '正在解码语音…' : playing ? '暂停' : '播放'}
          className={cn(
            'flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition',
            mine ? 'bg-white/25 hover:bg-white/35' : 'bg-[#4F6BFF]/12 text-[#4F6BFF] hover:bg-[#4F6BFF]/20'
          )}
        >
          {decoding ? (
            <Loader2 size={14} className="animate-spin" />
          ) : playing ? (
            <Pause size={14} fill="currentColor" />
          ) : (
            <Play size={14} fill="currentColor" className="translate-x-[1px]" />
          )}
        </button>
        <div className={cn('relative h-1 flex-1 overflow-hidden rounded-full', mine ? 'bg-white/25' : 'bg-[#4F6BFF]/12')}>
          <span
            className={cn('absolute inset-y-0 left-0 rounded-full', mine ? 'bg-white/80' : 'bg-[#4F6BFF]/70')}
            style={{ width: `${Math.min(100, Math.round(progress * 100))}%` }}
          />
        </div>
        <span className="shrink-0 text-[11px] tabular-nums opacity-80">{durationLabel}</span>
        <audio
          ref={audioRef}
          preload="none"
          onTimeUpdate={(event) => {
            const audio = event.currentTarget;
            const total = audio.duration || 0;
            setProgress(total > 0 ? audio.currentTime / total : 0);
          }}
          onEnded={() => {
            setPlaying(false);
            setProgress(0);
          }}
          onPause={() => setPlaying(false)}
        />
      </div>

      <div className={cn('flex items-center gap-2 text-[11px]', mine ? 'justify-end' : 'justify-start')}>
        <button
          type="button"
          onClick={() => void transcribe()}
          disabled={transcribing}
          title="用本机语音模型把这段语音转成文字"
          className={cn(
            'inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 transition disabled:opacity-60',
            mine
              ? 'bg-white/12 text-white/85 hover:bg-white/20'
              : 'bg-[#7C5CFF]/10 text-[#6D28D9] hover:bg-[#7C5CFF]/16'
          )}
        >
          {transcribing ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />}
          {transcribing ? '转写中…' : '转文字'}
        </button>
        {attachment.localPath && (
          <button
            type="button"
            onClick={() => void openLocalPath(attachment.localPath as string).catch(() => setError('打开失败，可在导出目录里手动播放'))}
            className={cn(
              'cursor-pointer rounded-full px-2 py-0.5 transition',
              mine ? 'text-white/60 hover:text-white' : 'text-[#9CA3AF] hover:text-[#4B5563]'
            )}
          >
            本机文件
          </button>
        )}
      </div>

      {(error || transcribeError) && (
        <p
          className={cn(
            'max-w-[280px] rounded-lg px-2 py-1 text-[11px] leading-5',
            mine ? 'bg-[#EF4444]/20 text-white' : 'border border-[#EF4444]/25 bg-[#FEF2F2] text-[#B91C1C]'
          )}
        >
          <AlertTriangle size={11} className="mr-1 inline" />
          {error || transcribeError}
        </p>
      )}

      {transcript && (
        <div
          className={cn(
            'max-w-[320px] rounded-xl px-2.5 py-1.5 text-[11px] leading-5',
            mine
              ? 'bg-white/12 text-white/90'
              : 'border border-[#7C5CFF]/15 bg-[#F7F5FF] text-[#374151]'
          )}
        >
          <div className="flex items-start gap-1.5">
            <p className={cn('min-w-0 flex-1', !expanded && 'line-clamp-3')}>{transcript}</p>
            <button
              type="button"
              onClick={() => void copyTranscript()}
              title="复制转写文字"
              className={cn('mt-0.5 shrink-0 cursor-pointer', mine ? 'text-white/70' : 'text-[#9CA3AF] hover:text-[#4B5563]')}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </div>
          {transcript.length > 60 && (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className={cn('mt-0.5 cursor-pointer text-[10px]', mine ? 'text-white/60' : 'text-[#7C5CFF]')}
            >
              {expanded ? '收起' : '展开全文'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
