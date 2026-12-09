import { beforeEach, describe, expect, it } from 'vitest';
import { loadUiMode, planTabJump, saveUiMode } from '../../apps/desktop/src/services/uiMode';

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

describe('操作方式记忆', () => {
  it('默认是自己操作', () => {
    expect(loadUiMode()).toBe('manual');
  });

  it('切到智能体后能记住', () => {
    saveUiMode('agent');
    expect(loadUiMode()).toBe('agent');
    saveUiMode('manual');
    expect(loadUiMode()).toBe('manual');
  });

  it('存了怪值也不崩，回退到自己操作', () => {
    (globalThis as unknown as { localStorage: MemoryStorage }).localStorage.setItem('convo-ui-mode-v1', 'robot');
    expect(loadUiMode()).toBe('manual');
  });
});

describe('跳页时的模式处理', () => {
  it('智能体模式跳页必须切回自己操作，否则页签是隐藏的', () => {
    expect(planTabJump('agent')).toEqual({ mode: 'manual', switched: true });
  });

  it('本来就在自己操作时不切模式，也不打扰用户', () => {
    expect(planTabJump('manual')).toEqual({ mode: 'manual', switched: false });
  });
});
