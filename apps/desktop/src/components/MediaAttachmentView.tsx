/**
 * 会话附件的统一展示组件：时间轴与摘要面板共用。
 * 文件本体不在会话记录里，这里按 assetId 从本机 IndexedDB 媒体库异步读取。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Download,
  ExternalLink,
  File as FileIcon,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Images,
  Loader2,
  Mic,
  MonitorPlay,
  Play,
  Smile,
  X,
  type LucideIcon
} from 'lucide-react';
import { posterAssetId, type AttachmentKind, type MediaAttachment } from '@convo/shared';
import { cn } from '@convo/ui';
import {
  listOpenWithApps,
  openFileWith,
  openLocalPath,
  type OpenWithApp
} from '../services/importBundle';
import { loadExportPreferences } from '../services/wechatExportPreferences';
import { getEnvironment } from '../services/wechatExport';
import { useMediaDataUrls as useMediaDataUrlsFromStore } from '../services/mediaAssets';
import { isVoiceAttachment } from '../services/voiceAudio';
import { VoiceAttachmentList } from './VoiceMessage';

export function formatBytes(value?: number): string {
  if (!value || value <= 0) return '大小未知';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function mediaKindIcon(kind: AttachmentKind) {
  if (kind === 'sticker') return Smile;
  if (kind === 'image') return ImageIcon;
  if (kind === 'voice') return Mic;
  if (kind === 'video') return Film;
  if (kind === 'file') return FileIcon;
  return Images;
}

export type InlineRenderKind = 'image' | 'video' | 'audio' | 'unsupported';

/**
 * 严格按 MIME 决定内嵌预览方式。绝不能直接用 attachment.viewable：
 * 它只是「有文件本体」的标记，video/audio 也为 true，
 * 把 data:video/mp4 塞进 <img> 会渲染成一片空白。
 */
export function inlineRenderKind(attachment: MediaAttachment, hasDataUrl: boolean): InlineRenderKind {
  if (!hasDataUrl || !attachment.hasAsset) return 'unsupported';
  const mime = (attachment.mime || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'unsupported';
}

/**
 * WebView2/Chromium 在没装 HEVC 视频扩展时无法解码 H.265：
 * 元数据（时长）可读，但画面解不出来，<video> 会显示成一片灰白。
 * 这类视频强制走「封面 + 本机播放器」路径，绝不渲染空白播放器。
 */
export function videoNeedsCover(attachment: MediaAttachment): boolean {
  const codec = (attachment.codec || '').toLowerCase();
  return codec === 'hvc1' || codec === 'hev1' || codec === 'hevc' || codec === 'h265';
}

export function useMediaDataUrls(attachments: MediaAttachment[]): Record<string, string> {
  return useMediaDataUrlsFromStore(attachments);
}

function statusText(attachment: MediaAttachment): string {
  if (attachment.status === 'missing') return '本机无缓存 · 原图未下载，未联网补齐';
  if (attachment.status === 'failed') return `提取失败${attachment.reason ? ` · ${attachment.reason}` : ''}`;
  if (attachment.status === 'skipped') return '已跳过';
  if (!attachment.hasAsset) return '文件未随导入提供';
  return '';
}

/** 兼容入口：直接走系统默认关联。界面上统一改用下方的「选择打开方式」对话框。 */
export async function openAttachmentFile(attachment: MediaAttachment): Promise<void> {
  if (!attachment.localPath) throw new Error('该附件没有本机文件路径，请重新导入导出目录');
  await openLocalPath(attachment.localPath);
}

export const OPEN_WITH_SYSTEM_ACTIONS = [
  {
    id: 'windows_choose',
    label: '让 Windows 选择其他应用…',
    detail: '打开系统「你要如何打开这个文件？」对话框，可选本机任意已安装程序',
    icon: MonitorPlay
  },
  {
    id: 'reveal',
    label: '打开所在文件夹',
    detail: '在资源管理器里选中文件，可右键用「打开方式」自己挑播放器',
    icon: FolderOpen
  },
  {
    id: 'system_default',
    label: '仍用系统默认程序',
    detail: '若弹出「找不到应用程序」，说明默认关联指向的程序已卸载，请改用上面的方式',
    icon: ExternalLink
  }
] as const;

/**
 * 「选择打开方式」界面。
 *
 * Windows 的扩展名关联可能指向早已卸载的程序（实测 .mp4 关联到不存在的
 * UniConverter VCPlayer.exe），此时直接调用系统默认程序只会弹一个无上下文的
 * 「找不到应用程序」错误框。这里列出本机真实存在的播放器，让用户显式选择，
 * 并把打开失败的原因留在界面里，而不是静默吞掉。
 */
export function OpenWithDialog({
  path,
  fileName,
  relativePath,
  onClose
}: {
  path: string;
  fileName?: string;
  relativePath?: string;
  onClose: () => void;
}) {
  const [apps, setApps] = useState<OpenWithApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState(false);
  // 导出根目录：旧 localPath 失效时用它重新定位真实文件。
  // 用户从没在「输出根目录」框里手填过时，偏好里没有该字段（为空），
  // 此时必须用环境探测给出的真实默认目录（USERPROFILE/Documents/WeChat Exports），
  // 否则重新定位会因拿不到根目录而失败，reveal 退回文档目录、打开方式报代码 31。
  const [outputRoot, setOutputRoot] = useState(() => loadExportPreferences().outputRoot.trim());

  useEffect(() => {
    let cancelled = false;
    // 偏好为空时，用 Rust 侧实际计算的导出根目录兜底，不依赖用户是否手填过。
    if (!outputRoot.trim()) {
      void getEnvironment()
        .then((env) => {
          if (!cancelled && env.outputRoot?.trim()) setOutputRoot(env.outputRoot.trim());
        })
        .catch(() => {
          // 探测失败时保持为空，Rust 侧还有 USERPROFILE 兜底。
        });
    }
    return () => {
      cancelled = true;
    };
  }, [outputRoot]);

  useEffect(() => {
    let cancelled = false;
    void listOpenWithApps()
      .then((list) => {
        if (!cancelled) setApps(list);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async (appId: string) => {
    setBusy(appId);
    setError('');
    try {
      const result = await openFileWith(path, appId, outputRoot || undefined, relativePath);
      // 用户在系统「打开方式」里点空白处或关闭对话框 = 取消，不是失败：
      // 不弹错误条，也保留当前对话框，方便改选 VLC / 打开所在文件夹。
      if (result.cancelled) {
        setBusy('');
        return;
      }
      onClose();
    } catch (cause: unknown) {
      const message = cause instanceof Error ? cause.message : String(cause);
      // 兼容旧版 Rust：ERROR_CANCELLED(0x800704c7) 以前被当成异常抛出。
      if (/0x800704c7|操作被用户取消|用户取消/i.test(message)) {
        setBusy('');
        return;
      }
      setError(message);
      setBusy('');
    }
  };

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
      setError('');
    } catch {
      setError('复制失败，请手动从下方路径复制');
    }
  };

  const row = (
    id: string,
    label: string,
    detail: string,
    Icon: LucideIcon,
    primary = false
  ) => (
    <button
      key={id}
      type="button"
      disabled={Boolean(busy)}
      onClick={() => void run(id)}
      className={cn(
        'flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition disabled:opacity-60',
        primary
          ? 'border-[#4F6BFF]/30 bg-[#4F6BFF]/5 hover:bg-[#4F6BFF]/10'
          : 'border-[#E5E7EB] bg-white hover:bg-[#F6F7FB]'
      )}
    >
      <Icon size={16} className={cn('mt-0.5 shrink-0', primary ? 'text-[#4F6BFF]' : 'text-[#6B7280]')} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-[#1F2937]">
          {label}
          {busy === id && <Loader2 size={12} className="animate-spin text-[#4F6BFF]" />}
        </span>
        <span className="mt-0.5 block text-[11px] leading-4 text-[#6B7280]">{detail}</span>
      </span>
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[#111827]/55 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="选择打开方式"
    >
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-white/70 bg-white p-4 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#1F2937]">选择打开方式</p>
            <p className="mt-1 text-[11px] leading-4 text-[#6B7280]">
              {fileName ? `${fileName} · ` : ''}文件只保存在你的电脑本机，不会上传
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#4F6BFF]/5"
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-3 flex items-start gap-2 rounded-xl border border-[#F59E0B]/30 bg-[#FFFBEB] px-3 py-2 text-[11px] leading-5 text-[#92400E]">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>
            系统为这类文件设置的默认程序可能已被卸载。请从下面选一个本机确实存在的播放器，
            或让 Windows 列出其他应用；H.265/HEVC 视频建议用 VLC 观看。
          </span>
        </div>

        <p className="mt-4 text-[11px] font-semibold uppercase tracking-wide text-[#9CA3AF]">本机可用播放器</p>
        <div className="mt-2 space-y-2">
          {loading && (
            <div className="flex items-center gap-2 rounded-xl bg-[#F6F7FB] px-3 py-3 text-xs text-[#6B7280]">
              <Loader2 size={14} className="animate-spin" /> 正在检测本机已安装的播放器…
            </div>
          )}
          {!loading && apps.length === 0 && (
            <p className="rounded-xl bg-[#F6F7FB] px-3 py-3 text-xs text-[#6B7280]">
              没有检测到常见播放器，请用下方的系统选择界面或打开所在文件夹。
            </p>
          )}
          {apps.map((app, index) =>
            row(app.id, `用 ${app.name} 打开`, `${app.hint} · ${app.path}`, Play, index === 0)
          )}
        </div>

        <p className="mt-4 text-[11px] font-semibold uppercase tracking-wide text-[#9CA3AF]">其他方式</p>
        <div className="mt-2 space-y-2">
          {OPEN_WITH_SYSTEM_ACTIONS.map((action) =>
            row(action.id, action.label, action.detail, action.icon)
          )}
        </div>

        {error && (
          <p className="mt-3 rounded-lg border border-[#EF4444]/25 bg-[#FEF2F2] px-3 py-2 text-[11px] leading-5 text-[#B91C1C]">
            操作失败：{error}
          </p>
        )}

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-[#E5E7EB] pt-3">
          <p className="min-w-0 flex-1 truncate text-[10px] text-[#9CA3AF]" title={path}>
            {path}
          </p>
          <button
            type="button"
            onClick={() => void copyPath()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-[#E5E7EB] px-2 py-1 text-[11px] text-[#4F6BFF] hover:bg-[#4F6BFF]/5"
          >
            <Copy size={11} /> {copied ? '已复制' : '复制路径'}
          </button>
        </div>
      </div>
    </div>
  );
}

function MissingMedia({ attachment, mine }: { attachment: MediaAttachment; mine: boolean }) {
  const Icon = mediaKindIcon(attachment.kind);
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-xl px-2.5 py-2 text-[11px] leading-5',
        mine ? 'bg-white/12 text-white/85' : 'border border-dashed border-[#9CA3AF]/40 bg-white/60 text-[#6B7280]'
      )}
    >
      <Icon size={14} className="mt-0.5 shrink-0" />
      <span>
        <span className="font-medium">{attachment.label}</span> · {statusText(attachment)}
      </span>
    </div>
  );
}

export function MediaPreviewModal({
  attachment,
  dataUrl,
  posterUrl,
  onClose
}: {
  attachment: MediaAttachment;
  dataUrl?: string;
  posterUrl?: string;
  onClose: () => void;
}) {
  const [chooseOpenWith, setChooseOpenWith] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const renderKind = inlineRenderKind(attachment, Boolean(dataUrl));
  const coverVideo = renderKind === 'video' && videoNeedsCover(attachment);
  const isImage = renderKind === 'image' && !coverVideo;
  const isVideo = renderKind === 'video' && !coverVideo;
  const isAudio = renderKind === 'audio';

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[#111827]/55 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="媒体附件预览"
    >
      <div
        className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-white/70 bg-white p-4 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-[#1F2937]">{attachment.label} · {attachment.fileName}</p>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              {attachment.format || attachment.kind} · {formatBytes(attachment.sizeBytes)} · 本机文件
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#4F6BFF]/5"
            aria-label="关闭预览"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-3 flex min-h-[180px] items-center justify-center rounded-xl bg-[#F6F7FB] p-3">
          {isImage && (
            <img src={dataUrl} alt={`${attachment.label} ${attachment.fileName}`} className="max-h-[65vh] max-w-full rounded-lg object-contain" />
          )}
          {coverVideo && (
            <div className="flex max-h-[65vh] w-full flex-col items-center gap-3">
              {posterUrl ? (
                <img
                  src={posterUrl}
                  alt={`${attachment.label}封面 ${attachment.fileName}`}
                  className="max-h-[55vh] max-w-full rounded-lg object-contain shadow-sm"
                />
              ) : (
                <div className="flex h-40 w-full flex-col items-center justify-center gap-2 rounded-xl bg-white text-[#6B7280]">
                  <Film size={36} className="text-[#4F6BFF]/50" />
                  <p className="text-xs">本机没有可用的视频封面</p>
                </div>
              )}
              <p className="rounded-lg border border-[#F59E0B]/30 bg-[#FFFBEB] px-3 py-2 text-center text-[11px] leading-5 text-[#92400E]">
                这段视频是 H.265/HEVC 编码，软件内置播放器无法解码画面（时长等信息可正常读取）。
                点击下方按钮选择本机已安装的播放器（如 VLC）即可正常观看；视频文件本体只在本机，未上传。
              </p>
            </div>
          )}
          {isVideo && <video src={dataUrl} controls poster={posterUrl} className="max-h-[65vh] max-w-full rounded-lg" />}
          {isAudio && <audio src={dataUrl} controls className="w-full" />}
          {!dataUrl && attachment.localPath && !isVideo && !isAudio && (
            <div className="text-center text-sm text-[#6B7280]">
              <FileIcon size={28} className="mx-auto text-[#4F6BFF]/50" />
              <p className="mt-2">该格式不支持内嵌预览，文件已保存在本机导出目录，可直接打开。</p>
            </div>
          )}
          {!dataUrl && !attachment.localPath && (
            <p className="text-sm text-[#9CA3AF]">本机媒体库中没有这个文件的本体，请重新导入导出目录。</p>
          )}
          {dataUrl && !isImage && !isVideo && !isAudio && !coverVideo && (
            <div className="text-center text-sm text-[#6B7280]">
              <FileIcon size={28} className="mx-auto text-[#4F6BFF]/50" />
              <p className="mt-2">该类型不支持内嵌预览，可下载或在本机打开。</p>
            </div>
          )}
        </div>

        {attachment.thumbnail && (
          <p className="mt-3 rounded-lg border border-[#F59E0B]/30 bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] leading-5 text-[#92400E]">
            这仅是本机缓存的缩略图，原图/中图未下载。可在微信里点开原图让它下载到本机，再重新导出一次。
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-[#9CA3AF]">
            {attachment.note || '文件只在你的电脑本机保存，不上传、不写入聊天正文。'}
            {attachment.sha256 ? ` · 校验 ${attachment.sha256.slice(0, 12)}…` : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            {coverVideo && attachment.localPath && (
              <button
                type="button"
                onClick={() => setChooseOpenWith(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#4F6BFF]/30 bg-[#4F6BFF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#3D56E0]"
              >
                <Play size={13} fill="currentColor" /> 选择播放器 / 其他应用
              </button>
            )}
            {dataUrl && (
              <a
                href={dataUrl}
                download={attachment.fileName || 'attachment'}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#4F6BFF]/20 bg-white px-3 py-1.5 text-xs font-medium text-[#4F6BFF] hover:bg-[#4F6BFF]/5"
              >
                <Download size={13} /> {attachment.thumbnail ? '下载缩略图' : '下载原文件'}
              </a>
            )}
            {attachment.localPath && !coverVideo && (
              <button
                type="button"
                onClick={() => setChooseOpenWith(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#2DD4BF]/30 bg-white px-3 py-1.5 text-xs font-medium text-[#0F766E] hover:bg-[#2DD4BF]/5"
              >
                <FileIcon size={13} /> 选择打开方式
              </button>
            )}
          </div>
        </div>
      </div>
      {chooseOpenWith && attachment.localPath && (
        <OpenWithDialog
          path={attachment.localPath}
          fileName={attachment.fileName}
          relativePath={attachment.relativePath}
          onClose={() => setChooseOpenWith(false)}
        />
      )}
    </div>
  );
}

export function MediaAttachmentList({
  attachments,
  mine = false,
  compact = false,
  onJumpToSegment
}: {
  attachments: MediaAttachment[];
  mine?: boolean;
  compact?: boolean;
  onJumpToSegment?: (segmentId: string) => void;
}) {
  const [preview, setPreview] = useState<MediaAttachment | null>(null);
  const [openWith, setOpenWith] = useState<MediaAttachment | null>(null);
  const urls = useMediaDataUrls(attachments);
  const items = useMemo(() => attachments.slice(0, compact ? 8 : 12), [attachments, compact]);
  /*
    语音单独走语音气泡：SILK 在 WebView 里放不出来，塞进通用的 96×96 文件卡
    只会显示一个点了没反应的文件名。其余类型仍用网格。
  */
  const voiceItems = useMemo(() => items.filter(isVoiceAttachment), [items]);
  const gridItems = useMemo(() => items.filter((item) => !isVoiceAttachment(item)), [items]);
  if (items.length === 0) return null;

  return (
    <>
      <VoiceAttachmentList attachments={voiceItems} mine={mine} compact={compact} />
      {gridItems.length > 0 && (
      <div className={cn('mt-2 flex flex-wrap gap-2', compact && 'gap-1.5')}>
        {gridItems.map((attachment, index) => {
          const Icon = mediaKindIcon(attachment.kind);
          const dataUrl = attachment.hasAsset ? urls[attachment.id] : undefined;
          const posterUrl = attachment.posterPath ? urls[posterAssetId(attachment.id)] : undefined;
          const unavailable = statusText(attachment);
          const fileBacked = Boolean(attachment.localPath && !dataUrl);
          const renderKind = inlineRenderKind(attachment, Boolean(dataUrl));
          const coverVideo = renderKind === 'video' && videoNeedsCover(attachment);
          if (unavailable) return <MissingMedia key={`${attachment.id}_${index}`} attachment={attachment} mine={mine} />;
          return (
            <button
              key={`${attachment.id}_${index}`}
              type="button"
              onClick={() => {
                if (fileBacked && attachment.localPath) {
                  setOpenWith(attachment);
                  return;
                }
                if (onJumpToSegment && attachment.segmentId) onJumpToSegment(attachment.segmentId);
                else setPreview(attachment);
              }}
              title={`${attachment.label} · ${attachment.fileName} · ${formatBytes(attachment.sizeBytes)}${fileBacked ? ' · 点击选择打开方式' : ''}${attachment.thumbnail ? ' · 仅缩略图，原图未下载' : ''}`}
              className={cn(
                'group relative cursor-pointer overflow-hidden rounded-xl border border-white/80 bg-white/85 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md',
                compact ? 'h-16 w-16' : 'h-24 w-24'
              )}
            >
              {renderKind === 'image' && (
                <img
                  src={dataUrl}
                  alt={`${attachment.label} ${attachment.fileName}`}
                  className="h-full w-full object-cover"
                />
              )}
              {coverVideo && (
                <>
                  {posterUrl ? (
                    <img
                      src={posterUrl}
                      alt={`${attachment.label}封面 ${attachment.fileName}`}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center bg-[#EEF1FF]">
                      <Film size={compact ? 22 : 28} className="text-[#4F6BFF]/60" />
                    </span>
                  )}
                  <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/45 text-white">
                      <Play size={14} fill="currentColor" />
                    </span>
                  </span>
                  <span className="pointer-events-none absolute bottom-0 left-0 rounded-tr-lg bg-[#F59E0B]/90 px-1.5 py-0.5 text-[9px] font-medium text-white">
                    H.265
                  </span>
                </>
              )}
              {renderKind === 'video' && !coverVideo && (
                <>
                  <video
                    src={dataUrl}
                    muted
                    playsInline
                    preload="metadata"
                    poster={posterUrl}
                    className="h-full w-full object-cover"
                    aria-label={`${attachment.label} ${attachment.fileName}`}
                  />
                  <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/45 text-white">
                      <Play size={14} fill="currentColor" />
                    </span>
                  </span>
                </>
              )}
              {renderKind !== 'image' && renderKind !== 'video' && (
                <span className="flex h-full w-full flex-col items-center justify-center gap-1 px-1 text-center">
                  <Icon size={compact ? 17 : 22} className="text-[#4F6BFF]" />
                  <span className="w-full truncate px-1 text-[9px] text-[#6B7280]">{attachment.fileName}</span>
                </span>
              )}
              {attachment.kind === 'sticker' && (
                <span className="absolute bottom-0 left-0 rounded-tr-lg bg-[#7C5CFF]/85 px-1.5 py-0.5 text-[9px] font-medium text-white">
                  表情
                </span>
              )}
              {attachment.thumbnail && (
                <span className="absolute left-0 top-0 rounded-br-lg bg-[#F59E0B]/90 px-1.5 py-0.5 text-[9px] font-medium text-white">
                  仅缩略图
                </span>
              )}
              {fileBacked && (
                <span className="absolute bottom-0 right-0 rounded-tl-lg bg-[#0F766E]/85 px-1.5 py-0.5 text-[9px] font-medium text-white">
                  本机文件
                </span>
              )}
            </button>
          );
        })}
      </div>
      )}
      {openWith?.localPath && (
        <OpenWithDialog
          path={openWith.localPath}
          fileName={openWith.fileName}
          relativePath={openWith.relativePath}
          onClose={() => setOpenWith(null)}
        />
      )}
      {preview && (
        <MediaPreviewModal
          attachment={preview}
          dataUrl={urls[preview.id]}
          posterUrl={preview.posterPath ? urls[posterAssetId(preview.id)] : undefined}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}
