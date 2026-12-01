import { CheckCircle2, Clock3, Coins, Quote } from 'lucide-react';
import type { ConversationRecord, SummaryResult } from '@convo/shared';
import { glassCardClass } from '@convo/ui';

interface SummaryViewProps {
  records: ConversationRecord[];
  summaries: SummaryResult[];
}

export default function SummaryView({ records, summaries }: SummaryViewProps) {
  return (
    <div className="animate-fade-up space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-[#1F2937]">摘要浏览</h1>
        <p className="mt-2 text-sm text-[#4B5563]">结构化结果与原文引用同步自桌面枢纽</p>
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        {summaries.map((summary) => {
          const record = records.find((item) => item.id === summary.conversationId);
          return (
            <section key={summary.conversationId} className={`${glassCardClass} p-5`}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-[#1F2937]">{record?.title || '未命名会话'}</h2>
                  <p className="mt-1 text-xs text-[#9CA3AF]">{summary.generatedAt.replace('T', ' ').slice(0, 16)}</p>
                </div>
                <span className="rounded-full bg-[#4F6BFF]/8 px-2.5 py-1 text-xs text-[#4F6BFF]">本地摘要</span>
              </div>
              <p className="mt-4 rounded-xl bg-gradient-to-r from-[#4F6BFF]/8 to-[#2DD4BF]/8 p-3.5 text-sm leading-6 text-[#4B5563]">
                {summary.brief}
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-white/70 bg-white/55 p-3.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-[#1F2937]"><CheckCircle2 size={14} className="text-[#16A34A]" /> 结论</p>
                  <p className="mt-2 text-sm leading-6 text-[#4B5563]">{summary.decisions[0] || '暂无明确结论'}</p>
                </div>
                <div className="rounded-xl border border-white/70 bg-white/55 p-3.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-[#1F2937]"><Clock3 size={14} className="text-[#F59E0B]" /> 待办</p>
                  <p className="mt-2 text-sm leading-6 text-[#4B5563]">{summary.todos[0]?.text || '暂无待办'}</p>
                </div>
              </div>
              {summary.amounts.length > 0 && (
                <p className="mt-3 flex items-center gap-2 text-sm text-[#4B5563]">
                  <Coins size={15} className="text-[#7C5CFF]" />
                  金额：¥{summary.amounts[0].value.toLocaleString('zh-CN')}
                </p>
              )}
              <div className="mt-4 border-t border-[#4F6BFF]/8 pt-3">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[#9CA3AF]"><Quote size={12} /> 引用</p>
                <p className="mt-1.5 truncate text-xs text-[#4B5563]">{summary.citations[0]?.quote || '暂无引用'}</p>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
