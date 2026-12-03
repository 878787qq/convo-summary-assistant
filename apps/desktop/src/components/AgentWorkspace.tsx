import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ClipboardList,
  Cpu,
  FileText,
  FolderOpen,
  Inbox,
  ListTodo,
  MessagesSquare,
  Plus,
  Printer,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  UserRound,
  Zap
} from 'lucide-react';
import { glassCardClass, inputClass } from '@convo/ui';
import {
  AGENT_ACTIONS,
  AGENT_GROUPS,
  resolveAgentIntent,
  type AgentAction,
  type AgentActionId
} from '../services/agentActions';
import type { AgentConversation, AgentEntry } from '../services/agentChatStore';
import { NAV_ITEMS, type TabKey } from './AppShell';

const ACTION_ICONS: Record<AgentActionId, typeof FileText> = {
  'import-file': FileText,
  'batch-dir': FolderOpen,
  'fetch-wechat': Inbox,
  summary: MessagesSquare,
  goods: ClipboardList,
  print: Printer,
  tasks: ListTodo,
  speaker: UserRound,
  bridge: Smartphone,
  backup: ShieldCheck
};

const ACTION_BADGE: Partial<Record<AgentActionId, string>> = {
  'fetch-wechat': '需本机确认',
  goods: '需勾选',
  print: '按已勾选',
  'batch-dir': '需确认'
};

interface AgentSidebarProps {
  conversations: AgentConversation[];
  activeId: string;
  onNew: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  /** 点「功能页面」里的页签：切到自己操作并停在该页。 */
  onOpenTab: (tab: TabKey) => void;
}

function formatWhen(at: number): string {
  const date = new Date(at);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const hh = `${date.getHours()}`.padStart(2, '0');
  const mm = `${date.getMinutes()}`.padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/**
 * 输入框记忆：按对话 id 存到 localStorage，切换页面/对话回来内容还在。
 * 只存文本与待执行动作 id，不存任何聊天内容以外的数据。
 */
interface AgentDraftState {
  key: string;
  text: string;
  actionId: AgentActionId | null;
}

function draftKeyOf(conversation: AgentConversation | undefined): string {
  return `convo-agent-draft-v1:${conversation?.id ?? 'new'}`;
}

function loadDraft(key: string): { text: string; actionId: AgentActionId | null } {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { text: '', actionId: null };
    const parsed = JSON.parse(raw) as { text?: unknown; actionId?: unknown };
    const actionId =
      typeof parsed.actionId === 'string' && AGENT_ACTIONS.some((action) => action.id === parsed.actionId)
        ? (parsed.actionId as AgentActionId)
        : null;
    return { text: typeof parsed.text === 'string' ? parsed.text : '', actionId };
  } catch {
    return { text: '', actionId: null };
  }
}

/** 智能体模式下的左侧栏：新建对话 + 最近对话 + 折叠的「功能页面」。 */
export function AgentSidebar({ conversations, activeId, onNew, onSelect, onDelete, onOpenTab }: AgentSidebarProps) {
  const [pagesOpen, setPagesOpen] = useState(false);

  return (
    <div className="mt-6 flex min-h-0 flex-1 flex-col">
      <button
        type="button"
        onClick={onNew}
        className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#4F6BFF]/20 bg-white/70 px-3 py-2.5 text-sm font-medium text-[#4F6BFF] transition hover:border-[#4F6BFF]/45 hover:bg-white"
      >
        <Plus size={15} /> 新建对话
      </button>

      <p className="mt-5 text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF]">最近对话</p>
      <div className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
        {conversations.length === 0 && (
          <p className="rounded-xl bg-white/50 px-3 py-2 text-xs leading-5 text-[#9CA3AF]">
            还没有对话。点上面「新建对话」，或者直接用右侧功能栏。
          </p>
        )}
        {conversations.map((conversation) => {
          const active = conversation.id === activeId;
          return (
            <div
              key={conversation.id}
              className={`group flex items-center gap-1 rounded-xl pr-1 transition ${
                active ? 'bg-gradient-to-r from-[#4F6BFF]/12 to-[#7C5CFF]/8' : 'hover:bg-white/70'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(conversation.id)}
                className={`min-w-0 flex-1 cursor-pointer rounded-xl px-2.5 py-2 text-left ${
                  active ? 'text-[#4F6BFF]' : 'text-[#4B5563]'
                }`}
              >
                <span className="block truncate text-[13px] font-medium">{conversation.title}</span>
                <span className="block text-[11px] text-[#9CA3AF]">{formatWhen(conversation.at)}</span>
              </button>
              <button
                type="button"
                onClick={() => onDelete(conversation.id)}
                title="删除这条对话"
                aria-label={`删除对话 ${conversation.title}`}
                className="cursor-pointer rounded-lg p-1 text-[#9CA3AF] opacity-0 transition group-hover:opacity-100 hover:bg-[#EF4444]/10 hover:text-[#EF4444]"
              >
                <Trash2 size={13} />
              </button>
            </div>
          );
        })}
      </div>

      <div className="mt-3 border-t border-[#4F6BFF]/10 pt-3">
        <button
          type="button"
          onClick={() => setPagesOpen((value) => !value)}
          aria-expanded={pagesOpen}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-1 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF] transition hover:text-[#4B5563]"
        >
          功能页面
          <ChevronDown size={13} className={`ml-auto transition-transform ${pagesOpen ? 'rotate-180' : ''}`} />
        </button>
        {pagesOpen && (
          <div className="mt-1 space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onOpenTab(item.key)}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] text-[#4B5563] transition hover:bg-white/70 hover:text-[#4F6BFF]"
                >
                  <Icon size={14} /> {item.label}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

interface AgentWorkspaceProps {
  conversation: AgentConversation | undefined;
  busy: boolean;
  llmRunning: boolean;
  onStartLlm: () => void;
  /** 自由输入：走完整的问答/指令处理。 */
  onAsk: (text: string) => void;
  /** 用户回车确认后真正执行（打开面板 / 拉目录 / 生成清单）。 */
  onAction: (action: AgentAction) => void;
  /** 前置条件不满足的动作：id → 禁用原因，界面据此置灰并说明原因。 */
  unavailable?: Partial<Record<AgentActionId, string>>;
}

const QUICK_ACTIONS: AgentActionId[] = ['tasks', 'summary', 'goods'];

function EntryBubble({
  entry,
  busy,
  onAsk
}: {
  entry: AgentEntry;
  busy: boolean;
  onAsk: (text: string) => void;
}) {
  const isUser = entry.role === 'user';
  return (
    <div className={`flex gap-3 ${isUser ? 'flex-row-reverse' : ''}`}>
      <span
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
          isUser ? 'bg-[#7C5CFF]/12 text-[#7C5CFF]' : 'bg-gradient-to-br from-[#4F6BFF]/14 to-[#2DD4BF]/14 text-[#4F6BFF]'
        }`}
      >
        {isUser ? <UserRound size={15} /> : <Sparkles size={15} />}
      </span>
      <div
        className={`max-w-[76%] rounded-2xl px-4 py-2.5 text-sm leading-6 ${
          isUser
            ? 'bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white'
            : 'border border-white/70 bg-white/75 text-[#4B5563]'
        }`}
      >
        <p className="whitespace-pre-wrap">{entry.text}</p>
        {entry.choices && entry.choices.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[#4F6BFF]/10 pt-2.5">
            {entry.choices.map((choice) => (
              <button
                key={choice.value}
                type="button"
                disabled={busy}
                onClick={() => onAsk(choice.value)}
                className="cursor-pointer rounded-full border border-[#4F6BFF]/25 bg-[#4F6BFF]/5 px-3 py-1 text-xs text-[#4F46E5] transition hover:bg-[#4F6BFF]/12 disabled:opacity-50"
              >
                {choice.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function AgentWorkspace({
  conversation,
  busy,
  llmRunning,
  onStartLlm,
  onAsk,
  onAction,
  unavailable
}: AgentWorkspaceProps) {
  const draftKey = draftKeyOf(conversation);
  const [draftState, setDraftState] = useState<AgentDraftState>(() => ({
    key: draftKey,
    ...loadDraft(draftKey)
  }));
  // 切换对话时换一份草稿；React 会在提交前重新渲染，不会把旧内容写到新 key。
  if (draftState.key !== draftKey) {
    setDraftState({ key: draftKey, ...loadDraft(draftKey) });
  }
  const draft = draftState.text;
  const pending = draftState.actionId
    ? AGENT_ACTIONS.find((action) => action.id === draftState.actionId) ?? null
    : null;
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const messages = conversation?.messages ?? [];

  useEffect(() => {
    try {
      localStorage.setItem(
        draftState.key,
        JSON.stringify({ text: draftState.text, actionId: draftState.actionId })
      );
    } catch {
      // 隐私模式或存储已满时忽略，输入框本身仍然可用。
    }
  }, [draftState]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, busy]);

  /**
   * 点功能按钮 = 把提示词填进输入框，**不执行**；用户按回车才算确认。
   * 不再有额外的「执行」按钮，减少一次多余点击。
   */
  const inject = (action: AgentAction) => {
    if (unavailable?.[action.id]) return;
    setDraftState((current) => ({ ...current, text: action.prompt, actionId: action.id }));
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  const submit = () => {
    const text = draft.trim();
    if (text === '' || busy) return;
    // 注入的动作原样回车，或手动输入同一条固定指令，都直接执行。
    const action = pending && text === pending.prompt.trim() ? pending : resolveAgentIntent(text);
    if (action) {
      if (unavailable?.[action.id]) return;
      setDraftState((current) => ({ ...current, text: '', actionId: null }));
      onAction(action);
      return;
    }
    setDraftState((current) => ({ ...current, text: '', actionId: null }));
    onAsk(text);
  };

  return (
    <div className="animate-fade-up grid gap-5 xl:grid-cols-[minmax(0,1fr)_272px]">
      <section className={`${glassCardClass} flex h-[calc(100vh-6.5rem)] min-h-[360px] flex-col overflow-hidden lg:h-[calc(100vh-7.5rem)]`}>
        <header className="flex items-center gap-2.5 border-b border-[#4F6BFF]/8 px-5 py-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white">
            <Sparkles size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-[#1F2937]">{conversation?.title ?? '新对话'}</p>
            <p className="truncate text-[11px] text-[#9CA3AF]">右侧按钮会把指令填进输入框，回车即执行</p>
          </div>
          {!llmRunning && (
            <button
              type="button"
              onClick={onStartLlm}
              title="只有自由提问需要本地模型；右侧按钮走确定性逻辑，不需要启动"
              className="shrink-0 cursor-pointer rounded-full bg-[#7C5CFF]/10 px-2.5 py-1 text-xs font-medium text-[#5B3FD6] transition hover:bg-[#7C5CFF]/18"
            >
              <Cpu size={12} /> 启动本地模型
            </button>
          )}
        </header>

        <div ref={listRef} className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {messages.length === 0 && (
            <div className="rounded-2xl border border-[#4F6BFF]/10 bg-white/55 p-4">
              <p className="text-sm font-semibold text-[#1F2937]">从这里开始</p>
              <p className="mt-1 text-xs leading-5 text-[#9CA3AF]">
                右侧功能栏的按钮会把指令填进输入框，按回车就执行；也可以直接在下面打字问我。
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {(['tasks', 'goods', 'bridge'] as AgentActionId[]).map((id) => {
                  const action = AGENT_ACTIONS.find((item) => item.id === id);
                  if (!action) return null;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => inject(action)}
                      className="cursor-pointer rounded-full border border-[#4F6BFF]/18 bg-white px-3 py-1.5 text-xs text-[#4B5563] transition hover:border-[#4F6BFF]/40 hover:text-[#4F6BFF]"
                    >
                      {action.prompt}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {messages.map((entry) => (
            <EntryBubble key={entry.id} entry={entry} busy={busy} onAsk={onAsk} />
          ))}
          {busy && (
            <div className="flex gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#4F6BFF]/10 text-[#4F6BFF]">
                <Sparkles size={15} className="animate-pulse" />
              </span>
              <div className="rounded-2xl border border-white/70 bg-white/70 px-4 py-2.5 text-sm text-[#9CA3AF]">
                正在执行…
              </div>
            </div>
          )}
        </div>

        <footer className="border-t border-[#4F6BFF]/8 px-4 py-3">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {QUICK_ACTIONS.map((id) => {
              const action = AGENT_ACTIONS.find((item) => item.id === id);
              if (!action) return null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => inject(action)}
                  disabled={Boolean(unavailable?.[action.id])}
                  className="cursor-pointer rounded-full bg-[#4F6BFF]/6 px-2.5 py-1 text-[11px] text-[#4F6BFF] transition hover:bg-[#4F6BFF]/12 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {action.label}
                </button>
              );
            })}
          </div>
          <div className="flex items-end gap-2">
            <input
              ref={inputRef}
              className={inputClass}
              value={draft}
              onChange={(event) => {
                // 用户一改字就退回自由输入；提交时仍会用固定指令再识别一次。
                setDraftState((current) => ({ ...current, text: event.target.value, actionId: null }));
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  submit();
                }
              }}
              placeholder="例如：今天有哪些待办 / 李琪骏说过什么 / 帮我生成货品清单"
              aria-label="给智能体发消息"
              disabled={busy}
            />
            <button
              type="button"
              onClick={submit}
              disabled={busy || draft.trim() === ''}
              title="发送（回车）"
              className="flex h-[42px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF] px-4 text-sm font-semibold text-white shadow-[0_8px_20px_rgba(79,107,255,0.22)] transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send size={15} /> 发送
            </button>
          </div>
        </footer>
      </section>

      <aside className={`${glassCardClass} flex h-[calc(100vh-6.5rem)] min-h-[360px] flex-col overflow-hidden p-0 lg:h-[calc(100vh-7.5rem)]`}>
        <div className="flex items-center gap-2 border-b border-[#4F6BFF]/8 px-4 py-3">
          <Zap size={14} className="text-[#F59E0B]" />
          <p className="text-sm font-semibold text-[#1F2937]">功能</p>
          <span className="ml-auto text-[10px] text-[#9CA3AF]">点一下填入，回车执行</span>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
          {AGENT_GROUPS.map((group) => (
            <div key={group}>
              <p className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[#9CA3AF]">{group}</p>
              <div className="mt-1.5 space-y-1">
                {AGENT_ACTIONS.filter((action) => action.group === group).map((action) => {
                  const Icon = ACTION_ICONS[action.id];
                  const blocked = unavailable?.[action.id];
                  const badge = blocked ? action.blockedLabel ?? '未就绪' : ACTION_BADGE[action.id];
                  return (
                    <button
                      key={action.id}
                      type="button"
                      onClick={() => inject(action)}
                      disabled={busy || Boolean(blocked)}
                      title={blocked ?? action.prompt}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2 text-left transition hover:bg-white/80 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#4F6BFF]/8 text-[#4F6BFF]">
                        <Icon size={14} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-[#1F2937]">{action.label}</span>
                        <span className="block truncate text-[10.5px] text-[#9CA3AF]">{action.hint}</span>
                      </span>
                      {badge && (
                        <span className="shrink-0 rounded-full bg-[#F59E0B]/12 px-1.5 py-0.5 text-[9.5px] font-medium text-[#B45309]">
                          {badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <p className="border-t border-[#4F6BFF]/8 px-4 py-2.5 text-[10.5px] leading-4 text-[#9CA3AF]">
          点按钮只把指令填进对话框；回车执行，不会仅凭一句话就删改数据。
        </p>
      </aside>
    </div>
  );
}
