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
import { AGENT_ACTIONS, AGENT_GROUPS, type AgentAction, type AgentActionId } from '../services/agentActions';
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
  /** 用户确认后真正执行（打开面板 / 拉目录 / 生成清单）。 */
  onAction: (action: AgentAction) => void;
  /** 回复里的「打开 X」：切到自己操作的对应页签。 */
  onOpenTab: (tab: TabKey) => void;
  /** 前置条件不满足的动作：id → 禁用原因，界面据此置灰并说明原因。 */
  unavailable?: Partial<Record<AgentActionId, string>>;
}

const QUICK_ACTIONS: AgentActionId[] = ['tasks', 'summary', 'goods'];

function EntryBubble({
  entry,
  busy,
  onAsk,
  onOpenTab
}: {
  entry: AgentEntry;
  busy: boolean;
  onAsk: (text: string) => void;
  onOpenTab: (tab: TabKey) => void;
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
        {entry.action && (
          <div className="mt-2.5 border-t border-[#4F6BFF]/10 pt-2.5">
            <button
              type="button"
              onClick={() => onOpenTab(entry.action!.tab)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#4F6BFF]/22 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#4F6BFF] transition hover:border-[#4F6BFF]/45 hover:bg-[#4F6BFF]/5"
            >
              {entry.action.label} →
            </button>
          </div>
        )}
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
  onOpenTab,
  unavailable
}: AgentWorkspaceProps) {
  const [draft, setDraft] = useState('');
  /** 点了功能按钮但还没确认的动作：只填进输入框，等用户点「执行」。 */
  const [pending, setPending] = useState<AgentAction | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const messages = conversation?.messages ?? [];

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, busy]);

  /**
   * 点功能按钮 = 把提示词填进输入框，**不执行**。
   * 之前是「点完立刻弹窗」，用户还没确认就跳出界面，容易误解成误触。
   */
  const inject = (action: AgentAction) => {
    if (unavailable?.[action.id]) return;
    setPending(action);
    setDraft(action.prompt);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  const runPending = () => {
    if (!pending) return;
    // 极少数情况：注入后货品清单被删了，这条动作已经不成立，别硬跑。
    if (unavailable?.[pending.id]) {
      setPending(null);
      return;
    }
    const action = pending;
    setPending(null);
    setDraft('');
    onAction(action);
  };

  const clearPending = () => {
    setPending(null);
    setDraft('');
  };

  const submit = () => {
    const text = draft.trim();
    if (text === '' || busy) return;
    if (pending && text === pending.prompt.trim()) {
      runPending();
      return;
    }
    setPending(null);
    setDraft('');
    onAsk(text);
  };

  /** 输入框内容仍等于注入的提示词时，发送按钮就是「执行」。 */
  const pendingReady = pending !== null && draft.trim() === pending.prompt.trim();

  return (
    <div className="animate-fade-up grid gap-5 xl:grid-cols-[minmax(0,1fr)_272px]">
      <section className={`${glassCardClass} flex h-[calc(100vh-8.5rem)] min-h-[520px] flex-col overflow-hidden`}>
        <header className="flex items-center gap-2.5 border-b border-[#4F6BFF]/8 px-5 py-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white">
            <Sparkles size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-[#1F2937]">{conversation?.title ?? '新对话'}</p>
            <p className="truncate text-[11px] text-[#9CA3AF]">右侧按钮先把话填进输入框，确认后再执行</p>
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
                右侧功能栏的按钮会把提示词填进输入框，你点「执行」才真正跑；也可以直接在下面打字问我。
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
            <EntryBubble key={entry.id} entry={entry} busy={busy} onAsk={onAsk} onOpenTab={onOpenTab} />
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
          {pending && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-3 py-2">
              <Zap size={13} className="shrink-0 text-[#B45309]" />
              <span className="text-[11.5px] font-medium text-[#92400E]">待执行：{pending.label}</span>
              <span className="text-[10.5px] text-[#B45309]/80">
                已填入下方输入框，确认后才会真正执行
              </span>
              <div className="ml-auto flex shrink-0 gap-1.5">
                <button
                  type="button"
                  onClick={clearPending}
                  className="cursor-pointer rounded-lg px-2 py-1 text-[11px] text-[#92400E] transition hover:bg-[#F59E0B]/15"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={runPending}
                  disabled={busy}
                  className="cursor-pointer rounded-lg bg-[#F59E0B] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#D97706] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  执行
                </button>
              </div>
            </div>
          )}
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
                const next = event.target.value;
                setDraft(next);
                // 用户改了这句话，就不再算「那一条待执行动作」，避免误执行。
                if (pending && next.trim() !== pending.prompt.trim()) setPending(null);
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
              title={pendingReady ? '确认并执行这条动作' : '发送给智能体'}
              className={`flex h-[42px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-4 text-sm font-semibold text-white shadow-[0_8px_20px_rgba(79,107,255,0.22)] transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-50 ${
                pendingReady
                  ? 'bg-gradient-to-r from-[#F59E0B] to-[#F97316]'
                  : 'bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF]'
              }`}
            >
              {pendingReady ? <Zap size={15} /> : <Send size={15} />}
              {pendingReady ? '执行' : '发送'}
            </button>
          </div>
        </footer>
      </section>

      <aside className={`${glassCardClass} flex h-[calc(100vh-8.5rem)] min-h-[520px] flex-col overflow-hidden p-0`}>
        <div className="flex items-center gap-2 border-b border-[#4F6BFF]/8 px-4 py-3">
          <Zap size={14} className="text-[#F59E0B]" />
          <p className="text-sm font-semibold text-[#1F2937]">功能</p>
          <span className="ml-auto text-[10px] text-[#9CA3AF]">点一下填入对话框</span>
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
          点按钮只会把提示词填进对话框；执行前会再要你确认一次，不会仅凭一句话就删改数据。
        </p>
      </aside>
    </div>
  );
}
