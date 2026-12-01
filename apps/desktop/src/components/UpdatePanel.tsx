import { useState } from 'react';
import { CheckCircle2, Download, RefreshCw, ShieldAlert } from 'lucide-react';
import pkg from '../../package.json';
import { cn, ghostButtonClass, glassCardClass, primaryButtonClass } from '@convo/ui';
import {
  checkForUpdate,
  installUpdate,
  type UpdateCheckResult
} from '../services/updateService';

type Status = 'idle' | 'checking' | 'available' | 'current' | 'error' | 'installing' | 'installed';

export default function UpdatePanel() {
  const [status, setStatus] = useState<Status>('idle');
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');

  const handleCheck = () => {
    setStatus('checking');
    setResult(null);
    setMessage('');
    checkForUpdate()
      .then((next) => {
        setResult(next);
        setStatus(next.available ? 'available' : 'current');
        setMessage(next.message || '');
      })
      .catch((error: unknown) => {
        setStatus('error');
        setMessage(error instanceof Error ? error.message : '检查更新失败，请稍后重试');
      });
  };

  const handleInstall = () => {
    if (!result?.update) return;
    setStatus('installing');
    setProgress(0);
    installUpdate(result.update, setProgress)
      .then((installed) => {
        setStatus('installed');
        setMessage(installed.restarted ? '安装完成，正在重启应用' : '安装程序已启动，请按系统提示完成安装');
      })
      .catch((error: unknown) => {
        setStatus('error');
        setMessage(error instanceof Error ? error.message : '安装更新失败，请重试');
      });
  };

  const busy = status === 'checking' || status === 'installing';

  return (
    <section className={`${glassCardClass} p-5`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#1F2937]">软件更新</h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">当前版本 v{pkg.version} · 仅发送版本、系统与架构信息</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#4F6BFF]/8 px-2.5 py-1 text-xs font-medium text-[#4F6BFF]">
          <ShieldAlert size={13} /> 签名校验
        </span>
      </div>

      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" className={primaryButtonClass} onClick={handleCheck} disabled={busy}>
          <RefreshCw size={16} className={cn(busy && 'animate-spin')} />
          {status === 'checking' ? '正在检查…' : '检查更新'}
        </button>
        {status === 'available' && (
          <button type="button" className={ghostButtonClass} onClick={() => setStatus('idle')}>暂不更新</button>
        )}
      </div>

      {status === 'available' && result && (
        <div className="mt-4 rounded-2xl border border-[#4F6BFF]/15 bg-[#4F6BFF]/5 p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-[#1F2937]">发现新版本 v{result.version}</p>
            <span className="text-xs text-[#9CA3AF]">当前 v{result.currentVersion}</span>
          </div>
          <p className="mt-2 text-sm leading-6 text-[#4B5563]">{result.notes}</p>
          <button type="button" className={primaryButtonClass} onClick={handleInstall}>
            <Download size={16} /> 下载并安装
          </button>
        </div>
      )}

      {(status === 'current' || status === 'installed') && (
        <div className="mt-4 flex items-center gap-2 rounded-xl bg-[#16A34A]/8 px-3 py-2.5 text-sm text-[#16A34A]">
          <CheckCircle2 size={16} /> {message || '当前已是最新版本'}
        </div>
      )}

      {status === 'error' && (
        <div className="mt-4 rounded-xl bg-[#EF4444]/8 px-3 py-2.5 text-sm text-[#B91C1C]">{message}</div>
      )}

      {status === 'installing' && (
        <div className="mt-4">
          <div className="h-2 overflow-hidden rounded-full bg-[#4F6BFF]/10">
            <div className="h-full rounded-full bg-gradient-to-r from-[#4F6BFF] to-[#2DD4BF] transition-all" style={{ width: `${progress}%` }} />
          </div>
          <p className="mt-2 text-xs text-[#9CA3AF]">正在下载并安装更新 {progress}%</p>
        </div>
      )}

      {status === 'idle' && (
        <p className="mt-4 text-xs leading-5 text-[#9CA3AF]">更新包会经过签名校验；下载安装前请确认已保存正在处理的内容。</p>
      )}
    </section>
  );
}
