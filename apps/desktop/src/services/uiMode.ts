/**
 * 操作方式：自己操作（左侧页签）与智能体（对话 + 右侧功能栏）。
 *
 * 两种方式只是外壳不同，业务逻辑完全共用；因此模式只需要记在本地，
 * 下次打开软件仍停留在上次那种方式。
 */

export type UiMode = 'manual' | 'agent';

const STORAGE_KEY = 'convo-ui-mode-v1';

function storage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

/** 读取上次使用的模式；缺失或损坏时回到「自己操作」。 */
export function loadUiMode(): UiMode {
  const store = storage();
  if (!store) return 'manual';
  try {
    return store.getItem(STORAGE_KEY) === 'agent' ? 'agent' : 'manual';
  } catch {
    return 'manual';
  }
}

/**
 * 跳页时该怎么处理模式。
 *
 * 智能体模式下主区域渲染的是对话工作台，左侧页签整片隐藏；此时只改当前页签，
 * 用户看不到任何变化（「去会话页查看结果」点了像没反应就是这个原因）。
 * 所以凡是「跳到某个页面」都必须同时切回「自己操作」，并在真的切换时给一句提示。
 */
export function planTabJump(mode: UiMode): { mode: UiMode; switched: boolean } {
  if (mode === 'manual') return { mode, switched: false };
  return { mode: 'manual', switched: true };
}

export function saveUiMode(mode: UiMode): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, mode);
  } catch {
    // 隐私模式下写不进去就只用当前会话内的状态，不影响功能。
  }
}
