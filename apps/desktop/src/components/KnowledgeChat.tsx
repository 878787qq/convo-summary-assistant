import { useEffect, useRef, useState } from 'react';
import { Bot, ClipboardList, Cpu, Eraser, Inbox, Quote, Send, UserRound, Zap } from 'lucide-react';
import type { QaAnswer } from '@convo/agents';
import type { Citation } from '@convo/shared';
import { glassCardClass, inputClass, primaryButtonClass } from '@convo/ui';
import {
  buildConversationTurns,
  clearChatHistory,
  loadChatHistory,
  saveChatHistory,
  type StoredChatMessage
} from '../services/chatHistoryService';
import type { LlmInfo } from '../services/llmService';

interface Message extends StoredChatMessage {}

interface KnowledgeChatProps {
  onAsk: (question: string, history?: Array<{ role: 'user' | 'assistant'; content: string }>) => Promise<QaAnswer>;
  llm: LlmInfo;
  onStartLlm: (vulkan?: boolean) => Promise<void>;
  /** 打开货品清单选择面板（问答页入口）。 */
  onOpenGoodsList?: () => void;
  /** 打开「抓取微信聊天记录」窗口（问答页入口）。 */
  onOpenWeChatFetch?: () => void;
}

const WELCOME: Message = {
  id: 1,
  role: 'assistant',
  text: '你好，我可以基于已导入的聊天与通话回答问题，也可以创建待办、定位某时刻的发言、列出某个人说过的话。遇到「我/他」这类不确定指谁的说法，我会先问清楚再回答。回答附原文片段供你核对。'
};

export default function KnowledgeChat({ onAsk, llm, onStartLlm, onOpenGoodsList, onOpenWeChatFetch }: KnowledgeChatProps) {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [useVulkan, setUseVulkan] = useState(false);
  const [notice, setNotice] = useState('');
  const [messages, setMessages] = useState<Message[]>(() => {
    const saved = loadChatHistory();
    return saved.length > 0 ? saved : [WELCOME];
  });
  const listRef = useRef<HTMLDivElement | null>(null);

  // 历史变化即持久化；切换界面时组件卸载不会丢，重挂载从 localStorage 恢复。
  useEffect(() => {
    saveChatHistory(messages);
  }, [messages]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const resetConversation = () => {
    clearChatHistory();
    setMessages([WELCOME]);
    setNotice('');
    setQuestion('');
  };

  const start = async (vulkan: boolean) => {
    setStarting(true);
    setNotice('');
    try {
      await onStartLlm(vulkan);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setStarting(false);
    }
  };

  const ask = async (asked: string) => {
    const text = asked.trim();
    if (!text || busy) return;
    setBusy(true);
    setNotice('');
    const priorHistory = buildConversationTurns(messages);
    setMessages((current) => [...current, { id: Date.now(), role: 'user', text }]);
    try {
      const answer = await onAsk(text, priorHistory);
      setMessages((current) => [
        ...current,
        {
          id: Date.now() + 1,
          role: 'assistant',
          text: answer.answer,
          citations: answer.citations,
          confidence: answer.confidence,
          ...(answer.clarificationOptions?.length ? { clarificationOptions: answer.clarificationOptions } : {})
        }
      ]);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    const asked = question.trim();
    if (!asked || busy) return;
    setQuestion('');
    await ask(asked);
  };

  return (
    <section className={`${glassCardClass} flex min-h-[520px] flex-col p-5`}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#1F2937]">知识库问答</h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">本地模型生成 · 依据已导入资料的检索片段 · 全程不联网</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {onOpenWeChatFetch && (
            <button
              type="button"
              onClick={onOpenWeChatFetch}
              title="扫描本机微信会话，按分类挑选后一次性导入软件"
              className="inline-flex items-center gap-1 rounded-full bg-[#4F6BFF]/12 px-2.5 py-1 text-xs font-medium text-[#1D4ED8] transition hover:bg-[#4F6BFF]/20"
            >
              <Inbox size={12} /> 抓取微信记录
            </button>
          )}
          {onOpenGoodsList && (
            <button
              type="button"
              onClick={onOpenGoodsList}
              title="把已导入会话里的订货量整理成可打印清单"
              className="inline-flex items-center gap-1 rounded-full bg-[#2DD4BF]/12 px-2.5 py-1 text-xs font-medium text-[#0F766E] transition hover:bg-[#2DD4BF]/20"
            >
              <ClipboardList size={12} /> 货品清单
            </button>
          )}
          <button
            type="button"
            onClick={resetConversation}
            disabled={busy}
            title="清空当前对话（不影响已导入资料）"
            className="inline-flex items-center gap-1 rounded-full bg-[#9CA3AF]/10 px-2.5 py-1 text-xs font-medium text-[#6B7280] transition hover:bg-[#9CA3AF]/20 disabled:opacity-50"
          >
            <Eraser size={12} /> 清空对话
          </button>
          {llm.running ? (
          <span className="rounded-full bg-[#2DD4BF]/10 px-2.5 py-1 text-xs font-medium text-[#0F766E]">本地模型已就绪</span>
        ) : (
          <button
            type="button"
            onClick={() => void start(useVulkan)}
            disabled={starting || !llm.available}
            title={llm.note}
            className="rounded-full bg-[#7C5CFF]/10 px-2.5 py-1 text-xs font-medium text-[#5B3FD6] disabled:opacity-50"
          >
            {starting ? '启动中…' : llm.available ? '启动本地模型' : '未找到本地模型'}
          </button>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1 rounded-lg bg-[#4F6BFF]/6 px-2 py-1 text-[#4F6BFF]">
          <Cpu size={12} /> {llm.tierLabel || '模型档位待检测'}
        </span>
        {llm.memoryGb > 0 && (
          <span className="rounded-lg bg-[#4F6BFF]/6 px-2 py-1 text-[#6B7280]">本机内存 {llm.memoryGb.toFixed(1)} GB</span>
        )}
        {!llm.running && llm.vulkanAvailable && (
          <button
            type="button"
            onClick={() => setUseVulkan((value) => !value)}
            disabled={starting}
            aria-pressed={useVulkan}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 transition disabled:opacity-50 ${
              useVulkan ? 'bg-[#F59E0B]/15 text-[#B45309]' : 'bg-[#9CA3AF]/10 text-[#6B7280]'
            }`}
            title="可选：用本机核显推理。部分老核显反而更慢（本机实测 CPU 约 11 tok/s、核显约 3 tok/s），默认 CPU 更稳"
          >
            <Zap size={12} /> 核显加速{useVulkan ? '：开' : '：关'}
          </button>
        )}
        {llm.running && (
          <span className="rounded-lg bg-[#2DD4BF]/8 px-2 py-1 text-[#0F766E]">
            {llm.acceleration === 'vulkan' ? '核显加速中' : 'CPU 推理中'}
          </span>
        )}
      </div>
      <p className="mt-1.5 text-[11px] leading-5 text-[#9CA3AF]">
        档位按内存自动选择（&lt;8 GB 用 1.7B、8–16 GB 用 4B、&gt;16 GB 用 8B）。核显加速为可选项，实际速度因显卡而异，默认 CPU 更稳。
      </p>

      <div ref={listRef} className="mt-4 max-h-[420px] flex-1 space-y-4 overflow-y-auto pr-1">
        {messages.map((message) => (
          <div key={message.id} className={`flex gap-3 ${message.role === 'user' ? 'flex-row-reverse' : ''}`}>
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                message.role === 'user' ? 'bg-[#7C5CFF]/12 text-[#7C5CFF]' : 'bg-[#4F6BFF]/12 text-[#4F6BFF]'
              }`}
            >
              {message.role === 'user' ? <UserRound size={17} /> : <Bot size={17} />}
            </span>
            <div
              className={`max-w-[78%] rounded-2xl px-4 py-3 text-sm leading-6 ${
                message.role === 'user'
                  ? 'bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white'
                  : 'border border-white/70 bg-white/70 text-[#4B5563]'
              }`}
            >
              <p className="whitespace-pre-wrap">{message.text}</p>
              {message.clarificationOptions && message.clarificationOptions.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[#4F6BFF]/10 pt-2.5">
                  {message.clarificationOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      disabled={busy}
                      onClick={() => void ask(option.value)}
                      className="rounded-full border border-[#4F6BFF]/25 bg-[#4F6BFF]/5 px-3 py-1 text-xs text-[#4F46E5] transition hover:bg-[#4F6BFF]/12 disabled:opacity-50"
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              )}
              {message.citations && message.citations.length > 0 && (
                <div className="mt-3 border-t border-[#4F6BFF]/10 pt-2.5">
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[#9CA3AF]">
                    <Quote size={12} /> 依据片段 · 匹配度 {Math.round((message.confidence || 0) * 100)}%
                  </p>
                  <div className="mt-2 space-y-1.5">
                    {message.citations.map((citation) => (
                      <p key={citation.segmentId} className="rounded-lg bg-[#4F6BFF]/5 px-2.5 py-1.5 text-xs text-[#4B5563]">
                        {citation.quote}
                      </p>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}
        {notice && <p className="rounded-lg bg-[#F59E0B]/10 px-3 py-2 text-xs text-[#92400E]">{notice}</p>}
      </div>

      <div className="mt-4 flex gap-3 border-t border-[#4F6BFF]/8 pt-4">
        <input
          className={inputClass}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) void submit();
          }}
          placeholder="例如：李琪骏说过什么 / 我说过什么 / 帮我创建待办：发工资"
          aria-label="输入问题"
          disabled={busy}
        />
        <button type="button" className={primaryButtonClass} onClick={() => void submit()} disabled={!question.trim() || busy}>
          <Send size={16} /> {busy ? '思考中' : '提问'}
        </button>
      </div>
    </section>
  );
}
