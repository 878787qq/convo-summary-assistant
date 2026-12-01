/**
 * 清单式批量导入确认。
 *
 * 目录多的时候「点一下就开始读」风险很高：用户看不到自己选了哪几个、哪些其实已经导入过。
 * 这里把每一项摊开（正文文件、附件数、导出时间、是否已导入），逐项可勾选，
 * 还可以决定导入后是否自动生成摘要并同步；执行中就地把每一行的状态和进度显示出来。
 */
import { Fragment } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Clock3,
  FolderOpen,
  Images,
  Loader2,
  Sparkles,
  X
} from 'lucide-react';
import { cn, ghostButtonClass, glassCardClass, primaryButtonClass } from '@convo/ui';
import { batchProgress, type BatchItem, type BatchItemStatus } from '../services/importBatch';

interface ImportBatchDialogProps {
  open: boolean;
  items: BatchItem[];
  running: boolean;
  autoSummary: boolean;
  onToggleAutoSummary: (value: boolean) => void;
  onToggle: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  onConfirm: () => void;
  onClose: () => void;
  /** 导入过程中也能顺手生成可打印的货品清单。 */
  onOpenGoodsList?: () => void;
}

const statusMeta: Record<BatchItemStatus, { label: string; color: string; icon: typeof Clock3 } | null> = {
  pending: null,
  running: { label: '导入中', color: 'text-[#4F6BFF]', icon: Loader2 },
  done: { label: '已导入', color: 'text-[#16A34A]', icon: CheckCircle2 },
  failed: { label: '失败', color: 'text-[#DC2626]', icon: AlertCircle },
  skipped: { label: '已跳过', color: 'text-[#9CA3AF]', icon: Clock3 }
};

function formatTime(seconds: number): string {
  if (!seconds) return '';
  return new Date(seconds * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export default function ImportBatchDialog({
  open,
  items,
  running,
  autoSummary,
  onToggleAutoSummary,
  onToggle,
  onToggleAll,
  onConfirm,
  onClose,
  onOpenGoodsList
}: ImportBatchDialogProps) {
  if (!open) return null;
  const checked = items.filter((item) => item.checked);
  const imported = items.filter((item) => item.alreadyImported).length;
  const attachments = checked.reduce((total, item) => total + item.mediaCount, 0);
  const progress = batchProgress(items);
  const allChecked = items.length > 0 && checked.length === items.length;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#111827]/30 p-4 backdrop-blur-sm">
      <div
        className={`${glassCardClass} flex max-h-[86vh] w-full max-w-2xl flex-col p-6`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-import-title"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#4F6BFF] to-[#2DD4BF] text-white shadow-glow">
              <FolderOpen size={20} />
            </span>
            <div>
              <h3 id="batch-import-title" className="text-base font-semibold text-[#1F2937]">
                {running ? '批量导入进行中' : '确认批量导入清单'}
              </h3>
              <p className="mt-0.5 text-xs text-[#9CA3AF]">
                {running
                  ? `已处理 ${progress.done + progress.failed} / ${progress.total} 项，可关闭窗口在后台继续`
                  : `本机共 ${items.length} 个导出目录，逐项核对后再加入执行队列`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#4F6BFF]/5"
            aria-label={running ? '关闭窗口，后台继续导入' : '关闭'}
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full bg-[#4F6BFF]/10 px-2.5 py-1 font-medium text-[#4F6BFF]">
            已选 {checked.length} / {items.length}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-[#2DD4BF]/12 px-2.5 py-1 text-[#0F766E]">
            <Images size={12} /> 附件合计 {attachments} 个
          </span>
          {imported > 0 && (
            <span className="rounded-full bg-[#F3F4F6] px-2.5 py-1 text-[#6B7280]">
              {imported} 项导入过，默认不重复勾选
            </span>
          )}
          {running && (
            <span className="rounded-full bg-[#4F6BFF]/10 px-2.5 py-1 font-medium text-[#4F6BFF]">
              {progress.percent}%
            </span>
          )}
        </div>

        {running && (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#4F6BFF]/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#4F6BFF] to-[#2DD4BF] transition-all duration-500"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
        )}

        {!running && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-[#4B5563] hover:border-[#4F6BFF]/40 hover:text-[#4F6BFF]"
              onClick={() => onToggleAll(!allChecked)}
            >
              {allChecked ? '全不选' : '全选'}
            </button>
            <button
              type="button"
              className="rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-[#4B5563] hover:border-[#4F6BFF]/40 hover:text-[#4F6BFF]"
              onClick={() => onToggleAll(false)}
            >
              清空勾选
            </button>
            <span className="text-[11px] text-[#9CA3AF]">
              同一对象每导出一次就多一个目录，导入时会自动合并成一条会话；已导入过的仍可手动勾选。
            </span>
          </div>
        )}

        <div className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          {items.length === 0 && (
            <p className="rounded-xl border border-dashed border-[#4F6BFF]/15 p-4 text-center text-sm text-[#9CA3AF]">
              本机还没有可导入的导出目录。
            </p>
          )}
          {items.map((item, index) => {
            const meta = statusMeta[item.status];
            const Icon = meta?.icon;
            const previous = index > 0 ? items[index - 1] : undefined;
            const startsGroup = !previous || previous.groupKey !== item.groupKey;
            return (
              <Fragment key={item.id}>
              {startsGroup && (
                <div className="flex flex-wrap items-center gap-2 px-1 pt-1.5">
                  <span className="text-[12px] font-semibold text-[#1F2937]">{item.groupLabel}</span>
                  {item.groupCount > 1 ? (
                    <span className="rounded-full bg-[#F59E0B]/12 px-2 py-0.5 text-[10.5px] text-[#B45309]">
                      导出过 {item.groupCount} 次 · 合并为 1 条会话
                    </span>
                  ) : (
                    <span className="text-[10.5px] text-[#9CA3AF]">1 个导出目录</span>
                  )}
                </div>
              )}
              <label
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-xl border bg-white/70 p-3 transition',
                  item.checked ? 'border-[#4F6BFF]/45 bg-[#4F6BFF]/5' : 'border-[#E5E7EB]',
                  running && 'cursor-default opacity-95'
                )}
              >
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 shrink-0 accent-[#4F6BFF]"
                  checked={item.checked}
                  disabled={running}
                  onChange={() => onToggle(item.id)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-[#1F2937]">{item.name}</span>
                    {item.groupCount > 1 && (
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px]',
                          item.groupIndex === 1
                            ? 'bg-[#4F6BFF]/10 text-[#4F6BFF]'
                            : 'bg-[#F3F4F6] text-[#6B7280]'
                        )}
                      >
                        {item.groupIndex === 1 ? '最新一次' : `较早快照 ${item.groupIndex}/${item.groupCount}`}
                      </span>
                    )}
                    {item.alreadyImported && (
                      <span className="rounded-full bg-[#F3F4F6] px-2 py-0.5 text-[11px] text-[#6B7280]">
                        已导入过
                      </span>
                    )}
                    {meta && Icon && (
                      <span className={cn('inline-flex items-center gap-1 text-[11px] font-medium', meta.color)}>
                        <Icon size={12} className={item.status === 'running' ? 'animate-spin' : undefined} />
                        {meta.label}
                        {typeof item.imported === 'number' && item.imported > 0 && ` · ${item.imported} 条会话`}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[#9CA3AF]">{item.path}</p>
                  <p className="mt-0.5 text-[11px] text-[#6B7280]">
                    {item.textFile || '无正文文件'}
                    {` · 附件 ${item.mediaCount} 个`}
                    {item.modified > 0 && ` · 导出于 ${formatTime(item.modified)}`}
                    {item.summarySynced && ' · 摘要已同步'}
                  </p>
                  {item.message && (
                    <p
                      className={cn(
                        'mt-1 text-[11px]',
                        item.status === 'failed' ? 'text-[#B91C1C]' : 'text-[#16A34A]'
                      )}
                    >
                      {item.message}
                    </p>
                  )}
                </div>
              </label>
              </Fragment>
            );
          })}
        </div>

        <div className="mt-4 flex flex-col gap-3 border-t border-[#E5E7EB]/70 pt-4">
          <label className="flex items-start gap-2.5 rounded-xl bg-[#7C5CFF]/8 px-3 py-2.5">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#7C5CFF]"
              checked={autoSummary}
              disabled={running}
              onChange={(event) => onToggleAutoSummary(event.target.checked)}
            />
            <span className="text-xs leading-5 text-[#4B5563]">
              <span className="inline-flex items-center gap-1 font-medium text-[#1F2937]">
                <Sparkles size={12} className="text-[#7C5CFF]" /> 导入后自动生成摘要并同步
              </span>
              <br />
              每导入一条会话，就在本机生成结构化摘要、切片索引并写入同步队列；不联网、不上传。
            </span>
          </label>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[11px] leading-5 text-[#9CA3AF]">
              只在本机读取所选目录与 media/、files/ 一层，不递归、不上传；媒体写入本机媒体库。
            </p>
            <div className="flex shrink-0 gap-2">
              {onOpenGoodsList && (
                <button
                  type="button"
                  className={ghostButtonClass}
                  onClick={onOpenGoodsList}
                  title="把已导入会话里的订货量整理成可打印清单"
                >
                  <ClipboardList size={15} /> 货品清单
                </button>
              )}
              <button type="button" className={ghostButtonClass} onClick={onClose}>
                {running ? '后台继续' : '取消'}
              </button>
              <button
                type="button"
                className={primaryButtonClass}
                onClick={onConfirm}
                disabled={running || checked.length === 0}
              >
                {running ? `导入中 ${progress.done + progress.failed}/${progress.total}` : `确认导入 ${checked.length} 项`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
