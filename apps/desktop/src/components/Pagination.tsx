/**
 * 通用分页条。
 *
 * 两种形态：
 * - compact：窄侧栏（会话列表 280px、说话人列表）用，只有「上一页 · 1/3 · 下一页」；
 * - 默认：宽区域（原话、授权来源）用，多一个每页条数与页码按钮。
 *
 * 只有一页且不允许改每页条数时整条隐藏，避免页面上多出一行没用的控件。
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@convo/ui';
import { pageWindow } from '../services/paginate';

interface PaginationProps {
  total: number;
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** 「条 / 位 / 个」这类量词。 */
  unit?: string;
  pageSize?: number;
  pageSizeOptions?: number[];
  onPageSizeChange?: (size: number) => void;
  /** 窄侧栏形态。 */
  compact?: boolean;
  className?: string;
}

const navButtonClass =
  'flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[#4F6BFF]/15 bg-white/80 text-[#4B5563] transition hover:border-[#4F6BFF]/40 hover:text-[#4F6BFF] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-[#4F6BFF]/15 disabled:hover:text-[#4B5563]';

export default function Pagination({
  total,
  page,
  pageCount,
  onPageChange,
  unit = '条',
  pageSize,
  pageSizeOptions,
  onPageSizeChange,
  compact = false,
  className
}: PaginationProps) {
  const canResize = Boolean(pageSizeOptions?.length && onPageSizeChange);
  if (pageCount <= 1 && !canResize) return null;

  const atFirst = page <= 1;
  const atLast = page >= pageCount;
  const goto = (next: number) => {
    const target = Math.min(Math.max(1, next), pageCount);
    if (target !== page) onPageChange(target);
  };

  if (compact) {
    return (
      <div
        className={cn(
          'flex items-center justify-between gap-2 border-t border-[#4F6BFF]/8 px-1 pt-2',
          className
        )}
      >
        <span className="text-[11px] text-[#9CA3AF]">
          共 {total} {unit}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => goto(page - 1)}
            disabled={atFirst}
            aria-label="上一页"
            className={navButtonClass}
          >
            <ChevronLeft size={14} />
          </button>
          <span className="min-w-[42px] text-center text-[11px] font-medium tabular-nums text-[#4B5563]">
            {page} / {pageCount}
          </span>
          <button
            type="button"
            onClick={() => goto(page + 1)}
            disabled={atLast}
            aria-label="下一页"
            className={navButtonClass}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-2 pt-1', className)}>
      <div className="flex items-center gap-2 text-[11px] text-[#9CA3AF]">
        <span>
          共 {total} {unit} · 第 {page} / {pageCount} 页
        </span>
        {canResize && (
          <select
            value={pageSize}
            onChange={(event) => onPageSizeChange?.(Number(event.target.value))}
            aria-label="每页显示数量"
            className="cursor-pointer rounded-lg border border-[#4F6BFF]/15 bg-white/80 px-1.5 py-0.5 text-[11px] text-[#4B5563] outline-none transition hover:border-[#4F6BFF]/35"
          >
            {pageSizeOptions?.map((option) => (
              <option key={option} value={option}>
                每页 {option} {unit}
              </option>
            ))}
          </select>
        )}
      </div>
      {pageCount > 1 && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => goto(page - 1)}
            disabled={atFirst}
            aria-label="上一页"
            className={navButtonClass}
          >
            <ChevronLeft size={14} />
          </button>
          {pageWindow(page, pageCount).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => goto(item)}
              aria-current={item === page ? 'page' : undefined}
              className={cn(
                'h-7 min-w-7 cursor-pointer rounded-lg px-1.5 text-[11px] font-medium tabular-nums transition',
                item === page
                  ? 'bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF] text-white shadow-[0_4px_12px_rgba(79,107,255,0.25)]'
                  : 'border border-transparent text-[#4B5563] hover:bg-[#4F6BFF]/8 hover:text-[#4F6BFF]'
              )}
            >
              {item}
            </button>
          ))}
          <button
            type="button"
            onClick={() => goto(page + 1)}
            disabled={atLast}
            aria-label="下一页"
            className={navButtonClass}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
