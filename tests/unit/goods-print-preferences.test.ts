import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearGoodsOutputDir,
  loadGoodsOutputDir,
  saveGoodsOutputDir
} from '../../apps/desktop/src/services/goodsPrintPreferences';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
  clear() { this.map.clear(); }
}

beforeEach(() => {
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();
});

describe('货品清单保存位置记忆', () => {
  it('没有记忆时返回空字符串', () => {
    expect(loadGoodsOutputDir()).toBe('');
  });

  it('用户改过的路径下次仍能读回', () => {
    saveGoodsOutputDir('F:\\Convo Insight 货品清单');
    expect(loadGoodsOutputDir()).toBe('F:\\Convo Insight 货品清单');
    saveGoodsOutputDir('D:\\货品清单');
    expect(loadGoodsOutputDir()).toBe('D:\\货品清单');
  });

  it('清空后恢复默认位置', () => {
    saveGoodsOutputDir('D:\\货品清单');
    clearGoodsOutputDir();
    expect(loadGoodsOutputDir()).toBe('');
  });

  it('存储内容损坏时不会崩溃', () => {
    localStorage.setItem('convo-goods-print-preferences-v1', '{not json');
    expect(loadGoodsOutputDir()).toBe('');
  });
});
