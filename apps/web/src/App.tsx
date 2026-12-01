import { useState } from 'react';
import { BrainCircuit, Home, MessagesSquare } from 'lucide-react';
import { cn, glassCardClass } from '@convo/ui';
import Dashboard from './pages/Dashboard';
import KnowledgeChat from './pages/KnowledgeChat';
import SummaryView from './pages/SummaryView';
import { webRecords, webSummaries } from './data';

type Page = 'dashboard' | 'summary' | 'qa';

const pages: Array<{ key: Page; label: string; icon: typeof Home }> = [
  { key: 'dashboard', label: '概览', icon: Home },
  { key: 'summary', label: '摘要', icon: MessagesSquare },
  { key: 'qa', label: '问答', icon: BrainCircuit }
];

export default function App() {
  const [page, setPage] = useState<Page>('dashboard');

  return (
    <div className="min-h-screen">
      <header className="fixed inset-x-0 top-0 z-40 flex h-16 items-center border-b border-white/60 bg-white/80 px-4 backdrop-blur-xl sm:px-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white shadow-glow">
            <BrainCircuit size={17} />
          </span>
          <div>
            <p className="text-sm font-semibold text-[#1F2937]">会话洞察</p>
            <p className="text-[11px] text-[#9CA3AF]">Web 轻量端</p>
          </div>
        </div>
        <nav className="ml-auto flex items-center gap-1 rounded-xl bg-white/60 p-1">
          {pages.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setPage(item.key)}
                className={cn(
                  'flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition sm:text-sm',
                  page === item.key ? 'bg-[#4F6BFF]/10 text-[#4F6BFF]' : 'text-[#4B5563] hover:bg-white'
                )}
              >
                <Icon size={15} /> {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-4 pb-10 pt-20 sm:px-6 lg:pt-24">
        {page === 'dashboard' && (
          <Dashboard records={webRecords} summaries={webSummaries} onOpenSummary={() => setPage('summary')} />
        )}
        {page === 'summary' && <SummaryView records={webRecords} summaries={webSummaries} />}
        {page === 'qa' && <KnowledgeChat records={webRecords} summaries={webSummaries} />}
      </main>

      <footer className={cn(glassCardClass, 'mx-4 mb-4 flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-[#9CA3AF] sm:mx-6')}>
        <span>本地优先 · 数据默认不出端</span>
        <span>桌面枢纽负责重处理 · 移动端只采集与查看</span>
      </footer>
    </div>
  );
}
