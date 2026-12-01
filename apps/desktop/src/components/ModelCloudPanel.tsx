import { useEffect, useState } from 'react';
import { Cloud, Cpu, KeyRound, LogIn, LogOut, RefreshCw, ShieldCheck, Wallet } from 'lucide-react';
import { cn, glassCardClass } from '@convo/ui';
import {
  DEFAULT_MODEL_SETTINGS,
  clearModelApiKey,
  hasModelApiKey,
  loadModelApiKey,
  loadModelSettings,
  maskApiKey,
  patchModelSettings,
  saveModelApiKey,
  type ModelSettings
} from '../services/modelSettings';
import { probeModel } from '../services/modelClient';
import { budgetState, loadCostSettings, saveCostSettings, type CostSettings } from '../services/costGuard';
import { loadUsage, summarizeUsage } from '../services/usageLedger';
import {
  DEFAULT_PRIVACY_SETTINGS,
  loadPrivacySettings,
  savePrivacySettings,
  type PrivacySettings,
  type RedactionLevel
} from '../services/privacyPolicy';
import {
  isCloudConfigured,
  isSessionFresh,
  loadCloudConfig,
  loadSession,
  normalizeCloudUrl,
  saveCloudConfig,
  saveSession
} from '../services/cloudSettings';
import { probeCloud, signIn, signOut as signOutRemote, signUp } from '../services/cloudClient';
import { runSync, signOutCloud } from '../services/syncRunner';

interface ModelCloudPanelProps {
  deviceId: string;
  onToast: (message: string) => void;
  /** 同步完成后把远端摘要交给上层合并。 */
  onSyncComplete?: (result: { pushed: number; pulled: number; conflicts: number }) => void;
  /** 按保留天数清理过期会话与摘要，返回删除条数。 */
  onPurgeExpired?: () => Promise<number>;
}

function Toggle({ enabled, onChange, label }: { enabled: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      onClick={() => onChange(!enabled)}
      className={cn(
        'relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors',
        enabled ? 'bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF]' : 'bg-[#D1D5DB]'
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform',
          enabled ? 'translate-x-[22px]' : 'translate-x-0.5'
        )}
      />
    </button>
  );
}

const inputClass =
  'w-full rounded-xl border border-white/70 bg-white/80 px-3 py-2 text-sm text-[#1F2937] outline-none transition focus:border-[#7C5CFF]';

export default function ModelCloudPanel({ deviceId, onToast, onSyncComplete, onPurgeExpired }: ModelCloudPanelProps) {
  const [model, setModel] = useState<ModelSettings>(() => loadModelSettings());
  const [keyConfigured, setKeyConfigured] = useState(() => hasModelApiKey());
  const [keyDraft, setKeyDraft] = useState('');
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState('');

  const [cost, setCost] = useState<CostSettings>(() => loadCostSettings());
  const [usageLabel, setUsageLabel] = useState('');
  const [budget, setBudget] = useState(() => budgetState(loadUsage(), loadCostSettings()));

  const [privacy, setPrivacy] = useState<PrivacySettings>(() => loadPrivacySettings());
  const [customWords, setCustomWords] = useState(() => loadPrivacySettings().customWords.join('、'));

  const [cloud, setCloud] = useState(() => loadCloudConfig());
  const [session, setSession] = useState(() => loadSession());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncLabel, setSyncLabel] = useState('');

  useEffect(() => {
    const entries = loadUsage();
    const month = summarizeUsage(entries);
    setUsageLabel(`本月 ${month.calls} 次调用，${month.totalTokens.toLocaleString()} token`);
    setBudget(budgetState(entries, cost));
  }, [cost]);

  const updateModel = (patch: Partial<ModelSettings>) => {
    const next = patchModelSettings(patch);
    setModel(next);
  };

  const updatePrivacy = (patch: Partial<PrivacySettings>) => {
    const next = savePrivacySettings({ ...privacy, ...patch });
    setPrivacy(next);
  };

  const updateCost = (patch: Partial<CostSettings>) => {
    const next = saveCostSettings({ ...cost, ...patch });
    setCost(next);
  };

  const runProbe = async () => {
    setProbing(true);
    setProbeResult('');
    try {
      const result = await probeModel(model);
      setProbeResult(result.ok ? `✓ ${result.message}` : `✗ ${result.message}`);
    } finally {
      setProbing(false);
    }
  };

  const doLogin = async (mode: 'signin' | 'signup') => {
    if (!isCloudConfigured(cloud)) {
      onToast('先填云端地址和 anonKey');
      return;
    }
    setAuthBusy(true);
    try {
      if (mode === 'signup') {
        const outcome = await signUp(cloud, email, password);
        if (outcome.session) {
          saveSession(outcome.session);
          setSession(outcome.session);
          onToast('注册并登录成功');
        } else {
          onToast(outcome.message ?? '请到邮箱确认后再登录');
        }
      } else {
        const next = await signIn(cloud, email, password);
        saveSession(next);
        setSession(next);
        onToast(`已登录：${next.email || next.userId}`);
      }
      setPassword('');
    } catch (error) {
      onToast(error instanceof Error ? error.message : '登录失败');
    } finally {
      setAuthBusy(false);
    }
  };

  const doProbeCloud = async () => {
    if (!session) return;
    const result = await probeCloud(cloud, session);
    onToast(result.ok ? `✓ ${result.message}` : `✗ ${result.message}`);
  };

  const doSync = async () => {
    setSyncBusy(true);
    try {
      const result = await runSync({ deviceId });
      if (result.skipped) {
        setSyncLabel(`跳过：${result.skipped}`);
        return;
      }
      if (result.error) {
        setSyncLabel(`失败：${result.error}`);
        return;
      }
      setSyncLabel(
        `推送 ${result.pushed} 条，拉取 ${result.pulled} 条${result.conflicts.length > 0 ? `，冲突 ${result.conflicts.length} 条` : ''}`
      );
      onSyncComplete?.({
        pushed: result.pushed,
        pulled: result.pulled,
        conflicts: result.conflicts.length
      });
      const entries = loadUsage();
      setBudget(budgetState(entries, cost));
    } finally {
      setSyncBusy(false);
    }
  };

  const doLogout = async () => {
    await signOutCloud();
    setSession(null);
    onToast('已退出登录');
  };

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {/* 模型 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-center gap-2">
          <Cpu size={16} className="text-[#7C5CFF]" />
          <h2 className="text-base font-semibold text-[#1F2937]">摘要模型</h2>
        </div>
        <p className="mt-1 text-xs text-[#9CA3AF]">
          关闭时用规则摘要（完全本机）。开启后可选用云端模型或本机 llama.cpp。
        </p>

        <div className="mt-4 flex items-center justify-between rounded-xl bg-white/60 p-3">
          <div>
            <div className="text-sm text-[#1F2937]">用真实模型生成摘要</div>
            <div className="text-xs text-[#9CA3AF]">失败会自动降级，不会让导入卡住</div>
          </div>
          <Toggle enabled={model.enabled} onChange={(value) => updateModel({ enabled: value })} label="启用模型" />
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2">
          {(['cloud', 'local'] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => updateModel({ active: kind })}
              className={cn(
                'rounded-xl border px-3 py-2 text-sm transition',
                model.active === kind
                  ? 'border-[#7C5CFF] bg-[#7C5CFF]/10 text-[#5B3FE0]'
                  : 'border-white/70 bg-white/60 text-[#4B5563]'
              )}
            >
              {kind === 'cloud' ? '云端模型（OpenAI 兼容）' : '本机模型（离线）'}
            </button>
          ))}
        </div>

        {model.active === 'cloud' && (
          <div className="mt-3 space-y-2">
            <label className="block text-xs text-[#6B7280]">
              接口地址
              <input
                className={`${inputClass} mt-1`}
                value={model.cloud.baseUrl}
                onChange={(event) => updateModel({ cloud: { ...model.cloud, baseUrl: event.target.value } })}
                placeholder="https://api.deepseek.com/v1"
              />
            </label>
            <label className="block text-xs text-[#6B7280]">
              模型名
              <input
                className={`${inputClass} mt-1`}
                value={model.cloud.model}
                onChange={(event) => updateModel({ cloud: { ...model.cloud, model: event.target.value } })}
                placeholder="deepseek-chat"
              />
            </label>
            <label className="block text-xs text-[#6B7280]">
              API Key
              <div className="mt-1 flex gap-2">
                <input
                  className={inputClass}
                  type="password"
                  value={keyDraft}
                  onChange={(event) => setKeyDraft(event.target.value)}
                  placeholder={keyConfigured ? `已保存：${maskApiKey(loadModelApiKey())}` : 'sk-...'}
                />
                <button
                  type="button"
                  className="shrink-0 rounded-xl bg-[#1F2937] px-3 text-xs text-white"
                  onClick={() => {
                    saveModelApiKey(keyDraft);
                    setKeyConfigured(hasModelApiKey());
                    setKeyDraft('');
                    onToast('API Key 已保存（仅本机）');
                  }}
                >
                  保存
                </button>
                {keyConfigured && (
                  <button
                    type="button"
                    className="shrink-0 rounded-xl border border-white/70 px-3 text-xs text-[#6B7280]"
                    onClick={() => {
                      clearModelApiKey();
                      setKeyConfigured(false);
                      onToast('已清除 API Key');
                    }}
                  >
                    清除
                  </button>
                )}
              </div>
            </label>
          </div>
        )}

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            disabled={probing}
            onClick={() => void runProbe()}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF] px-3 py-2 text-xs font-medium text-white disabled:opacity-60"
          >
            <RefreshCw size={14} className={probing ? 'animate-spin' : ''} /> 测试连接
          </button>
          <span className="text-xs text-[#6B7280]">{probeResult}</span>
        </div>
        <p className="mt-2 text-[11px] leading-4 text-[#9CA3AF]">
          请求先过隐私与预算闸门：未授权云端、超预算都会自动改用本机模型。
        </p>
      </section>

      {/* 用量与预算 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-center gap-2">
          <Wallet size={16} className="text-[#16A34A]" />
          <h2 className="text-base font-semibold text-[#1F2937]">费用控制</h2>
        </div>
        <p className="mt-1 text-xs text-[#9CA3AF]">只统计 token，不记录任何对话内容</p>

        <div className="mt-4 rounded-xl bg-white/60 p-3">
          <div className="flex items-center justify-between text-xs text-[#6B7280]">
            <span>{usageLabel || '本月还没有调用'}</span>
            <span>
              {budget.budget > 0 ? `${budget.used.toLocaleString()} / ${budget.budget.toLocaleString()}` : '不限'}
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#E5E7EB]">
            <div
              className={cn(
                'h-full rounded-full transition-all',
                budget.level === 'exhausted'
                  ? 'bg-[#EF4444]'
                  : budget.level === 'warn'
                    ? 'bg-[#F59E0B]'
                    : 'bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF]'
              )}
              style={{ width: `${Math.round(budget.ratio * 100)}%` }}
            />
          </div>
          {budget.level === 'exhausted' && (
            <p className="mt-2 text-xs text-[#B91C1C]">本月额度已用完，云端调用会被拒绝并改用本机模型</p>
          )}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="block text-xs text-[#6B7280]">
            每月预算（token）
            <input
              className={`${inputClass} mt-1`}
              type="number"
              min={0}
              step={10000}
              value={cost.monthlyTokenBudget}
              onChange={(event) => updateCost({ monthlyTokenBudget: Number(event.target.value) })}
            />
          </label>
          <label className="block text-xs text-[#6B7280]">
            单次上限（token）
            <input
              className={`${inputClass} mt-1`}
              type="number"
              min={1000}
              step={1000}
              value={cost.perCallTokenLimit}
              onChange={(event) => updateCost({ perCallTokenLimit: Number(event.target.value) })}
            />
          </label>
        </div>
      </section>

      {/* 云端账号 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-center gap-2">
          <Cloud size={16} className="text-[#4F6BFF]" />
          <h2 className="text-base font-semibold text-[#1F2937]">云端账号与同步</h2>
        </div>
        <p className="mt-1 text-xs text-[#9CA3AF]">Supabase 兼容；不填也能用，数据只留本机</p>

        <div className="mt-3 space-y-2">
          <label className="block text-xs text-[#6B7280]">
            项目地址
            <input
              className={`${inputClass} mt-1`}
              value={cloud.url}
              onChange={(event) => setCloud(saveCloudConfig({ ...cloud, url: event.target.value }))}
              placeholder="https://xxxx.supabase.co"
            />
          </label>
          <label className="block text-xs text-[#6B7280]">
            anonKey（公开密钥）
            <input
              className={`${inputClass} mt-1`}
              value={cloud.anonKey}
              onChange={(event) => setCloud(saveCloudConfig({ ...cloud, anonKey: event.target.value }))}
              placeholder="eyJhbGciOi..."
            />
          </label>
        </div>

        {session ? (
          <div className="mt-3 rounded-xl bg-white/60 p-3">
            <div className="flex items-center justify-between">
              <div className="text-sm text-[#1F2937]">
                {session.email || session.userId}
                <span className="ml-2 text-xs text-[#16A34A]">
                  {isSessionFresh(session) ? '已登录' : '会话待续期'}
                </span>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void doProbeCloud()}
                  className="rounded-lg border border-white/70 px-2 py-1 text-xs text-[#4B5563]"
                >
                  自检
                </button>
                <button
                  type="button"
                  onClick={() => void doLogout()}
                  className="flex items-center gap-1 rounded-lg border border-white/70 px-2 py-1 text-xs text-[#6B7280]"
                >
                  <LogOut size={12} /> 退出
                </button>
              </div>
            </div>
            <button
              type="button"
              disabled={syncBusy}
              onClick={() => void doSync()}
              className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF] px-3 py-2 text-xs font-medium text-white disabled:opacity-60"
            >
              <RefreshCw size={14} className={syncBusy ? 'animate-spin' : ''} /> 立即同步
            </button>
            {syncLabel && <p className="mt-2 text-xs text-[#6B7280]">{syncLabel}</p>}
          </div>
        ) : (
          <div className="mt-3 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <input
                className={inputClass}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="邮箱"
              />
              <input
                className={inputClass}
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="密码（至少 6 位）"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void doLogin('signin')}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#1F2937] px-3 py-2 text-xs font-medium text-white disabled:opacity-60"
              >
                <LogIn size={14} /> 登录
              </button>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void doLogin('signup')}
                className="flex-1 rounded-xl border border-white/70 bg-white/60 px-3 py-2 text-xs text-[#4B5563] disabled:opacity-60"
              >
                注册
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 隐私与删除 */}
      <section className={`${glassCardClass} p-5`}>
        <div className="flex items-center gap-2">
          <ShieldCheck size={16} className="text-[#2DD4BF]" />
          <h2 className="text-base font-semibold text-[#1F2937]">上云范围与删除策略</h2>
        </div>
        <p className="mt-1 text-xs text-[#9CA3AF]">默认全部留在本机，云端需逐项授权</p>

        <div className="mt-4 flex items-center justify-between rounded-xl bg-white/60 p-3">
          <div>
            <div className="text-sm text-[#1F2937]">允许内容离开本机</div>
            <div className="text-xs text-[#9CA3AF]">关闭后云端模型与云同步都会被拒绝</div>
          </div>
          <Toggle
            enabled={privacy.cloudEnabled}
            onChange={(value) => updatePrivacy({ cloudEnabled: value })}
            label="允许上云"
          />
        </div>

        <div className="mt-3">
          <div className="text-xs text-[#6B7280]">脱敏档位</div>
          <div className="mt-1 grid grid-cols-3 gap-2">
            {(
              [
                ['off', '不脱敏'],
                ['contact', '手机号/证件/卡号'],
                ['strict', '更严格']
              ] as const
            ).map(([level, label]) => (
              <button
                key={level}
                type="button"
                onClick={() => updatePrivacy({ redaction: level as RedactionLevel })}
                className={cn(
                  'rounded-xl border px-2 py-2 text-xs transition',
                  privacy.redaction === level
                    ? 'border-[#2DD4BF] bg-[#2DD4BF]/10 text-[#0F766E]'
                    : 'border-white/70 bg-white/60 text-[#4B5563]'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {privacy.redaction === 'strict' && (
          <label className="mt-2 block text-xs text-[#6B7280]">
            额外隐藏的词（用、分隔）
            <input
              className={`${inputClass} mt-1`}
              value={customWords}
              onChange={(event) => setCustomWords(event.target.value)}
              onBlur={() => {
                const words = customWords
                  .split(/[、,，\s]+/)
                  .map((word) => word.trim())
                  .filter(Boolean)
                  .slice(0, 50);
                updatePrivacy({ customWords: words });
                setCustomWords(words.join('、'));
              }}
              placeholder="客户名、门店名"
            />
          </label>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="block text-xs text-[#6B7280]">
            保留天数（0 = 不自动清理）
            <input
              className={`${inputClass} mt-1`}
              type="number"
              min={0}
              value={privacy.retentionDays}
              onChange={(event) => updatePrivacy({ retentionDays: Number(event.target.value) })}
            />
          </label>
          <div className="flex items-end">
            <div className="flex w-full items-center justify-between rounded-xl bg-white/60 p-3">
              <span className="text-xs text-[#4B5563]">导出备份后删除本机数据</span>
              <Toggle
                enabled={privacy.autoDeleteAfterExport}
                onChange={(value) => updatePrivacy({ autoDeleteAfterExport: value })}
                label="导出后删除"
              />
            </div>
          </div>
        </div>
        <p className="mt-2 text-[11px] leading-4 text-[#9CA3AF]">
          删除请求会同时清掉云端副本（墓碑记录）；本机密钥与用量台账也提供一键清除。
        </p>
        {privacy.retentionDays > 0 && onPurgeExpired && (
          <button
            type="button"
            onClick={() => {
              void (async () => {
                const removed = await onPurgeExpired();
                onToast(removed > 0 ? `已清理 ${removed} 条过期会话` : '没有超过保留期的数据');
              })();
            }}
            className="mt-3 mr-2 rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]"
          >
            立即清理超过 {privacy.retentionDays} 天的数据
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            savePrivacySettings(DEFAULT_PRIVACY_SETTINGS);
            setPrivacy({ ...DEFAULT_PRIVACY_SETTINGS });
            setCustomWords('');
            onToast('已恢复默认隐私策略（全部留本机）');
          }}
          className="mt-3 flex items-center gap-1.5 rounded-xl border border-white/70 bg-white/60 px-3 py-2 text-xs text-[#6B7280]"
        >
          <KeyRound size={12} /> 恢复默认策略
        </button>
      </section>
    </div>
  );
}
