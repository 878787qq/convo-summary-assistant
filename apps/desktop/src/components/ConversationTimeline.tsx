import { useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock3,
  FileText,
  Forward,
  Image as ImageIcon,
  Info,
  Link2,
  MessageCircle,
  Mic,
  RefreshCw,
  Search,
  ShieldAlert,
  Smile,
  Video
} from 'lucide-react';
import { cn, glassCardClass } from '@convo/ui';
import type { ConversationRecord, ConversationSegment, SegmentKind } from '@convo/shared';
import { redactText } from '../services/privacyService';
import { describeMergeNotice } from '../services/mergeImport';
import { MediaAttachmentList } from './MediaAttachmentView';
import { isVoiceAttachment } from '../services/voiceAudio';

interface ConversationTimelineProps {
  record?: ConversationRecord;
  redactEnabled: boolean;
  focusedSegmentId?: string;
  /** 打开货品清单选择面板（会话页入口）。 */
  onOpenGoodsList?: () => void;
  /**
   * 嵌在「原文 / 摘要」切换面板里时不再自绘卡片外壳：
   * 外层已经给了固定高度，这里只负责撑满并让消息区自己滚。
   */
  embedded?: boolean;
}

function makeFormatter(options: Intl.DateTimeFormatOptions, timeZone?: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('zh-CN', { ...options, ...(timeZone ? { timeZone } : {}) });
  } catch {
    return new Intl.DateTimeFormat('zh-CN', options);
  }
}

function toDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time) : undefined;
}

function timeValue(segment: ConversationSegment): number {
  const date = toDate(segment.startedAt);
  return date ? date.getTime() : Number.MAX_SAFE_INTEGER;
}

function formatClock(date: Date | undefined, timeZone?: string): string {
  if (!date) return '未知时间';
  return makeFormatter({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }, timeZone).format(date);
}

function formatMetaTime(value?: string, timeZone?: string): string {
  const date = toDate(value);
  if (!date) return value || '未知';
  return makeFormatter(
    { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false },
    timeZone
  ).format(date);
}

function kindIcon(kind?: SegmentKind) {
  if (kind === 'sticker') return Smile;
  if (kind === 'image') return ImageIcon;
  if (kind === 'voice') return Mic;
  if (kind === 'video') return Video;
  if (kind === 'file') return FileText;
  if (kind === 'link') return Link2;
  if (kind === 'forward') return Forward;
  return MessageCircle;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const keyword = query.trim();
  if (!keyword) return <>{text}</>;
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  const lower = keyword.toLowerCase();
  return (
    <>
      {parts.map((part, index) =>
        part.toLowerCase() === lower ? (
          <mark key={`${index}-${part}`} className="rounded bg-[#FDE68A]/70 px-0.5 text-inherit">
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}

const AVATAR_PALETTE = [
  'bg-gradient-to-br from-[#4F6BFF]/20 to-[#4F6BFF]/8 text-[#3730A3]',
  'bg-gradient-to-br from-[#7C5CFF]/20 to-[#7C5CFF]/8 text-[#5B21B6]',
  'bg-gradient-to-br from-[#2DD4BF]/22 to-[#2DD4BF]/8 text-[#0F766E]',
  'bg-gradient-to-br from-[#F59E0B]/22 to-[#F59E0B]/8 text-[#92400E]',
  'bg-gradient-to-br from-[#EC4899]/18 to-[#EC4899]/8 text-[#9D174D]',
  'bg-gradient-to-br from-[#16A34A]/18 to-[#16A34A]/8 text-[#166534]',
  'bg-gradient-to-br from-[#0EA5E9]/20 to-[#0EA5E9]/8 text-[#075985]',
  'bg-gradient-to-br from-[#EF4444]/18 to-[#EF4444]/8 text-[#991B1B]'
];

function avatarPaletteIndex(speaker: string): number {
  let hash = 0;
  for (const char of speaker) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash % AVATAR_PALETTE.length;
}

function Avatar({ speaker, mine }: { speaker: string; mine: boolean }) {
  return (
    <span
      className={cn(
        'mt-6 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[11px] font-semibold',
        mine ? 'bg-gradient-to-br from-[#2DD4BF]/22 to-[#16A34A]/15 text-[#0F766E]' : AVATAR_PALETTE[avatarPaletteIndex(speaker)]
      )}
      title={speaker}
    >
      {speaker.slice(0, 2)}
    </span>
  );
}

function ReferenceBlock({
  reference,
  query,
  redactEnabled
}: {
  reference: NonNullable<ConversationSegment['reference']>;
  query: string;
  redactEnabled: boolean;
}) {
  return (
    <div className="mt-2 rounded-lg border-l-2 border-[#7C5CFF]/40 bg-white/60 px-2.5 py-1.5 text-xs text-[#6B7280]">
      <span className="font-medium">{reference.sender || '引用'}：</span>
      <HighlightedText
        text={redactText(reference.content || reference.description || '', redactEnabled)}
        query={query}
      />
    </div>
  );
}

function ForwardedMessages({
  segments,
  query,
  redactEnabled,
  timeZone
}: {
  segments: ConversationSegment[];
  query: string;
  redactEnabled: boolean;
  timeZone?: string;
}) {
  return (
    <div className="mt-3 space-y-2 border-t border-[#4F6BFF]/10 pt-3">
      {segments.map((segment) => (
        <ForwardedItem
          key={segment.id}
          segment={segment}
          query={query}
          redactEnabled={redactEnabled}
          timeZone={timeZone}
        />
      ))}
    </div>
  );
}

/** 单条转发消息；若它本身还套着聊天记录，递归渲染可逐层展开的子列表。 */
function ForwardedItem({
  segment,
  query,
  redactEnabled,
  timeZone
}: {
  segment: ConversationSegment;
  query: string;
  redactEnabled: boolean;
  timeZone?: string;
}) {
  const [innerExpanded, setInnerExpanded] = useState(false);
  const inner = segment.forwardedSegments ?? [];

  if (segment.kind === 'system') {
    return (
      <div className="px-2.5 py-1 text-center text-[11px] leading-5 text-[#9CA3AF]">
        <HighlightedText text={redactText(segment.text, redactEnabled)} query={query} />
      </div>
    );
  }

  const Icon = kindIcon(segment.kind);
  return (
    <div className="rounded-xl bg-white/70 p-2.5">
      <div className="flex items-center gap-2 text-[11px] text-[#9CA3AF]">
        <Icon size={12} />
        <span className="font-medium text-[#4B5563]">{segment.speaker}</span>
        <span>{formatClock(toDate(segment.startedAt), timeZone)}</span>
        {segment.kindLabel && segment.kind !== 'text' && (
          <span className="rounded-full bg-[#7C5CFF]/10 px-1.5 py-0.5 text-[#7C5CFF]">{segment.kindLabel}</span>
        )}
      </div>
      <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-5 text-[#4B5563]">
        <HighlightedText text={redactText(segment.text, redactEnabled)} query={query} />
      </p>
      {segment.reference && (
        <ReferenceBlock reference={segment.reference} query={query} redactEnabled={redactEnabled} />
      )}
      {segment.media && segment.media.length > 0 && (
        <MediaAttachmentList attachments={segment.media} compact />
      )}
      {inner.length > 0 && (
        <div className="mt-2 border-t border-[#4F6BFF]/10 pt-2">
          <button
            type="button"
            onClick={() => setInnerExpanded((value) => !value)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#4F6BFF]/10 px-2 py-1 text-[11px] font-medium text-[#4F6BFF] transition hover:bg-[#4F6BFF]/15"
          >
            {innerExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Forward size={12} />
            {innerExpanded ? '收起' : '展开'} {inner.length} 条嵌套聊天记录
          </button>
          {innerExpanded && (
            <ForwardedMessages
              segments={inner}
              query={query}
              redactEnabled={redactEnabled}
              timeZone={timeZone}
            />
          )}
        </div>
      )}
    </div>
  );
}

function MessageBubble({
  segment,
  mine,
  query,
  redactEnabled,
  timeZone,
  expanded,
  focused,
  onToggle
}: {
  segment: ConversationSegment;
  mine: boolean;
  query: string;
  redactEnabled: boolean;
  timeZone?: string;
  expanded: boolean;
  focused: boolean;
  onToggle: () => void;
}) {
  if (segment.kind === 'system') {
    // 微信原生：一条居中灰色小字提示，只有正文，没有头像、时间、类型徽章，
    // 也没有「系统 ·」这类软件自己加的前缀；时间保留在 title 里供悬停查看。
    return (
      <div
        id={`segment-${segment.id}`}
        title={formatMetaTime(segment.startedAt, timeZone)}
        className={cn(
          'mx-auto w-fit max-w-[86%] px-3 py-1 text-center text-[11px] leading-5 text-[#9CA3AF]',
          focused && 'rounded-lg bg-[#4F6BFF]/5 ring-2 ring-[#4F6BFF]/40'
        )}
      >
        <span className="whitespace-pre-wrap break-words">
          <HighlightedText text={redactText(segment.text, redactEnabled)} query={query} />
        </span>
      </div>
    );
  }

  const Icon = kindIcon(segment.kind);
  const forwarded = segment.forwardedSegments ?? [];
  /*
    语音消息的正文在微信导出里只有 `[语音]` 占位。真正的可播放内容是附件，
    由 MediaAttachmentList 里的语音气泡承担；这里再把占位文本画出来，
    气泡里就会出现「[语音]」+ 语音条两份重复信息。
  */
  const voiceAttachments = (segment.media ?? []).filter(isVoiceAttachment);
  const textIsVoicePlaceholder =
    voiceAttachments.length > 0 && /^\s*(\[语音\]|语音|\[voice\])\s*$/i.test(segment.text);
  return (
    <div
      id={`segment-${segment.id}`}
      className={cn(
        'flex gap-2.5 rounded-2xl px-1 py-0.5 transition-all',
        mine ? 'justify-end' : 'justify-start',
        focused && 'bg-[#4F6BFF]/5 ring-2 ring-[#4F6BFF]/40'
      )}
    >
      {!mine && <Avatar speaker={segment.speaker} mine={false} />}
      <div
        className={cn(
          'max-w-[86%] rounded-2xl px-3.5 py-2.5 shadow-sm',
          mine
            ? 'rounded-tr-md bg-gradient-to-br from-[#4F6BFF] to-[#6D63F5] text-white'
            : 'rounded-tl-md border border-white/80 bg-white/85 text-[#374151]'
        )}
      >
        <div
          className={cn(
            'mb-1 flex flex-wrap items-center gap-2 text-[11px]',
            mine ? 'justify-end text-white/70' : 'text-[#9CA3AF]'
          )}
        >
          <span className={cn('font-medium', mine ? 'text-white' : 'text-[#4B5563]')}>{segment.speaker}</span>
          <span className="inline-flex items-center gap-1">
            <Clock3 size={11} />
            {formatClock(toDate(segment.startedAt), timeZone)}
          </span>
          {segment.kindLabel && segment.kind !== 'text' && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5',
                mine ? 'bg-white/15 text-white' : 'bg-[#7C5CFF]/10 text-[#7C5CFF]'
              )}
            >
              <Icon size={11} />
              {segment.kindLabel}
            </span>
          )}
        </div>
        {!textIsVoicePlaceholder && (
          <p className={cn('whitespace-pre-wrap break-words text-sm leading-6', mine ? 'text-white' : 'text-[#374151]')}>
            <HighlightedText text={redactText(segment.text, redactEnabled)} query={query} />
          </p>
        )}
        {segment.media && segment.media.length > 0 && (
          <MediaAttachmentList attachments={segment.media} mine={mine} />
        )}
        {segment.reference && (
          <div className={mine ? 'rounded-lg bg-white/10' : ''}>
            <ReferenceBlock reference={segment.reference} query={query} redactEnabled={redactEnabled} />
          </div>
        )}
        {forwarded.length > 0 && (
          <div className={cn('mt-3 border-t pt-2', mine ? 'border-white/20' : 'border-[#4F6BFF]/10')}>
            <button
              type="button"
              onClick={onToggle}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium transition',
                mine ? 'bg-white/15 text-white hover:bg-white/25' : 'bg-[#4F6BFF]/10 text-[#4F6BFF] hover:bg-[#4F6BFF]/15'
              )}
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <Forward size={12} />
              {expanded ? '收起' : '展开'} {forwarded.length} 条合并转发
            </button>
            {expanded && (
              <ForwardedMessages
                segments={forwarded}
                query={query}
                redactEnabled={redactEnabled}
                timeZone={timeZone}
              />
            )}
          </div>
        )}
      </div>
      {mine && <Avatar speaker={segment.speaker} mine />}
    </div>
  );
}

export default function ConversationTimeline({
  record,
  redactEnabled,
  focusedSegmentId,
  onOpenGoodsList,
  embedded = false
}: ConversationTimelineProps) {
  const [query, setQuery] = useState('');
  const [sender, setSender] = useState('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    setQuery('');
    setSender('all');
    setExpanded(new Set());
  }, [record?.id]);

  useEffect(() => {
    if (!focusedSegmentId) return;
    document.getElementById(`segment-${focusedSegmentId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focusedSegmentId, record?.id]);

  const timeZone = record?.sourceMeta?.timezone || undefined;
  const senders = useMemo(
    () => [...new Set((record?.segments ?? []).map((segment) => segment.speaker))],
    [record]
  );

  const segments = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return (record?.segments ?? [])
      .filter((segment) => sender === 'all' || segment.speaker === sender)
      .filter((segment) => {
        if (!keyword) return true;
        const forwardedText = segment.forwardedSegments?.map((item) => item.text).join(' ') ?? '';
        const mediaText = (segment.media ?? []).map((item) => `${item.label} ${item.fileName}`).join(' ');
        return `${segment.speaker} ${segment.text} ${segment.kindLabel ?? ''} ${forwardedText} ${mediaText}`
          .toLowerCase()
          .includes(keyword);
      })
      .sort((a, b) => timeValue(a) - timeValue(b));
  }, [record, query, sender]);

  const groups = useMemo(() => {
    const keyFormatter = makeFormatter({ year: 'numeric', month: '2-digit', day: '2-digit' }, timeZone);
    const labelFormatter = makeFormatter({ year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }, timeZone);
    const grouped = new Map<string, { label: string; items: ConversationSegment[] }>();
    segments.forEach((segment) => {
      const date = toDate(segment.startedAt);
      const key = date ? keyFormatter.format(date) : 'unknown';
      const label = date ? labelFormatter.format(date) : '未知日期';
      const current = grouped.get(key) ?? { label, items: [] };
      current.items.push(segment);
      grouped.set(key, current);
    });
    return [...grouped.entries()]
      .sort(([a], [b]) => (a === 'unknown' ? 1 : b === 'unknown' ? -1 : a.localeCompare(b)))
      .map(([, value]) => value);
  }, [segments, timeZone]);

  const toggleForwarded = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!record) {
    return (
      <section
        className={
          embedded
            ? 'flex h-full items-center justify-center p-8 text-center'
            : cn(glassCardClass, 'flex min-h-[520px] items-center justify-center p-8 text-center')
        }
      >
        <div>
          <MessageCircle size={28} className="mx-auto text-[#4F6BFF]/40" />
          <p className="mt-3 text-sm text-[#9CA3AF]">请先导入或选择一条会话</p>
        </div>
      </section>
    );
  }

  const meta = record.sourceMeta;
  const badges: string[] = [];
  if (meta?.chatType) {
    badges.push(meta.chatType === 'group' ? '群聊' : meta.chatType === 'private' ? '单聊' : meta.chatType);
  }
  if (typeof meta?.messageCount === 'number') badges.push(`${meta.messageCount} 条原始消息`);
  if (typeof meta?.forwardedMessageCount === 'number' && meta.forwardedMessageCount > 0) {
    badges.push(`展开 ${meta.forwardedMessageCount} 条转发`);
  }
  if (meta?.timezone) badges.push(`时区 ${meta.timezone}`);
  const systemCount = record.segments.filter((segment) => segment.kind === 'system').length;
  if (systemCount > 0) badges.push(`系统提示 ${systemCount} 条 · 无发送人`);
  const mediaSummary = record.mediaSummary;
  if (mediaSummary && mediaSummary.total > 0) {
    badges.push(`媒体 ${mediaSummary.total} 个 · 可查看 ${mediaSummary.available}`);
    if (mediaSummary.missing > 0) badges.push(`本机缺失 ${mediaSummary.missing}`);
  }

  return (
    <section
      className={
        embedded
          ? 'flex h-full min-h-0 flex-col p-4'
          : cn(glassCardClass, 'flex min-h-[420px] flex-col p-5')
      }
    >
      {embedded ? (
        /*
          嵌入一栏时，卡片外壳已经由会话页的 header 提供（原文/摘要切换 + 消息条数），
          这里再把「大标题 + 徽章墙 + 合并提示 + 导出说明」全部铺开，会把消息区顶到
          半屏以下。压成一行：左侧一行摘要（可展开看全部元信息），右侧保留动作按钮。
        */
        <div className="flex items-center gap-2">
          <details className="min-w-0 flex-1 text-[11px] text-[#6B7280]">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 hover:text-[#374151]">
              <span className="truncate">
                {record.segments.length} 条消息
                {meta?.chatType ? ` · ${meta.chatType === 'group' ? '群聊' : meta.chatType === 'private' ? '单聊' : meta.chatType}` : ''}
                {mediaSummary && mediaSummary.total > 0 ? ` · 媒体 ${mediaSummary.total} 个` : ''}
                {systemCount > 0 ? ` · 系统提示 ${systemCount}` : ''}
              </span>
              <ChevronDown size={12} className="shrink-0" />
            </summary>
            <div className="mt-2 space-y-1.5 rounded-xl bg-white/70 p-2.5">
              {meta?.rangeStart && meta?.rangeEnd && (
                <p className="text-[11px] leading-5">
                  {formatMetaTime(meta.rangeStart, timeZone)} → {formatMetaTime(meta.rangeEnd, timeZone)}
                </p>
              )}
              {badges.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {badges.map((badge) => (
                    <span key={badge} className="rounded-full bg-[#4F6BFF]/8 px-2 py-0.5 text-[11px] text-[#4B5563]">
                      {badge}
                    </span>
                  ))}
                </div>
              )}
              {meta?.scopeNote && <p className="leading-5 text-[#6B7280]">{meta.scopeNote}</p>}
            </div>
          </details>
          <div className="flex shrink-0 items-center gap-2">
            {onOpenGoodsList && (
              <button
                type="button"
                onClick={onOpenGoodsList}
                title="把这条会话里的订货量整理成可打印的货品清单"
                className="inline-flex items-center gap-1 rounded-full bg-[#2DD4BF]/12 px-2.5 py-1 text-[11px] font-medium text-[#0F766E] transition hover:bg-[#2DD4BF]/20"
              >
                <ClipboardList size={12} /> 货品清单
              </button>
            )}
            <span className="rounded-full bg-[#4F6BFF]/10 px-2.5 py-1 text-[11px] font-medium text-[#4F6BFF]">
              {record.sourceFormat === 'wechat-json' ? '结构化导入' : '文本导入'}
            </span>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#1F2937]">原文时间轴</h2>
              <p className="mt-1 text-xs text-[#9CA3AF]">
                {record.segments.length} 条消息
                {meta?.rangeStart && meta?.rangeEnd
                  ? ` · ${formatMetaTime(meta.rangeStart, timeZone)} → ${formatMetaTime(meta.rangeEnd, timeZone)}`
                  : ''}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {onOpenGoodsList && (
                <button
                  type="button"
                  onClick={onOpenGoodsList}
                  title="把这条会话里的订货量整理成可打印的货品清单"
                  className="inline-flex items-center gap-1 rounded-full bg-[#2DD4BF]/12 px-2.5 py-1 text-[11px] font-medium text-[#0F766E] transition hover:bg-[#2DD4BF]/20"
                >
                  <ClipboardList size={12} /> 货品清单
                </button>
              )}
              <span className="rounded-full bg-[#4F6BFF]/10 px-2.5 py-1 text-[11px] font-medium text-[#4F6BFF]">
                {record.sourceFormat === 'wechat-json' ? '结构化导入' : '文本导入'}
              </span>
            </div>
          </div>

          {badges.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {badges.map((badge) => (
                <span key={badge} className="rounded-full bg-white/70 px-2 py-0.5 text-[11px] text-[#6B7280]">
                  {badge}
                </span>
              ))}
            </div>
          )}
        </>
      )}

      {record.mergeNotice && (
        embedded ? (
          <details className="mt-2 rounded-lg bg-[#4F6BFF]/6 px-2.5 py-1 text-[11px] leading-5 text-[#1D4ED8]">
            <summary className="flex cursor-pointer items-center gap-1.5">
              <RefreshCw size={12} className="shrink-0" />
              <span className="truncate">
                已合并新消息：{describeMergeNotice(record.mergeNotice)}
              </span>
            </summary>
            {record.mergeNotice.changes.length > 0 && (
              <p className="mt-0.5 pl-4 text-[#4B5563]">{record.mergeNotice.changes.join('；')}</p>
            )}
          </details>
        ) : (
          <div className="mt-3 rounded-xl border border-[#4F6BFF]/20 bg-[#4F6BFF]/6 p-3">
            <p className="flex items-start gap-1.5 text-[11px] leading-5 text-[#1D4ED8]">
              <RefreshCw size={13} className="mt-0.5 shrink-0" />
              <span className="min-w-0">
                <span className="font-medium">同一聊天对象再次导入，已合并：</span>
                {describeMergeNotice(record.mergeNotice)}
                {record.mergeNotice.changes.length > 0 && (
                  <span className="mt-0.5 block text-[#4B5563]">{record.mergeNotice.changes.join('；')}</span>
                )}
              </span>
            </p>
          </div>
        )
      )}

      {record.warnings && record.warnings.length > 0 && (
        <div
          className={
            embedded
              ? 'mt-2 space-y-1 rounded-lg border border-[#F59E0B]/20 bg-[#F59E0B]/8 px-2.5 py-1.5'
              : 'mt-3 space-y-1.5 rounded-xl border border-[#F59E0B]/20 bg-[#F59E0B]/8 p-3'
          }
        >
          {record.warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-1.5 text-[11px] leading-5 text-[#92400E]">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" />
              {warning}
            </p>
          ))}
        </div>
      )}

      {!embedded && meta?.scopeNote && (
        <details className="mt-3 rounded-xl bg-white/60 px-3 py-2 text-[11px] text-[#6B7280]">
          <summary className="flex cursor-pointer items-center gap-1.5 font-medium text-[#4B5563]">
            <Info size={12} /> 导出说明
          </summary>
          <p className="mt-1.5 leading-5">{meta.scopeNote}</p>
        </details>
      )}

      <div className={embedded ? 'mt-2 flex flex-wrap gap-2' : 'mt-4 flex flex-wrap gap-2'}>
        <label className="relative min-w-[160px] flex-1">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索消息内容或发言人"
            aria-label="搜索消息"
            className={`w-full rounded-xl border border-[#4F6BFF]/10 bg-white/70 pl-8 pr-3 text-xs text-[#374151] outline-none transition focus:border-[#4F6BFF]/40 ${
              embedded ? 'py-1.5' : 'py-2'
            }`}
          />
        </label>
        <label className="relative">
          <select
            value={sender}
            onChange={(event) => setSender(event.target.value)}
            aria-label="按发言人筛选"
            className={`cursor-pointer appearance-none rounded-xl border border-[#4F6BFF]/10 bg-white/70 pl-3 pr-8 text-xs text-[#4B5563] outline-none transition focus:border-[#4F6BFF]/40 ${
              embedded ? 'py-1.5' : 'py-2'
            }`}
          >
            <option value="all">全部发言人</option>
            {senders.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <ChevronDown size={13} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
        </label>
      </div>

      {/*
        嵌入一栏时栏宽可能到 1000px 以上，气泡再靠 86% 上限去撑也只是一条细长的
        右侧小方块，左边一大片空白，看着像「聊天区很小」。这里把消息列限宽居中，
        宽屏下变成一条正常的聊天列；窄屏时 max-w 不生效，宽度照旧吃满。
      */}
      <div className={cn('min-h-0 flex-1 overflow-y-auto pr-1', embedded ? 'mt-3' : 'mt-4')}>
        <div className={cn('space-y-5', embedded && 'mx-auto w-full max-w-[860px]')}>
          {groups.length === 0 && (
            <p className="py-12 text-center text-sm text-[#9CA3AF]">没有符合条件的消息</p>
          )}
          {groups.map((group) => (
            <div key={group.label} className="space-y-3">
              <div className="flex items-center gap-2 text-[11px] font-medium text-[#9CA3AF]">
                <CalendarDays size={12} />
                <span>{group.label}</span>
                <span className="h-px flex-1 bg-gradient-to-r from-[#4F6BFF]/10 to-transparent" />
              </div>
              {group.items.map((segment) => (
                <MessageBubble
                  key={segment.id}
                  segment={segment}
                  mine={segment.speaker === '我'}
                  query={query}
                  redactEnabled={redactEnabled}
                  timeZone={timeZone}
                  expanded={expanded.has(segment.id)}
                  focused={focusedSegmentId === segment.id}
                  onToggle={() => toggleForwarded(segment.id)}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
