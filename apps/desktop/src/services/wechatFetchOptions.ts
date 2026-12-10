/**
 * agent 抓取窗口的选项记忆：只存本机 localStorage，不含消息正文、密钥或令牌。
 *
 * `includeMedia` 默认 true。语音和图片只有勾选这一项才会随会话一起导出，
 * 默认关闭时用户会看到满屏 `[语音]` `[图片]` 占位符，很容易误判成「语音坏了」。
 * 用户主动取消勾选后，记住该选择并在下次打开时恢复。
 */
const STORAGE_KEY = 'convo-wechat-fetch-options-v1';

export interface FetchOptions {
  /** 抓取时是否连同本机已缓存的图片/语音/视频/文件一起导出。 */
  includeMedia: boolean;
}

export const DEFAULT_FETCH_OPTIONS: FetchOptions = {
  includeMedia: true
};

export function loadFetchOptions(): FetchOptions {
  const defaults = DEFAULT_FETCH_OPTIONS;
  if (typeof localStorage === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<FetchOptions>;
    // 只有明确存了 false 才视为关闭；缺字段、脏数据都回落到「勾选」。
    return { includeMedia: parsed.includeMedia !== false };
  } catch {
    return defaults;
  }
}

export function saveFetchOptions(options: FetchOptions): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    // 隐私模式或配额不足时静默降级：本次会话仍然可用，只是不跨启动记忆。
  }
}
