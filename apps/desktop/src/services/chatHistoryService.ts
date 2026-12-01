/**
 * 知识库问答的对话历史持久化。
 *
 * 用 localStorage 保存，切换界面（组件卸载/重挂载）不会清空对话；
 * 只在用户主动点「清空对话」时删除。结构做严格校验，坏数据一律丢弃重建。
 */
import type { Citation } from '@convo/shared';

const STORAGE_KEY = 'convo-knowledge-chat-history-v1';
const MAX_MESSAGES = 200;

export interface ClarificationOption {
  label: string;
  value: string;
}

export interface StoredChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  citations?: Citation[];
  confidence?: number;
  /** 指代不明时 agent 给出的可点击选项；点击后把 value 当作新问题提交。 */
  clarificationOptions?: ClarificationOption[];
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && Boolean(window.localStorage);
}

function isCitation(value: unknown): value is Citation {
  return typeof value === 'object' && value !== null &&
    typeof (value as Citation).segmentId === 'string' &&
    typeof (value as Citation).quote === 'string';
}

function isClarificationOption(value: unknown): value is ClarificationOption {
  return typeof value === 'object' && value !== null &&
    typeof (value as ClarificationOption).label === 'string' &&
    typeof (value as ClarificationOption).value === 'string';
}

function isStoredMessage(value: unknown): value is StoredChatMessage {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as StoredChatMessage;
  if (typeof item.id !== 'number') return false;
  if (item.role !== 'user' && item.role !== 'assistant') return false;
  if (typeof item.text !== 'string') return false;
  if (item.citations !== undefined && !(Array.isArray(item.citations) && item.citations.every(isCitation))) return false;
  if (item.confidence !== undefined && typeof item.confidence !== 'number') return false;
  if (item.clarificationOptions !== undefined &&
      !(Array.isArray(item.clarificationOptions) && item.clarificationOptions.every(isClarificationOption))) return false;
  return true;
}

/** 读取历史；缺失或损坏时返回空数组（由调用方补欢迎语）。 */
export function loadChatHistory(): StoredChatMessage[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredMessage).slice(-MAX_MESSAGES);
  } catch {
    return [];
  }
}

/** 覆盖写入；只保留最近 MAX_MESSAGES 条，避免无限增长。 */
export function saveChatHistory(messages: StoredChatMessage[]): void {
  if (!hasStorage()) return;
  try {
    const trimmed = messages.slice(-MAX_MESSAGES);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // 存储不可用（隐私模式/超额）时静默降级，界面仍可用，仅不持久化。
  }
}

export function clearChatHistory(): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 忽略清理失败
  }
}

/** 把最近若干轮对话拼成模型可读的多轮上下文。 */
export function buildConversationTurns(messages: StoredChatMessage[], maxTurns = 6): Array<{ role: 'user' | 'assistant'; content: string }> {
  return messages
    .filter((message) => message.role === 'user' || (message.role === 'assistant' && !message.text.startsWith('你好，我可以基于')))
    .slice(-maxTurns * 2)
    .map((message) => ({ role: message.role, content: message.text }));
}
