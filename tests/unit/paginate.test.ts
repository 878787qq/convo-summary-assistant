import { describe, expect, it } from 'vitest';
import {
  clampPage,
  pageCountOf,
  pageOfIndex,
  pageWindow,
  paginate,
  safePageSize
} from '../../apps/desktop/src/services/paginate';

const list = (total: number) => Array.from({ length: total }, (_, index) => index + 1);

describe('每页条数兜底', () => {
  it('0、负数、NaN 都按 1 条处理，避免除零', () => {
    expect(safePageSize(0)).toBe(1);
    expect(safePageSize(-5)).toBe(1);
    expect(safePageSize(Number.NaN)).toBe(1);
    expect(safePageSize(2.9)).toBe(2);
  });
});

describe('总页数', () => {
  it('整除与不整除都正确', () => {
    expect(pageCountOf(20, 8)).toBe(3);
    expect(pageCountOf(16, 8)).toBe(2);
  });

  it('空列表也算 1 页，界面显示 1 / 1 而不是 1 / 0', () => {
    expect(pageCountOf(0, 8)).toBe(1);
  });
});

describe('页码纠正', () => {
  it('超出范围夹到最后一页，小于 1 夹到第 1 页', () => {
    expect(clampPage(9, 20, 8)).toBe(3);
    expect(clampPage(0, 20, 8)).toBe(1);
    expect(clampPage(-3, 20, 8)).toBe(1);
  });

  it('非法页码退回第 1 页', () => {
    expect(clampPage(Number.NaN, 20, 8)).toBe(1);
    expect(clampPage(Number.POSITIVE_INFINITY, 20, 8)).toBe(1);
  });
});

describe('分页切片', () => {
  it('最后一页只返回剩余条数', () => {
    const { items, info } = paginate(list(20), 3, 8);
    expect(items).toEqual([17, 18, 19, 20]);
    expect(info).toMatchObject({ page: 3, pageCount: 3, start: 16, end: 20, total: 20 });
  });

  it('页码越界时按纠正后的页返回数据', () => {
    const { items, info } = paginate(list(20), 99, 8);
    expect(info.page).toBe(3);
    expect(items).toHaveLength(4);
  });

  it('空列表返回空数组且信息合法', () => {
    const { items, info } = paginate([], 1, 8);
    expect(items).toEqual([]);
    expect(info).toMatchObject({ page: 1, pageCount: 1, start: 0, end: 0, total: 0 });
  });
});

describe('数据下标换算页码', () => {
  it('选中项不在第 1 页时能算对它所属的页', () => {
    expect(pageOfIndex(0, 8)).toBe(1);
    expect(pageOfIndex(7, 8)).toBe(1);
    expect(pageOfIndex(8, 8)).toBe(2);
    expect(pageOfIndex(16, 8)).toBe(3);
  });

  it('非法下标退回第 1 页', () => {
    expect(pageOfIndex(-1, 8)).toBe(1);
    expect(pageOfIndex(Number.NaN, 8)).toBe(1);
  });
});

describe('页码按钮窗口', () => {
  it('页数少于上限时全部显示', () => {
    expect(pageWindow(1, 3)).toEqual([1, 2, 3]);
  });

  it('当前页居中，避免只显示一个孤零零的页码', () => {
    expect(pageWindow(1, 10)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(5, 10)).toEqual([3, 4, 5, 6, 7]);
    expect(pageWindow(10, 10)).toEqual([6, 7, 8, 9, 10]);
  });

  it('页码越界时按合法范围输出', () => {
    expect(pageWindow(99, 10)).toEqual([6, 7, 8, 9, 10]);
  });
});
