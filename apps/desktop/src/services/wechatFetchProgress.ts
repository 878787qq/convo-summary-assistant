/**
 * 抓取窗口的进度口径。
 *
 * 微信导出核心是一次性把所选会话全部写完再返回，中间没有逐条回调；
 * 所以把「导出」算一步，每个会话的导入各算一步，合成一条用户能看懂的进度条。
 */
export type FetchChatState = 'pending' | 'running' | 'done' | 'failed';

export interface FetchProgressInput {
  totalChats: number;
  exportReady: boolean;
  states: Array<FetchChatState | undefined>;
  /** 抓取全部结束时直接拉满，避免最后一步刚好没算到 100%。 */
  finished?: boolean;
}

export interface FetchProgressView {
  total: number;
  finished: number;
  percent: number;
}

export function fetchProgress(input: FetchProgressInput): FetchProgressView {
  const total = Math.max(1, input.totalChats + 1);
  const imported = input.states.filter((state) => state === 'done' || state === 'failed').length;
  const finished = input.finished ? total : Math.min(total, (input.exportReady ? 1 : 0) + imported);
  return { total, finished, percent: Math.round((finished / total) * 100) };
}
