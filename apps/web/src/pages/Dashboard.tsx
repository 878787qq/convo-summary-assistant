import { Activity, BrainCircuit, Radio, ShieldCheck } from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { glassCardClass } from '@convo/ui';
import type { ConversationRecord, SummaryResult } from '@convo/shared';

const chartData = [
  { day: '周一', value: 12 },
  { day: '周二', value: 19 },
  { day: '周三', value: 16 },
  { day: '周四', value: 28 },
  { day: '周五', value: 34 },
  { day: '周六', value: 21 },
  { day: '周日', value: 26 }
];

interface DashboardProps {
  records: ConversationRecord[];
  summaries: SummaryResult[];
  onOpenSummary: () => void;
}

export default function Dashboard({ records, summaries, onOpenSummary }: DashboardProps) {
  const segmentCount = records.reduce((total, record) => total + record.segments.length, 0);
  const todoCount = summaries.reduce((total, summary) => total + summary.todos.length, 0);

  return (
    <div className="animate-fade-up space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#4F6BFF]">Web companion</p>
          <h1 className="mt-2 text-2xl font-semibold text-[#1F2937]">随时查看你的会话洞察</h1>
          <p className="mt-2 text-sm text-[#4B5563]">此页面连接本地桌面枢纽；当前展示演示数据。</p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-white/70 bg-white/70 px-3 py-1.5 text-xs font-medium text-[#4B5563]">
          <Radio size={14} className="text-[#F59E0B]" /> 枢纽未连接 · 演示模式
        </span>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { label: '会话', value: records.length, icon: BrainCircuit, color: '#4F6BFF' },
          { label: '片段', value: segmentCount, icon: Activity, color: '#7C5CFF' },
          { label: '待办', value: todoCount, icon: ShieldCheck, color: '#2DD4BF' }
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.label} className={`${glassCardClass} flex items-center gap-4 p-4`}>
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl" style={{ background: `${item.color}18`, color: item.color }}>
                <Icon size={19} />
              </span>
              <div>
                <p className="text-2xl font-semibold text-[#1F2937]">{item.value}</p>
                <p className="text-xs text-[#9CA3AF]">{item.label}</p>
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
        <section className={`${glassCardClass} p-5`}>
          <h2 className="text-sm font-semibold text-[#1F2937]">最近一周处理量</h2>
          <div className="mt-4 h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                <defs>
                  <linearGradient id="webArea" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#4F6BFF" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#7C5CFF" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#9CA3AF' }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ borderRadius: 12, border: '1px solid rgba(79,107,255,0.12)', fontSize: 12 }} />
                <Area type="monotone" dataKey="value" stroke="#4F6BFF" strokeWidth={2} fill="url(#webArea)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className={`${glassCardClass} p-5`}>
          <h2 className="text-sm font-semibold text-[#1F2937]">最近会话</h2>
          <div className="mt-4 space-y-2.5">
            {records.map((record) => (
              <button
                key={record.id}
                type="button"
                onClick={onOpenSummary}
                className="w-full cursor-pointer rounded-xl border border-white/70 bg-white/60 p-3.5 text-left transition hover:border-[#4F6BFF]/30 hover:bg-white"
              >
                <p className="truncate text-sm font-medium text-[#1F2937]">{record.title}</p>
                <p className="mt-1 text-xs text-[#9CA3AF]">{record.participants.join('、')} · {record.segments.length} 个片段</p>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
