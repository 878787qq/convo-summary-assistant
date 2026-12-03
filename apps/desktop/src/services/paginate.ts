/**
 * 列表分页的纯逻辑。
 *
 * 为什么不直接在组件里 slice：
 * 1) 删除记录、切换筛选后 total 会变小，页码可能指到不存在的页，需要统一的纠正规则；
 * 2) 会话列表要「选中项在哪页就翻到哪页」，页码换算要能单测；
 * 3) 三个页面（会话、按人查发言、授权来源）规则一致，避免各写一遍 slice 边界。
 */

export interface PageInfo {
  /** 已纠正到合法范围的页码，从 1 开始。 */
  page: number;
  /** 总页数，无数据时也算 1 页，方便显示「1 / 1」。 */
  pageCount: number;
  /** 当前页第一条在完整列表里的下标（0 基）。 */
  start: number;
  /** 当前页结束后一位的下标，可直接给 slice 用。 */
  end: number;
  total: number;
}

/** 每页条数兜底：0、负数、NaN 都当 1，避免除零和死循环。 */
export function safePageSize(pageSize: number): number {
  if (!Number.isFinite(pageSize)) return 1;
  const size = Math.floor(pageSize);
  return size >= 1 ? size : 1;
}

export function pageCountOf(total: number, pageSize: number): number {
  const size = safePageSize(pageSize);
  const count = Math.ceil(Math.max(0, total) / size);
  return Math.max(1, count);
}

/** 把任意页码夹到 [1, pageCount]，非法值退回第 1 页。 */
export function clampPage(page: number, total: number, pageSize: number): number {
  const pageCount = pageCountOf(total, pageSize);
  if (!Number.isFinite(page)) return 1;
  return Math.min(Math.max(1, Math.trunc(page)), pageCount);
}

/** 第 index 条数据落在第几页（0 基下标）。 */
export function pageOfIndex(index: number, pageSize: number): number {
  const size = safePageSize(pageSize);
  if (!Number.isFinite(index) || index < 0) return 1;
  return Math.floor(index / size) + 1;
}

export function paginate<T>(items: T[], page: number, pageSize: number): { items: T[]; info: PageInfo } {
  const size = safePageSize(pageSize);
  const total = items.length;
  const pageCount = pageCountOf(total, size);
  const current = clampPage(page, total, size);
  const start = (current - 1) * size;
  const end = Math.min(start + size, total);
  return {
    items: items.slice(start, end),
    info: { page: current, pageCount, start, end, total }
  };
}

/**
 * 页码按钮窗口：当前页尽量居中，最多 maxButtons 个。
 * 页数很少时全部返回，界面上不会只显示一个孤零零的「3」。
 */
export function pageWindow(page: number, pageCount: number, maxButtons = 5): number[] {
  const count = Math.max(1, Math.trunc(pageCount));
  const limit = Math.max(1, Math.trunc(maxButtons));
  const current = Math.min(Math.max(1, Math.trunc(page)), count);
  if (count <= limit) return Array.from({ length: count }, (_, index) => index + 1);
  const half = Math.floor(limit / 2);
  let start = current - half;
  if (start < 1) start = 1;
  if (start + limit - 1 > count) start = count - limit + 1;
  return Array.from({ length: limit }, (_, index) => start + index);
}
