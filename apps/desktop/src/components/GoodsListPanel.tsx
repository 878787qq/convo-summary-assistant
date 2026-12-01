/**
 * 货品清单选择面板。
 *
 * 它同时承担「全局计数」和「选哪些」两件事：把所有已导入会话里能抽出货品的挑出来，
 * 告诉用户一共有几条、共几项货品，再让他最多勾 50 条合并成一份可打印清单。
 * 备注默认留空（清单上不打印日期），勾选后可逐条填「送货地址」「到货时间」等。
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ListChecks, Printer, X } from 'lucide-react';
import { cn, ghostButtonClass, glassCardClass, primaryButtonClass } from '@convo/ui';
import type { ConversationRecord } from '@convo/shared';
import {
  buildGoodsLists,
  formatAmount,
  GOODS_LIST_MAX,
  type GoodsList
} from '../services/goodsList';
import type { GoodsSelection } from '../services/goodsSelection';

interface GoodsListPanelProps {
  open: boolean;
  records: ConversationRecord[];
  /** 从会话页打开时，自动勾选当前会话。 */
  focusRecordId?: string;
  /** 上次确认过的选择：重新打开面板时回显，不清空用户已勾的会话。 */
  initialSelection?: GoodsSelection;
  onClose: () => void;
  onPreview: (lists: GoodsList[], remarks: Record<string, string>) => void;
}

export default function GoodsListPanel({
  open,
  records,
  focusRecordId,
  initialSelection,
  onClose,
  onPreview
}: GoodsListPanelProps) {
  const lists = useMemo(() => (open ? buildGoodsLists(records) : []), [open, records]);
  const [selected, setSelected] = useState<string[]>([]);
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const [limitHit, setLimitHit] = useState(false);

  useEffect(() => {
    if (!open) return;
    const valid = new Set(lists.map((list) => list.recordId));
    // 回显上次勾选，剔除已经不存在的会话；从会话页点进来时把当前会话顶到最前，
    // 但不覆盖用户之前选的其他会话——否则「再补一条」会把手上的选择清空。
    const keep = (initialSelection?.recordIds ?? []).filter((id) => valid.has(id));
    if (focusRecordId && valid.has(focusRecordId) && !keep.includes(focusRecordId)) {
      keep.unshift(focusRecordId);
    }
    setSelected(keep.slice(0, GOODS_LIST_MAX));
    setRemarks({ ...(initialSelection?.remarks ?? {}) });
    setLimitHit(false);
  }, [open, focusRecordId, records]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const totalItems = lists.reduce((sum, list) => sum + list.items.length, 0);
  const selectedLists = lists.filter((list) => selected.includes(list.recordId));
  const selectedItems = selectedLists.reduce((sum, list) => sum + list.items.length, 0);

  const toggle = (recordId: string) => {
    setLimitHit(false);
    setSelected((current) => {
      if (current.includes(recordId)) return current.filter((id) => id !== recordId);
      if (current.length >= GOODS_LIST_MAX) {
        setLimitHit(true);
        return current;
      }
      return [...current, recordId];
    });
  };

  const selectFirst = () => {
    setLimitHit(false);
    setSelected(lists.slice(0, GOODS_LIST_MAX).map((list) => list.recordId));
  };

  const confirm = () => {
    if (selectedLists.length === 0) return;
    onPreview(
      selectedLists.map((list) => ({
        ...list,
        remark: (remarks[list.recordId] ?? list.remark).trim()
      })),
      remarks
    );
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#111827]/35 p-4 backdrop-blur-sm">
      <div
        className={`${glassCardClass} flex max-h-[88vh] w-full max-w-3xl flex-col p-6`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="goods-list-title"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#4F6BFF] to-[#2DD4BF] text-white shadow-glow">
              <ListChecks size={20} />
            </span>
            <div>
              <h3 id="goods-list-title" className="text-base font-semibold text-[#1F2937]">
                货品清单
              </h3>
              <p className="mt-0.5 text-xs text-[#9CA3AF]">
                从已导入会话里识别「货品 + 数量」，勾选后合并成一份可打印清单
              </p>
            </div>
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

        <div className="mt-4 grid grid-cols-3 gap-3">
          <div className="rounded-xl border border-[#E5E7EB] bg-white/70 px-3 py-2.5">
            <p className="text-lg font-semibold text-[#1F2937]">{lists.length}</p>
            <p className="text-[11px] text-[#9CA3AF]">可生成清单的会话</p>
          </div>
          <div className="rounded-xl border border-[#E5E7EB] bg-white/70 px-3 py-2.5">
            <p className="text-lg font-semibold text-[#1F2937]">{totalItems}</p>
            <p className="text-[11px] text-[#9CA3AF]">识别到的货品项</p>
          </div>
          <div className="rounded-xl border border-[#4F6BFF]/25 bg-[#4F6BFF]/6 px-3 py-2.5">
            <p className="text-lg font-semibold text-[#4F6BFF]">
              {selected.length}
              <span className="text-xs font-normal text-[#6B7280]"> / {GOODS_LIST_MAX}</span>
            </p>
            <p className="text-[11px] text-[#6B7280]">已选会话 · {selectedItems} 项货品</p>
          </div>
        </div>

        {lists.length === 0 && (
          <p className="mt-4 rounded-xl border border-dashed border-[#4F6BFF]/20 p-6 text-center text-sm text-[#9CA3AF]">
            还没有会话能识别出货品。导入带订货数量的聊天记录后，这里会自动出现。
          </p>
        )}

        {lists.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={selectFirst}
              className="rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-[#4B5563] hover:border-[#4F6BFF]/40 hover:text-[#4F6BFF]"
            >
              选中前 {Math.min(GOODS_LIST_MAX, lists.length)} 条
            </button>
            <button
              type="button"
              onClick={() => setSelected([])}
              className="rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-[#4B5563] hover:border-[#4F6BFF]/40 hover:text-[#4F6BFF]"
            >
              清空
            </button>
            <span className="text-[11px] text-[#9CA3AF]">
              一次最多 {GOODS_LIST_MAX} 条会话合并，超出请分两次生成。
            </span>
            {limitHit && (
              <span className="text-[11px] font-medium text-[#B45309]">
                已到 {GOODS_LIST_MAX} 条上限，先取消一条再选。
              </span>
            )}
          </div>
        )}

        <div className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          {lists.map((list) => {
            const checked = selected.includes(list.recordId);
            const remark = remarks[list.recordId] ?? list.remark;
            const preview = list.items.slice(0, 4).map((item) => `${item.name} ${formatAmount(item)}`);
            return (
              <div
                key={list.recordId}
                className={cn(
                  'rounded-xl border bg-white/70 p-3 transition',
                  checked ? 'border-[#4F6BFF]/45 bg-[#4F6BFF]/5' : 'border-[#E5E7EB]'
                )}
              >
                <label className="flex cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 shrink-0 accent-[#4F6BFF]"
                    checked={checked}
                    onChange={() => toggle(list.recordId)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-[#1F2937]">{list.title}</span>
                      <span className="rounded-full bg-[#2DD4BF]/12 px-2 py-0.5 text-[11px] text-[#0F766E]">
                        {list.items.length} 项
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-5 text-[#6B7280]">
                      {preview.join(' · ')}
                      {list.items.length > preview.length ? ' …' : ''}
                    </p>
                  </div>
                </label>
                {checked && (
                  <div className="mt-2 flex items-center gap-2 pl-7">
                    <span className="shrink-0 text-[11px] text-[#9CA3AF]">备注</span>
                    <input
                      className="w-full rounded-lg border border-[#4F6BFF]/15 bg-white/90 px-2.5 py-1.5 text-xs text-[#1F2937] outline-none focus:border-[#4F6BFF]/45"
                      value={remark}
                      placeholder="打印在标题下方的小字，例如送货地址、到货时间"
                      onChange={(event) =>
                        setRemarks((current) => ({ ...current, [list.recordId]: event.target.value }))
                      }
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex items-center justify-between gap-3 border-t border-[#E5E7EB]/70 pt-4">
          <p className="text-[11px] leading-5 text-[#9CA3AF]">
            只取「数字 + 斤/箱/瓶/袋…」的订货量，价格、抹零、包装规格不会被当成数量。
          </p>
          <div className="flex shrink-0 gap-2">
            <button type="button" className={ghostButtonClass} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className={primaryButtonClass}
              onClick={confirm}
              disabled={selectedLists.length === 0}
            >
              <Printer size={16} /> 进入预览（{selectedLists.length}）
              <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
