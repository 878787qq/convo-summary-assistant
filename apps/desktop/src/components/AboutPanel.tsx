import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { ghostButtonClass, glassCardClass, primaryButtonClass } from '@convo/ui';
import pkg from '../../package.json';
import {
  RELEASES_PAGE,
  checkForUpdate,
  describeUpdateError,
  installUpdate,
  type Update,
  type UpdateCheckResult
} from '../services/updateService';
import { loadUpdatePreferences, markCheckedAt, saveAutoCheck } from '../services/updatePreferences';

type Phase = 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'installing' | 'error';

/**
 * 关于与版本。
 *
 * 0.4.0 起启用自动更新：启动时静默检查，发现新版本后由这里负责下载与安装。
 * 更新包从 GitHub Releases 取，签名用 minisign 校验（与 Windows 代码签名证书是两件事：
 * 前者保证「更新包没被替换」，后者保证「安装时 Windows 认得出发布者」）。
 */
export default function AboutPanel() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [progress, setProgress] = useState(0);
  const [autoCheck, setAutoCheck] = useState(() => loadUpdatePreferences().autoCheck);
  const [lastCheckedAt, setLastCheckedAt] = useState(() => loadUpdatePreferences().lastCheckedAt);
  const [installKind, setInstallKind] = useState<'installed' | 'portable' | 'unknown'>('unknown');

  // 便携版与安装版的更新行为不同，这里先问一句 Rust 侧，免得更新完用户找不到新版。
  useEffect(() => {
    void (async () => {
      try {
        const kind = await invoke<string>('app_install_kind');
        setInstallKind(kind === 'installed' || kind === 'portable' ? kind : 'unknown');
      } catch {
        /* 网页版没有这个命令，保持 unknown */
      }
    })();
  }, []);

  const runCheck = useCallback(async () => {
    setPhase('checking');
    setMessage('');
    setResult(null);
    const response = await checkForUpdate();
    const now = Date.now();
    setLastCheckedAt(now);
    markCheckedAt(now);
    setResult(response);
    if (response.failed) {
      setPhase('error');
      setMessage(response.message ?? '检查更新失败');
      return;
    }
    if (response.available) {
      setUpdate(response.update ?? null);
      setPhase('available');
      setMessage(`发现新版本 v${response.version}`);
      return;
    }
    setPhase('latest');
    setMessage(response.message ?? '当前已是最新版本');
  }, []);

  // 打开这张卡片就查一次：用户来这里基本就是为了看版本，省掉一次点击。
  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  const runInstall = async () => {
    if (!update) return;
    setPhase('downloading');
    setProgress(0);
    setMessage('正在下载更新包…');
    try {
      const installed = await installUpdate(update, setProgress);
      if (installed.restarted) {
        setPhase('installing');
        setMessage('已安装，正在重启…');
        return;
      }
      setPhase('idle');
      setMessage('更新已安装，请关闭软件后重新打开以完成切换。');
    } catch (error) {
      setPhase('error');
      setMessage(describeUpdateError(error));
    }
  };

  const toggleAutoCheck = (next: boolean) => {
    setAutoCheck(next);
    saveAutoCheck(next);
  };

  const openReleases = async () => {
    try {
      await invoke('open_external_url', { url: RELEASES_PAGE });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const busy = phase === 'checking' || phase === 'downloading' || phase === 'installing';

  return (
    <section className={`${glassCardClass} p-5`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#1F2937]">关于与版本</h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">当前版本 v{pkg.version} · 本地优先的会话整理工具</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#16A34A]/10 px-2.5 py-1 text-xs font-medium text-[#15803D]">
          <ShieldCheck size={13} /> 自动更新已启用
        </span>
      </div>

      <dl className="mt-4 grid gap-2 sm:grid-cols-3">
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">当前版本</dt>
          <dd className="mt-0.5 text-sm font-semibold text-[#1F2937]">v{pkg.version}</dd>
        </div>
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">更新渠道</dt>
          <dd className="mt-0.5 text-sm font-semibold text-[#1F2937]">GitHub Releases</dd>
        </div>
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">安装包校验</dt>
          <dd className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold text-[#15803D]">
            <ShieldCheck size={14} /> 签名验证
          </dd>
        </div>
      </dl>

      <div className="mt-4 rounded-xl border border-[#4F6BFF]/12 bg-white/60 p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <button type="button" onClick={() => void runCheck()} disabled={busy} className={ghostButtonClass}>
            {phase === 'checking' ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
            {phase === 'checking' ? '检查中…' : '检查更新'}
          </button>

          {phase === 'available' && (
            <button type="button" onClick={() => void runInstall()} className={primaryButtonClass}>
              <Download size={15} />{' '}
              {installKind === 'portable'
                ? `下载并安装 v${result?.version}（装到系统目录）`
                : `下载并安装 v${result?.version}`}
            </button>
          )}

          <button type="button" onClick={() => void openReleases()} className={ghostButtonClass}>
            <ExternalLink size={15} /> 打开发布页
          </button>

          <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-[#4B5563]">
            <input
              type="checkbox"
              checked={autoCheck}
              onChange={(event) => toggleAutoCheck(event.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer accent-[#4F6BFF]"
            />
            启动时自动检查
          </label>
        </div>

        {(phase === 'downloading' || progress > 0) && (
          <div className="mt-3">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#4F6BFF]/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF] transition-all"
                style={{ width: `${progress}%` }}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-[#9CA3AF]">{progress}%</p>
          </div>
        )}

        {message !== '' && (
          <p
            className={`mt-3 flex items-start gap-1.5 text-xs leading-5 ${
              phase === 'error' ? 'text-[#B45309]' : 'text-[#4B5563]'
            }`}
          >
            {phase === 'error' ? (
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            ) : phase === 'available' ? (
              <ArrowUpCircle size={14} className="mt-0.5 shrink-0 text-[#4F6BFF]" />
            ) : phase === 'latest' ? (
              <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-[#15803D]" />
            ) : (
              <Info size={14} className="mt-0.5 shrink-0" />
            )}
            <span>{message}</span>
          </p>
        )}

        {phase === 'available' && result?.notes && (
          <div className="mt-3 rounded-lg bg-[#F6F7FB] px-3 py-2">
            <p className="text-[11px] font-medium text-[#9CA3AF]">更新说明</p>
            <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-[#4B5563]">{result.notes}</p>
          </div>
        )}
      </div>

      {installKind === 'portable' && (
        <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-[#F59E0B]/10 px-3 py-2.5 text-xs leading-5 text-[#92400E]">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>
            当前是便携版（直接运行 exe）。点「下载并安装」会把新版装到系统默认位置并新建开始菜单项，
            <b>不会替换你手上这个 exe</b>。想继续用便携版，请到发布页手动下载后覆盖。
          </span>
        </p>
      )}

      <p className="mt-4 text-sm leading-6 text-[#4B5563]">
        新版本发布在 GitHub Releases 上，软件启动时会自动检查一次；也可以在下面手动点「检查更新」。
        下载的安装包会先用内置公钥验证签名，签名不符会拒绝安装。
      </p>
      <p className="mt-2 text-xs leading-5 text-[#9CA3AF]">
        {lastCheckedAt > 0
          ? `上次检查：${new Date(lastCheckedAt).toLocaleString('zh-CN')}`
          : '尚未检查过更新'}
        。自动检查不会上传任何本机数据，只读取公开的版本清单文件。
      </p>
    </section>
  );
}
