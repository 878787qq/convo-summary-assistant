/**
 * 「上次勾选了哪几条会话的货品清单」的本机记忆。
 *
 * 只存会话 ID 与用户填的备注，不存货品内容：会话有新消息时重新抽取，
 * 打印出来的永远是最新数据。这份选择是「生成打印文件」的唯一依据——
 * 不保存它，智能体侧的打印按钮就只能拿全部清单，会把 5 份打成 10 份。
 */
import { GOODS_LIST_MAX, type GoodsList } from './goodsList';

const STORAGE_KEY = 'convo-goods-selection-v1';

export interface GoodsSelection {
  /** 按用户勾选顺序排列的会话 ID。 */
  recordIds: string[];
  /** 会话 ID → 用户改过的备注（送货地址、到货时间等）。 */
  remarks: Record<string, string>;
}

export const EMPTY_GOODS_SELECTION: GoodsSelection = { recordIds: [], remarks: {} };

function sanitize(value: unknown): GoodsSelection {
  if (!value || typeof value !== 'object') return { recordIds: [], remarks: {} };
  const raw = value as { recordIds?: unknown; remarks?: unknown };
  const recordIds: string[] = [];
  if (Array.isArray(raw.recordIds)) {
    for (const id of raw.recordIds) {
      if (typeof id === 'string' && id !== '' && !recordIds.includes(id)) recordIds.push(id);
      if (recordIds.length >= GOODS_LIST_MAX) break;
    }
  }
  const remarks: Record<string, string> = {};
  if (raw.remarks && typeof raw.remarks === 'object') {
    for (const [key, text] of Object.entries(raw.remarks as Record<string, unknown>)) {
      if (typeof text === 'string' && text.trim() !== '') remarks[key] = text;
    }
  }
  return { recordIds, remarks };
}

export function loadGoodsSelection(): GoodsSelection {
  if (typeof localStorage === 'undefined') return { recordIds: [], remarks: {} };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { recordIds: [], remarks: {} };
    return sanitize(JSON.parse(raw));
  } catch {
    return { recordIds: [], remarks: {} };
  }
}

export function saveGoodsSelection(selection: GoodsSelection): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitize(selection)));
  } catch {
    // 隐私模式或空间不足时静默降级：本次会话仍可用，只是不跨启动记忆。
  }
}

export function clearGoodsSelection(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 同上。
  }
}

/** 面板点「进入预览」时，把已确认的清单转成可持久化的选择。 */
export function selectionFromLists(lists: GoodsList[]): GoodsSelection {
  return sanitize({
    recordIds: lists.map((list) => list.recordId),
    remarks: Object.fromEntries(
      lists
        .filter((list) => list.remark.trim() !== '')
        .map((list) => [list.recordId, list.remark])
    )
  });
}

/**
 * 用当前会话重建选中的清单。
 *
 * 会话被删、或不再识别出货品时，对应条目直接剔除，而不是报错或退回全量：
 * 打印预览里出现的份数必须等于用户在面板里看到并勾选的数量。
 */
export function resolveGoodsSelection(all: GoodsList[], selection: GoodsSelection): GoodsList[] {
  const byId = new Map(all.map((list) => [list.recordId, list]));
  const resolved: GoodsList[] = [];
  for (const id of selection.recordIds) {
    const list = byId.get(id);
    if (!list) continue;
    const remark = selection.remarks[id];
    resolved.push(remark === undefined ? list : { ...list, remark });
    if (resolved.length >= GOODS_LIST_MAX) break;
  }
  return resolved;
}

/** 选择里已经失效（会话被删/没有货品）的条数，用于提示用户重新勾选。 */
export function staleSelectionCount(all: GoodsList[], selection: GoodsSelection): number {
  const valid = new Set(all.map((list) => list.recordId));
  return selection.recordIds.filter((id) => !valid.has(id)).length;
}
