import { MousePointer2, Sparkles } from 'lucide-react';
import type { UiMode } from '../services/uiMode';

interface UiModeSwitchProps {
  mode: UiMode;
  onChange: (mode: UiMode) => void;
}

/**
 * 左上角的操作方式开关：两个小图标，不占地方。
 * 自己操作 = 左侧页签 + 面板；智能体 = 对话 + 右侧功能栏。
 */
export default function UiModeSwitch({ mode, onChange }: UiModeSwitchProps) {
  const base = 'grid h-6 w-6 cursor-pointer place-items-center rounded-full transition-all duration-200';
  return (
    <div
      role="group"
      aria-label="操作方式"
      className="flex shrink-0 items-center gap-0.5 rounded-full border border-[#4F6BFF]/12 bg-[#F6F7FB]/90 p-0.5"
    >
      <button
        type="button"
        onClick={() => onChange('manual')}
        aria-pressed={mode === 'manual'}
        title="自己操作：左侧页签 + 面板表单"
        className={`${base} ${
          mode === 'manual'
            ? 'bg-white text-[#4F6BFF] shadow-[0_2px_6px_rgba(79,107,255,0.18)]'
            : 'text-[#9CA3AF] hover:text-[#4B5563]'
        }`}
      >
        <MousePointer2 size={13} />
      </button>
      <button
        type="button"
        onClick={() => onChange('agent')}
        aria-pressed={mode === 'agent'}
        title="智能体：对话框 + 右侧功能栏，点按钮就执行"
        className={`${base} ${
          mode === 'agent'
            ? 'bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white shadow-[0_2px_8px_rgba(79,107,255,0.35)]'
            : 'text-[#9CA3AF] hover:text-[#4B5563]'
        }`}
      >
        <Sparkles size={13} />
      </button>
    </div>
  );
}
