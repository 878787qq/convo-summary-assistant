/**
 * 智能体界面的多轮对话持久化。
 *
 * 与知识库问答的历史分开存：那边是「提问记录」，这边是「工作台会话」，
 * 混在一起用户会分不清哪条对话属于哪个入口。结构做严格校验，坏数据丢弃重建。
 */
import type { TabKey } from '../components/AppShell';

const STORAGE_KEY = 'convo-agent-conversations-v1';
const MAX_CONVERSATIONS = 20;
const MAX_MESSAGES = 120;

/** 助手回复里的落地按钮：点它才切到自己操作的那个页签。 */
export interface AgentEntryAction {
  label: string;
  tab: TabKey;
}

/** 指代不明时的可点击选项。 */
export interface AgentEntryChoice {
  label: string;
  value: string;
}

export interface AgentEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  action?: AgentEntryAction;
  choices?: AgentEntryChoice[];
}

export interface AgentConversation {
  id: string;
  title: string;
  at: number;
  messages: AgentEntry[];
}

function storage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function isAction(value: unknown): value is AgentEntryAction {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AgentEntryAction).label === 'string' &&
    typeof (value as AgentEntryAction).tab === 'string'
  );
}

function isChoice(value: unknown): value is AgentEntryChoice {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AgentEntryChoice).label === 'string' &&
    typeof (value as AgentEntryChoice).value === 'string'
  );
}

function isEntry(value: unknown): value is AgentEntry {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as AgentEntry;
  if (typeof item.id !== 'string') return false;
  if (item.role !== 'user' && item.role !== 'assistant') return false;
  if (typeof item.text !== 'string') return false;
  if (typeof item.at !== 'number') return false;
  if (item.action !== undefined && !isAction(item.action)) return false;
  if (item.choices !== undefined && !(Array.isArray(item.choices) && item.choices.every(isChoice))) return false;
  return true;
}

function isConversation(value: unknown): value is AgentConversation {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as AgentConversation;
  if (typeof item.id !== 'string' || item.id === '') return false;
  if (typeof item.title !== 'string') return false;
  if (typeof item.at !== 'number') return false;
  if (!Array.isArray(item.messages) || !item.messages.every(isEntry)) return false;
  return true;
}

export function createAgentConversation(title = '新对话'): AgentConversation {
  return { id: makeId('chat'), title, at: Date.now(), messages: [] };
}

export function makeAgentEntry(
  role: AgentEntry['role'],
  text: string,
  extra: { action?: AgentEntryAction; choices?: AgentEntryChoice[] } = {}
): AgentEntry {
  return {
    id: makeId(role),
    role,
    text,
    at: Date.now(),
    ...(extra.action ? { action: extra.action } : {}),
    ...(extra.choices && extra.choices.length > 0 ? { choices: extra.choices } : {})
  };
}

/** 用第一句用户输入当标题，太长截断。 */
export function titleFromPrompt(text: string, max = 18): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean === '') return '新对话';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** 读取全部会话；缺省返回空数组，由调用方决定何时新建。 */
export function loadAgentConversations(): AgentConversation[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isConversation)
      .slice(0, MAX_CONVERSATIONS)
      .map((item) => ({ ...item, messages: item.messages.slice(-MAX_MESSAGES) }));
  } catch {
    return [];
  }
}

export function saveAgentConversations(conversations: AgentConversation[]): void {
  const store = storage();
  if (!store) return;
  try {
    const trimmed = conversations.slice(0, MAX_CONVERSATIONS).map((item) => ({
      ...item,
      messages: item.messages.slice(-MAX_MESSAGES)
    }));
    store.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // 存储不可用（隐私模式/超额）时静默降级：界面仍可用，只是不落盘。
  }
}

/** 把会话压成模型可读的多轮上下文。 */
export function buildAgentTurns(
  conversation: AgentConversation | undefined,
  maxTurns = 6
): Array<{ role: 'user' | 'assistant'; content: string }> {
  if (!conversation) return [];
  return conversation.messages
    .slice(-maxTurns * 2)
    .map((entry) => ({ role: entry.role, content: entry.text }));
}
