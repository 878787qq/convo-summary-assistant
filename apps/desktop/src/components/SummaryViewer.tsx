import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarCheck, CheckCircle2, Coins, CornerDownLeft, Images, ListChecks, Plus, Quote, Sparkles } from 'lucide-react';
import {
  posterAssetId,
  splitKeyPointMedia,
  type ConversationRecord,
  type MediaAttachment,
  type MediaHighlight,
  type SummaryResult,
  type TodoItem
} from '@convo/shared';
import { cn, glassCardClass } from '@convo/ui';
import { redactText } from '../services/privacyService';
import {
  MediaAttachmentList,
  MediaPreviewModal,
  mediaKindIcon,
  useMediaDataUrls
} from './MediaAttachmentView';

interface SummaryViewerProps {
  record?: ConversationRecord;
  summary?: SummaryResult;
  redactEnabled: boolean;
  onCitationClick?: (segmentId: string) => void;
  /** 0.3.0：把只读待办提升为任务中心里的可写实体。 */
  onAddTodo?: (todo: TodoItem) => void;
  /**
   * 嵌在「原文 / 摘要」切换面板里时不再自绘卡片外壳：
   * 外层已经给了固定高度，这里只负责撑满并让要点区自己滚。
   */
  embedded?: boolean;
}

function InlineMediaChip({
  attachment,
  dataUrl,
  label,
  redactEnabled,
  onOpen
}: {
  attachment: MediaAttachment;
  dataUrl?: string;
  label: string;
  redactEnabled: boolean;
  onOpen: (attachment: MediaAttachment) => void;
}) {
  const Icon = mediaKindIcon(attachment.kind);
  const text = redactText(label, redactEnabled);
  // 视频/压缩包等大文件没有 dataUrl，但有本机路径，也应显示可点击的附件标记。
  const unavailable =
    !attachment.hasAsset ||
    attachment.status === 'missing' ||
    attachment.status === 'failed' ||
    attachment.status === 'skipped' ||
    (!dataUrl && !attachment.localPath);
  if (unavailable) {
    return (
      <span
        title={`${text} · 本机无可查看文件`}
        className="mx-0.5 inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-[#9CA3AF]/45 bg-white/70 px-1.5 align-middle text-[11px] text-[#9CA3AF]"
      >
        <Icon size={11} /> {text}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(attachment)}
      title={`${text} · ${redactText(attachment.fileName, redactEnabled)} · 点击查看`}
      className="mx-0.5 inline-flex h-6 w-6 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-white/80 bg-white align-middle shadow-sm transition hover:-translate-y-0.5 hover:shadow"
    >
      {dataUrl && attachment.mime.startsWith('image/') ? (
        <img src={dataUrl} alt={text} className="h-full w-full object-cover" />
      ) : (
        <Icon size={13} className="text-[#4F6BFF]" />
      )}
    </button>
  );
}

/** 把要点文本中的 [图片]/[表情] 换成内联缩略图；找不到对应附件时保留原文字。 */
function KeyPointContent({
  text,
  refs,
  attachmentById,
  urls,
  redactEnabled,
  onOpen
}: {
  text: string;
  refs: MediaHighlight[];
  attachmentById: Map<string, MediaAttachment>;
  urls: Record<string, string>;
  redactEnabled: boolean;
  onOpen: (attachment: MediaAttachment) => void;
}) {
  return (
    <>
      {splitKeyPointMedia(text, refs).map((part, index) => {
        const attachment = part.ref ? attachmentById.get(part.ref.attachmentId) : undefined;
        if (part.ref && attachment && part.label) {
          return (
            <InlineMediaChip
              key={`${part.ref.attachmentId}-${index}`}
              attachment={attachment}
              dataUrl={urls[attachment.id]}
              label={part.label}
              redactEnabled={redactEnabled}
              onOpen={onOpen}
            />
          );
        }
        return <span key={`text-${index}`}>{redactText(part.text, redactEnabled)}</span>;
      })}
    </>
  );
}

function Section({ title, icon: Icon, children }: { title: string; icon: typeof Sparkles; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-white/70 bg-white/55 p-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-[#1F2937]">
        <Icon size={15} className="text-[#4F6BFF]" /> {title}
      </div>
      <div className="mt-3">{children}</div>
    </div>
  );
}

export default function SummaryViewer({
  record,
  summary,
  redactEnabled,
  onCitationClick,
  onAddTodo,
  embedded = false
}: SummaryViewerProps) {
  const mediaAttachments = useMemo(() => {
    const result: MediaAttachment[] = [];
    const visit = (segment: ConversationRecord['segments'][number]) => {
      (segment.media ?? []).forEach((attachment) => {
        result.push({ ...attachment, segmentId: attachment.segmentId ?? segment.id });
      });
      (segment.forwardedSegments ?? []).forEach(visit);
    };
    record?.segments.forEach(visit);
    return result;
  }, [record]);
  const mediaUrls = useMediaDataUrls(mediaAttachments);
  const [preview, setPreview] = useState<MediaAttachment | null>(null);
  const attachmentById = useMemo(
    () => new Map(mediaAttachments.map((item) => [item.id, item])),
    [mediaAttachments]
  );

  /** 新摘要用 keyPointMedia 精确对齐；旧摘要按 citations 与 keyPoints 同序回退。 */
  const keyPointRefs = useMemo<MediaHighlight[][]>(() => {
    if (!record || !summary) return [];
    return summary.keyPoints.map((_point, index) => {
      const explicit = summary.keyPointMedia?.[index];
      if (explicit !== undefined) return explicit;
      const segmentId = summary.citations[index]?.segmentId;
      if (!segmentId || record.segments[index]?.id !== segmentId) return [];
      return mediaAttachments
        .filter((item) => item.segmentId === segmentId)
        .map((item) => ({
          segmentId: item.segmentId ?? segmentId,
          attachmentId: item.id,
          fileName: item.fileName,
          kind: item.kind,
          label: item.label
        }));
    });
  }, [record, summary, mediaAttachments]);

  if (!record || !summary) {
    return (
      <section
        className={
          embedded
            ? 'flex h-full items-center justify-center p-8 text-center'
            : cn(glassCardClass, 'flex min-h-[420px] items-center justify-center p-8 text-center')
        }
      >
        <div>
          <Sparkles size={28} className="mx-auto text-[#7C5CFF]/50" />
          <p className="mt-3 text-sm text-[#9CA3AF]">选择一条会话，查看结构化摘要与原文引用</p>
        </div>
      </section>
    );
  }

  return (
    <section
      className={
        embedded
          ? 'flex h-full min-h-0 flex-col p-5'
          : cn(glassCardClass, 'flex min-h-[420px] flex-col p-5')
      }
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#1F2937]">{record.title}</h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">生成于 {new Date(summary.generatedAt).toLocaleString('zh-CN')}</p>
        </div>
        <span className="rounded-full bg-gradient-to-r from-[#4F6BFF]/12 to-[#2DD4BF]/12 px-3 py-1 text-xs font-medium text-[#4F6BFF]">
          本地摘要
        </span>
      </div>

      <div className="mt-4 rounded-2xl bg-gradient-to-br from-[#4F6BFF]/8 via-[#7C5CFF]/6 to-[#2DD4BF]/8 p-4">
        <p className="text-sm leading-7 text-[#1F2937]">{redactText(summary.brief, redactEnabled)}</p>
      </div>

      {(record.mediaSummary ?? summary.mediaSummary)?.total ? (
        <div className="mt-4 rounded-2xl border border-white/70 bg-white/55 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-sm font-semibold text-[#1F2937]">
              <Images size={15} className="text-[#7C5CFF]" /> 会话媒体附件
            </p>
            <div className="flex flex-wrap gap-1.5">
              <span className="rounded-full bg-[#4F6BFF]/10 px-2 py-0.5 text-[11px] font-medium text-[#4F6BFF]">
                共 {(record.mediaSummary ?? summary.mediaSummary)?.total} 个
              </span>
              <span className="rounded-full bg-[#16A34A]/10 px-2 py-0.5 text-[11px] font-medium text-[#16A34A]">
                可查看 {(record.mediaSummary ?? summary.mediaSummary)?.available} 个
              </span>
              {(record.mediaSummary ?? summary.mediaSummary)?.missing ? (
                <span className="rounded-full bg-[#F59E0B]/12 px-2 py-0.5 text-[11px] font-medium text-[#92400E]">
                  本机缺失 {(record.mediaSummary ?? summary.mediaSummary)?.missing} 个
                </span>
              ) : null}
            </div>
          </div>
          <p className="mt-1.5 text-[11px] leading-5 text-[#9CA3AF]">
            缩略图来自随导出目录一并导入的本机媒体库，点击可放大或下载；文件本体不进入摘要文本、不上传。
          </p>
          <MediaAttachmentList attachments={mediaAttachments} compact />
          {mediaAttachments[0]?.segmentId && onCitationClick && (
            <button
              type="button"
              onClick={() => onCitationClick(mediaAttachments[0].segmentId!)}
              className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#4F6BFF]/10 px-2.5 py-1.5 text-[11px] font-medium text-[#4F6BFF] transition hover:bg-[#4F6BFF]/18"
            >
              <CornerDownLeft size={12} /> 定位到原文消息
            </button>
          )}
        </div>
      ) : null}

      <div className="mt-4 grid min-h-0 flex-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
        <Section title="关键要点" icon={ListChecks}>
          <ul className="space-y-2">
            {summary.keyPoints.map((point, index) => (
              <li key={`${point}-${index}`} className="flex gap-2 text-sm leading-6 text-[#4B5563]">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#4F6BFF]" />
                <span className="min-w-0 flex-1 break-words">
                  <KeyPointContent
                    text={point}
                    refs={keyPointRefs[index] ?? []}
                    attachmentById={attachmentById}
                    urls={mediaUrls}
                    redactEnabled={redactEnabled}
                    onOpen={setPreview}
                  />
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="结论与决定" icon={CheckCircle2}>
          <ul className="space-y-2">
            {summary.decisions.length === 0 && <li className="text-sm text-[#9CA3AF]">暂无明确结论</li>}
            {summary.decisions.map((decision, index) => (
              <li key={`${decision}-${index}`} className="text-sm leading-6 text-[#4B5563]">
                · {redactText(decision, redactEnabled)}
              </li>
            ))}
          </ul>
        </Section>

        <Section title="待办与时间" icon={CalendarCheck}>
          <ul className="space-y-2">
            {summary.todos.length === 0 && <li className="text-sm text-[#9CA3AF]">暂无待办</li>}
            {summary.todos.map((todo, index) => (
              <li key={`${todo.text}-${index}`} className="flex items-start gap-2 text-sm leading-6 text-[#4B5563]">
                <span className="min-w-0 flex-1 break-words">
                  <span className="font-medium text-[#1F2937]">{todo.dueAt || '待定'}：</span>
                  {redactText(todo.text, redactEnabled)}
                </span>
                {onAddTodo && (
                  <button
                    type="button"
                    onClick={() => onAddTodo(todo)}
                    title="把这条只读待办加入任务中心（自动去重）"
                    className="mt-0.5 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[#4F6BFF]/10 px-2 py-1 text-[11px] font-medium text-[#4F6BFF] transition hover:bg-[#4F6BFF]/18"
                  >
                    <Plus size={11} /> 加入待办
                  </button>
                )}
              </li>
            ))}
          </ul>
          {onAddTodo && summary.todos.length > 0 && (
            <p className="mt-2 text-[11px] leading-5 text-[#9CA3AF]">
              摘要里的待办是每次重算的只读快照；点「加入待办」会把它连同会话原文一起存进任务中心。
            </p>
          )}
        </Section>

        <Section title="金额与承诺" icon={Coins}>
          <div className="space-y-2 text-sm leading-6 text-[#4B5563]">
            {summary.amounts.map((amount, index) => (
              <p key={`${amount.value}-${index}`}>
                <span className="font-semibold text-[#7C5CFF]">¥{amount.value.toLocaleString('zh-CN')}</span>
                {amount.note && (
                  <span className="ml-1.5 rounded bg-[#7C5CFF]/10 px-1.5 py-0.5 text-[10px] text-[#7C5CFF]">
                    {amount.note}
                  </span>
                )}
                <span className="ml-2 text-[#9CA3AF]">{redactText(amount.context, redactEnabled).slice(0, 42)}</span>
              </p>
            ))}
            {summary.commitments.map((commitment, index) => (
              <p key={`${commitment.text}-${index}`} className="flex gap-1.5">
                <span className="font-medium text-[#16A34A]">{commitment.owner || '相关方'}承诺：</span>
                {redactText(commitment.text, redactEnabled).slice(0, 48)}
              </p>
            ))}
            {summary.amounts.length === 0 && summary.commitments.length === 0 && (
              <p className="text-[#9CA3AF]">暂无金额或承诺</p>
            )}
          </div>
        </Section>
      </div>

      <div className="mt-4 border-t border-[#4F6BFF]/8 pt-4">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">
          <Quote size={13} /> 原文引用
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {summary.citations.map((citation) => (
            <button
              key={citation.segmentId}
              type="button"
              onClick={() => onCitationClick?.(citation.segmentId)}
              title={redactText(citation.quote, redactEnabled)}
              className="max-w-[220px] cursor-pointer truncate rounded-full border border-white/70 bg-white/70 px-2.5 py-1 text-xs text-[#4B5563] transition hover:border-[#4F6BFF]/40 hover:bg-[#4F6BFF]/5"
            >
              {redactText(citation.quote, redactEnabled)}
            </button>
          ))}
        </div>
      </div>

      {preview && (
        <MediaPreviewModal
          attachment={preview}
          dataUrl={mediaUrls[preview.id]}
          posterUrl={preview.posterPath ? mediaUrls[posterAssetId(preview.id)] : undefined}
          onClose={() => setPreview(null)}
        />
      )}
    </section>
  );
}
