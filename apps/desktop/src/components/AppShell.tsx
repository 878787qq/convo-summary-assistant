import { useState, type ReactNode } from 'react';
import {
  BrainCircuit,
  Cloud,
  CloudOff,
  Globe2,
  Laptop,
  LayoutDashboard,
  ListTodo,
  Menu,
  MessageSquareMore,
  MessagesSquare,
  Search,
  ShieldCheck,
  Smartphone,
  UserRound,
  X
} from 'lucide-react';
import { cn } from '@convo/ui';
import UiModeSwitch from './UiModeSwitch';
import type { UiMode } from '../services/uiMode';

export type TabKey =
  | 'workbench'
  | 'conversations'
  | 'speaker'
  | 'wechat'
  | 'tasks'
  | 'knowledge'
  | 'settings';

/** 页签清单：智能体模式的「功能页面」也复用它，避免两处各写一份。 */
export const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'workbench', label: '工作台', icon: LayoutDashboard },
  { key: 'conversations', label: '会话与摘要', icon: MessagesSquare },
  { key: 'speaker', label: '按人查发言', icon: UserRound },
  { key: 'wechat', label: '微信本机导出', icon: MessageSquareMore },
  { key: 'tasks', label: '任务中心', icon: ListTodo },
  { key: 'knowledge', label: '知识库问答', icon: BrainCircuit },
  { key: 'settings', label: '隐私与智能体', icon: ShieldCheck }
];

interface AppShellProps {
  tab: TabKey;
  onTabChange: (tab: TabKey) => void;
  cloudEnabled: boolean;
  syncLabel: string;
  /** 当前操作方式：自己操作 / 智能体。 */
  mode: UiMode;
  onModeChange: (mode: UiMode) => void;
  /** 智能体模式下的左侧栏内容（对话列表 + 折叠的功能页面）。 */
  agentNav?: ReactNode;
  children: ReactNode;
}

export default function AppShell({
  tab,
  onTabChange,
  cloudEnabled,
  syncLabel,
  mode,
  onModeChange,
  agentNav,
  children
}: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const agent = mode === 'agent';

  const selectTab = (next: TabKey) => {
    onTabChange(next);
    setDrawerOpen(false);
  };

  return (
    <div className="min-h-screen">
      <header className="fixed inset-x-0 top-0 z-40 flex h-16 items-center gap-4 border-b border-white/60 bg-white/80 px-5 backdrop-blur-xl">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="cursor-pointer rounded-lg p-2 text-[#4B5563] hover:bg-[#4F6BFF]/5 lg:hidden"
          aria-label="打开导航"
        >
          <Menu size={20} />
        </button>
        {/* 窄窗口时侧栏收起，开关留在顶栏；宽屏时它跟着侧栏走（见下方左侧栏头部）。 */}
        <div className="lg:hidden">
          <UiModeSwitch mode={mode} onChange={onModeChange} />
        </div>
        <div className="hidden items-center gap-2 text-sm font-semibold text-[#1F2937] lg:flex">
          <span className="h-2.5 w-2.5 rounded-full bg-gradient-to-r from-[#4F6BFF] to-[#2DD4BF]" />
          会话洞察 · {agent ? '智能体' : '工作台'}
        </div>
        <label className="relative ml-auto flex w-full max-w-md items-center">
          <Search size={16} className="absolute left-3 text-[#9CA3AF]" />
          <input
            className="w-full rounded-xl border border-[#4F6BFF]/10 bg-[#F6F7FB]/80 py-2 pl-9 pr-3 text-sm text-[#1F2937] outline-none transition focus:border-[#4F6BFF]/40 focus:ring-2 focus:ring-[#4F6BFF]/10"
            placeholder="搜索会话、摘要和知识片段"
          />
        </label>
        <div className="flex items-center gap-2 rounded-full border border-white/70 bg-white/70 px-3 py-1.5 text-xs font-medium text-[#4B5563]">
          {cloudEnabled ? <Cloud size={14} className="text-[#F59E0B]" /> : <CloudOff size={14} className="text-[#16A34A]" />}
          {cloudEnabled ? '云端已授权' : '本地模式'}
        </div>
      </header>

      {drawerOpen && (
        <button
          type="button"
          aria-label="关闭导航遮罩"
          onClick={() => setDrawerOpen(false)}
          className="fixed inset-0 z-40 cursor-default bg-[#111827]/20 backdrop-blur-sm lg:hidden"
        />
      )}

      <aside
        id="drawer"
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-white/60 bg-white/90 p-5 backdrop-blur-xl transition-transform duration-300 lg:translate-x-0',
          drawerOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white shadow-glow">
            <BrainCircuit size={20} />
          </div>
          <div>
            <p className="text-base font-semibold text-[#1F2937]">会话洞察</p>
            <p className="text-xs text-[#9CA3AF]">本地智能总结助手</p>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <UiModeSwitch mode={mode} onChange={onModeChange} />
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="cursor-pointer rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#4F6BFF]/5 lg:hidden"
              aria-label="关闭导航"
            >
              <X size={18} />
            </button>
          </div>
        </div>
        {agent && agentNav ? (
          agentNav
        ) : (
          <>
            <nav className="mt-8 flex flex-col gap-1.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = tab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => selectTab(item.key)}
                    className={cn(
                      'flex cursor-pointer items-center gap-3 rounded-xl px-3.5 py-3 text-left text-sm font-medium transition-all',
                      active
                        ? 'bg-gradient-to-r from-[#4F6BFF]/12 to-[#7C5CFF]/8 text-[#4F6BFF] shadow-[inset_3px_0_0_#4F6BFF]'
                        : 'text-[#4B5563] hover:bg-white/70 hover:text-[#1F2937]'
                    )}
                  >
                    <Icon size={18} />
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="mt-auto space-y-3 rounded-2xl border border-[#4F6BFF]/10 bg-white/60 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">连接状态</p>
              <div className="flex items-center gap-2 text-sm text-[#4B5563]">
                <Laptop size={16} className="text-[#4F6BFF]" /> 桌面枢纽在线
              </div>
              <div className="flex items-center gap-2 text-sm text-[#4B5563]">
                <Smartphone size={16} className="text-[#7C5CFF]" /> 移动采集端 {syncLabel}
              </div>
              <div className="flex items-center gap-2 text-sm text-[#4B5563]">
                <Globe2 size={16} className="text-[#2DD4BF]" /> Web 轻量端可用
              </div>
            </div>
          </>
        )}
      </aside>

      <main className="min-h-screen pt-16 lg:pl-64">{children}</main>
    </div>
  );
}
