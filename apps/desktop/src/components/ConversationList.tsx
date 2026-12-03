import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Check, Image as ImageIcon, MessageCircle, Mic2, Smartphone, Trash2, X } from 'lucide-react';
import type { ConversationRecord, SourceType } from '@convo/shared';
import { cn, glassCardClass } from '@convo/ui';
import { sourceLabel } from '../services/privacyService';
import { paginate, pageOfIndex } from '../services/paginate';
import Pagination from './Pagination';

/** 会话列表每页条数：侧栏高度有限，8 条刚好一屏多一点。 */
const PAGE_SIZE = 8;

/**
 * 左栏固定高度：视口 - 顶栏 64px - 页面内边距（窄屏 p-5 = 40px，宽屏 p-7 = 56px）。
 * 高度必须算准，多算会留白、少算会让底部分页条被窗口吃掉。
 * 只用于左栏——中间时间线与右侧摘要按内容自然撑高，整页滚动。
 */
export const PAGE_HEIGHT_CLASS = 'h-[calc(100vh-6.5rem)] lg:h-[calc(100vh-7.5rem)]';

function sourceIcon(sourceType: SourceType) {
  if (sourceType === 'audio-import') return Mic2;
  if (sourceType === 'mobile-capture') return Smartphone;
  return MessageCircle;
}

function formatTime(value?: string): string {
  if (!value) return '未知时间';
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(
    new Date(value)
  );
}

interface ConversationListProps {
  records: ConversationRecord[];
  selectedId?: string;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
}

function stop(event: MouseEvent | KeyboardEvent) {
  event.stopPropagation();
}

export default function ConversationList({ records, selectedId, onSelect, onDelete }: ConversationListProps) {
  const [confirmingId, setConfirmingId] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const listRef = useRef<HTMLDivElement | null>(null);

  const { items: visibleRecords, info } = useMemo(
    () => paginate(records, page, PAGE_SIZE),
    [records, page]
  );

  useEffect(() => {
    setConfirmingId(undefined);
  }, [selectedId]);

  // 删除会话后当前页可能已越界（比如第 3 页只剩 0 条），退回最后一个有效页。
  useEffect(() => {
    if (info.page !== page) setPage(info.page);
  }, [info.page, page]);

  // 从别处（按人查发言回跳、智能体跳转）选中了不在当前页的会话：直接翻过去。
  useEffect(() => {
    if (!selectedId) return;
    const index = records.findIndex((record) => record.id === selectedId);
    if (index < 0) return;
    const target = pageOfIndex(index, PAGE_SIZE);
    setPage((current) => (current === target ? current : target));
  }, [selectedId, records]);

  const changePage = (next: number) => {
    setPage(next);
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const selectWithKeyboard = (event: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect(id);
    }
  };

  return (
    <section
      className={`${glassCardClass} flex ${PAGE_HEIGHT_CLASS} min-h-[360px] flex-col self-start p-4 lg:sticky lg:top-[5.75rem]`}
    >
      <div className="flex items-center justify-between px-1 pb-3">
        <h2 className="text-sm font-semibold text-[#1F2937]">全部会话</h2>
        <span className="text-xs text-[#9CA3AF]">{records.length} 条</span>
      </div>
      <div ref={listRef} className="flex-1 space-y-2 overflow-y-auto pr-1">
        {records.length === 0 && <p className="px-2 py-8 text-center text-xs text-[#9CA3AF]">暂无会话，请先导入内容</p>}
        {visibleRecords.map((record) => {
          const Icon = sourceIcon(record.sourceType);
          const active = record.id === selectedId;
          const confirming = confirmingId === record.id;
          // 微信聊天对象显示名称首字作为头像位：微信聊天库不导出头像文件，这里不做假图。
          const initial = (record.chatProfile?.displayName || record.title || '').trim().slice(0, 1);
          const added = record.mergeNotice?.added ?? 0;
          return (
            <div
              key={record.id}
              role="button"
              tabIndex={0}
              aria-pressed={active}
              onClick={() => onSelect(record.id)}
              onKeyDown={(event) => selectWithKeyboard(event, record.id)}
              className={cn(
                'w-full cursor-pointer rounded-xl border p-3.5 text-left outline-none transition-all',
                'focus-visible:ring-2 focus-visible:ring-[#4F6BFF]/40',
                active
                  ? 'border-[#4F6BFF]/30 bg-gradient-to-r from-[#4F6BFF]/10 to-[#7C5CFF]/5 shadow-[inset_3px_0_0_#4F6BFF]'
                  : 'border-transparent bg-white/45 hover:border-[#4F6BFF]/15 hover:bg-white/80'
              )}
            >
              <div className="flex items-center gap-3">
                {initial ? (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#4F6BFF]/18 to-[#2DD4BF]/18 text-sm font-semibold text-[#1D4ED8]">
                    {initial}
                  </span>
                ) : (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#4F6BFF]/12 to-[#2DD4BF]/12 text-[#4F6BFF]">
                    <Icon size={16} />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#1F2937]">
                    {record.title}
                    {added > 0 && (
                      <span className="ml-1.5 rounded-full bg-[#16A34A]/12 px-1.5 py-0.5 align-middle text-[10px] font-medium text-[#15803D]">
                        +{added}
                      </span>
                    )}
                  </p>
                  <p className="truncate text-xs text-[#9CA3AF]">{record.participants.join('、')}</p>
                </div>
                {active && !confirming && (
                  <button
                    type="button"
                    aria-label="删除选中会话（保留导出文件）"
                    title="仅删除应用内会话，不删除已导出的文件"
                    onClick={(event) => {
                      stop(event);
                      setConfirmingId(record.id);
                    }}
                    onKeyDown={stop}
                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#9CA3AF] transition hover:bg-[#EF4444]/10 hover:text-[#DC2626]"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>

              {confirming ? (
                <div className="mt-3 flex items-center justify-between gap-2 rounded-lg bg-[#EF4444]/6 px-2.5 py-2">
                  <span className="text-[11px] font-medium text-[#B91C1C]">仅删除应用内会话？导出文件会保留</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(event) => {
                        stop(event);
                        setConfirmingId(undefined);
                      }}
                      onKeyDown={stop}
                      className="flex cursor-pointer items-center gap-1 rounded-md bg-white/80 px-2 py-1 text-[11px] text-[#4B5563] transition hover:bg-white"
                    >
                      <X size={11} /> 取消
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        stop(event);
                        onDelete(record.id);
                        setConfirmingId(undefined);
                      }}
                      onKeyDown={stop}
                      className="flex cursor-pointer items-center gap-1 rounded-md bg-[#DC2626] px-2 py-1 text-[11px] font-medium text-white transition hover:bg-[#B91C1C]"
                    >
                      <Check size={11} /> 删除
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-white/70 px-2 py-0.5 text-[11px] font-medium text-[#4B5563]">
                      {sourceLabel(record.sourceType)}
                    </span>
                    {record.mediaSummary && record.mediaSummary.total > 0 && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full bg-[#7C5CFF]/10 px-2 py-0.5 text-[11px] font-medium text-[#6D28D9]"
                        title={`共 ${record.mediaSummary.total} 个媒体附件，其中 ${record.mediaSummary.available} 个可查看`}
                      >
                        <ImageIcon size={10} /> {record.mediaSummary.available}/{record.mediaSummary.total} 媒体
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[#9CA3AF]">
                    {record.segments.length} 段 · {formatTime(record.startedAt)}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <Pagination
        total={info.total}
        page={info.page}
        pageCount={info.pageCount}
        onPageChange={changePage}
        unit="个会话"
        compact
        className="mt-2"
      />
    </section>
  );
}
