import { useState } from 'react';
import { Bot, Send, UserRound } from 'lucide-react';
import { answerQuestion } from '@convo/agents';
import type { ConversationRecord, SummaryResult } from '@convo/shared';
import { glassCardClass, inputClass, primaryButtonClass } from '@convo/ui';

interface Message {
  id: number;
  role: 'user' | 'assistant';
  text: string;
}

export default function KnowledgeChat({ records, summaries }: { records: ConversationRecord[]; summaries: SummaryResult[] }) {
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<Message[]>([
    { id: 1, role: 'assistant', text: '我可以基于同步过来的摘要回答问题。试着问问“续约金额是多少？”' }
  ]);

  const submit = () => {
    if (!question.trim()) return;
    const answer = answerQuestion(question, records, summaries);
    setMessages((current) => [
      ...current,
      { id: Date.now(), role: 'user', text: question.trim() },
      { id: Date.now() + 1, role: 'assistant', text: answer.answer }
    ]);
    setQuestion('');
  };

  return (
    <div className="animate-fade-up grid gap-5 lg:grid-cols-[1fr_260px]">
      <section className={`${glassCardClass} flex min-h-[560px] flex-col p-5`}>
        <h1 className="text-base font-semibold text-[#1F2937]">知识库问答</h1>
        <p className="mt-1 text-xs text-[#9CA3AF]">当前使用演示数据；连接枢纽后可查询完整知识库</p>
        <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1">
          {messages.map((message) => (
            <div key={message.id} className={`flex gap-3 ${message.role === 'user' ? 'flex-row-reverse' : ''}`}>
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${message.role === 'user' ? 'bg-[#7C5CFF]/12 text-[#7C5CFF]' : 'bg-[#4F6BFF]/12 text-[#4F6BFF]'}`}>
                {message.role === 'user' ? <UserRound size={17} /> : <Bot size={17} />}
              </span>
              <p className={`max-w-[78%] rounded-2xl px-4 py-3 text-sm leading-6 ${message.role === 'user' ? 'bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white' : 'border border-white/70 bg-white/70 text-[#4B5563]'}`}>
                {message.text}
              </p>
            </div>
          ))}
        </div>
        <div className="mt-4 flex gap-3 border-t border-[#4F6BFF]/8 pt-4">
          <input
            className={inputClass}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') submit(); }}
            placeholder="例如：续约金额和下一步待办是什么？"
            aria-label="输入问题"
          />
          <button type="button" className={primaryButtonClass} onClick={submit} disabled={!question.trim()}>
            <Send size={16} /> 提问
          </button>
        </div>
      </section>
      <aside className={`${glassCardClass} h-fit p-5`}>
        <h2 className="text-sm font-semibold text-[#1F2937]">使用提示</h2>
        <ul className="mt-4 space-y-3 text-sm leading-6 text-[#4B5563]">
          <li>· 回答会附带来源引用，便于回到原文核对。</li>
          <li>· 敏感信息在本地脱敏后再展示。</li>
          <li>· 移动端采集的内容同步完成后才会出现在知识库。</li>
        </ul>
      </aside>
    </div>
  );
}
