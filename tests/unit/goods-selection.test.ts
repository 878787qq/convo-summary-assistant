import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearGoodsSelection,
  loadGoodsSelection,
  resolveGoodsSelection,
  saveGoodsSelection,
  selectionFromLists,
  staleSelectionCount
} from '../../apps/desktop/src/services/goodsSelection';
import { GOODS_LIST_MAX, type GoodsList } from '../../apps/desktop/src/services/goodsList';

class MemoryStorage {
  private map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

function makeList(recordId: string, title: string, itemCount = 2, remark = ''): GoodsList {
  return {
    recordId,
    title,
    remark,
    items: Array.from({ length: itemCount }, (_, index) => ({
      name: `${title}货品${index + 1}`,
      amount: String(index + 1),
      unit: '斤'
    })),
    scanned: 5
  };
}

/** 5 份清单、22 项货品，对应截图里的那次选择。 */
const five = [
  makeList('r1', '川香阁火锅', 6),
  makeList('r2', '粤港茶餐厅', 4),
  makeList('r3', '老街烧烤摊', 5),
  makeList('r4', '好再来快餐店', 4),
  makeList('r5', '邻里小卖部', 3)
];
/** 同一批会话再加上没被选中的 5 份，合计 10 份 / 44 项。 */
const all = [
  ...five,
  makeList('r6', '湘菜馆', 4),
  makeList('r7', '社区便利店', 4),
  makeList('r8', '西北面馆', 4),
  makeList('r9', '美食城档口', 5),
  makeList('r10', '早市摊位', 5)
];

describe('货品清单的已选状态', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage());
  });

  it('没存过时返回空选择', () => {
    expect(loadGoodsSelection()).toEqual({ recordIds: [], remarks: {} });
  });

  it('保存后能原样读回', () => {
    saveGoodsSelection({ recordIds: ['r2', 'r1'], remarks: { r1: '明早送到后门' } });
    expect(loadGoodsSelection()).toEqual({ recordIds: ['r2', 'r1'], remarks: { r1: '明早送到后门' } });
  });

  it('清空后回到空选择', () => {
    saveGoodsSelection({ recordIds: ['r1'], remarks: {} });
    clearGoodsSelection();
    expect(loadGoodsSelection().recordIds).toEqual([]);
  });

  it('数据损坏或格式不对时降级成空选择，不影响启动', () => {
    localStorage.setItem('convo-goods-selection-v1', '{不是 JSON');
    expect(loadGoodsSelection().recordIds).toEqual([]);

    localStorage.setItem('convo-goods-selection-v1', JSON.stringify({ recordIds: 'r1', remarks: 3 }));
    expect(loadGoodsSelection()).toEqual({ recordIds: [], remarks: {} });
  });

  it('去重并按上限截断，避免存进异常记录', () => {
    const ids = Array.from({ length: GOODS_LIST_MAX + 8 }, (_, index) => `r${index}`);
    saveGoodsSelection({ recordIds: [...ids, 'r0'], remarks: {} });
    const loaded = loadGoodsSelection();
    expect(loaded.recordIds).toHaveLength(GOODS_LIST_MAX);
    expect(new Set(loaded.recordIds).size).toBe(GOODS_LIST_MAX);
  });
});

describe('打印只取已勾选的清单', () => {
  it('选 5 份就只还原 5 份，不会把另外 5 份带进预览', () => {
    const selection = selectionFromLists(five);
    const resolved = resolveGoodsSelection(all, selection);
    expect(resolved).toHaveLength(5);
    expect(resolved.map((list) => list.recordId)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    expect(resolved.reduce((sum, list) => sum + list.items.length, 0)).toBe(22);
  });

  it('保持用户勾选的顺序，而不是原始会话顺序', () => {
    const resolved = resolveGoodsSelection(all, { recordIds: ['r4', 'r1', 'r9'], remarks: {} });
    expect(resolved.map((list) => list.recordId)).toEqual(['r4', 'r1', 'r9']);
  });

  it('会话被删或不再有货品时剔除该条，份数不会膨胀', () => {
    const remaining = [five[0], five[1]];
    const resolved = resolveGoodsSelection(remaining, selectionFromLists(five));
    expect(resolved.map((list) => list.recordId)).toEqual(['r1', 'r2']);
    expect(staleSelectionCount(remaining, selectionFromLists(five))).toBe(3);
  });

  it('一个都还原不出来时返回空数组，交给界面去重新勾选', () => {
    expect(resolveGoodsSelection([], selectionFromLists(five))).toEqual([]);
    expect(resolveGoodsSelection(all, { recordIds: [], remarks: {} })).toEqual([]);
  });

  it('备注以用户改过的为准，没有备注的沿用清单默认值', () => {
    const resolved = resolveGoodsSelection(all, {
      recordIds: ['r1', 'r2'],
      remarks: { r1: '送到后门，早上 7 点前' }
    });
    expect(resolved[0].remark).toBe('送到后门，早上 7 点前');
    expect(resolved[1].remark).toBe('');
  });
});

describe('从清单生成已选状态', () => {
  it('只记会话 ID 与非空备注，不保存货品内容', () => {
    const selection = selectionFromLists([
      makeList('r1', '川香阁火锅', 2, '下午三点前'),
      makeList('r2', '粤港茶餐厅', 2, '   ')
    ]);
    expect(selection.recordIds).toEqual(['r1', 'r2']);
    expect(selection.remarks).toEqual({ r1: '下午三点前' });
    expect(JSON.stringify(selection)).not.toContain('川香阁火锅货品1');
  });
});
