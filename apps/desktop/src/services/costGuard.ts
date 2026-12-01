/**
 * 费用控制：月度 token 预算 + 单次请求上限。
 *
 * 策略是「宁可降级也不静默烧钱」：
 * 预算用完 → 云端调用直接拒绝，由上层回退本地模型/规则摘要。
 */

import { estimateTokens, type UsageEntry } from './usageLedger';

export interface CostSettings {
  /** 每月 token 预算；0 表示不限（不推荐）。 */
  monthlyTokenBudget: number;
  /** 单次请求的输入 + 输出估算上限，超过就不发。 */
  perCallTokenLimit: number;
  /** 预算用到这个比例时在界面提醒。 */
  warnRatio: number;
}

export const DEFAULT_COST_SETTINGS: CostSettings = {
  monthlyTokenBudget: 300000,
  perCallTokenLimit: 60000,
  warnRatio: 0.8
};

const COST_KEY = 'convo-cost-settings-v1';

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function num(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

export function loadCostSettings(): CostSettings {
  const raw = storage()?.getItem(COST_KEY);
  if (!raw) return { ...DEFAULT_COST_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<CostSettings>;
    return {
      monthlyTokenBudget: num(parsed.monthlyTokenBudget, 0, 100_000_000, DEFAULT_COST_SETTINGS.monthlyTokenBudget),
      perCallTokenLimit: num(parsed.perCallTokenLimit, 1000, 1_000_000, DEFAULT_COST_SETTINGS.perCallTokenLimit),
      warnRatio: Math.min(0.99, Math.max(0.5, Number(parsed.warnRatio) || DEFAULT_COST_SETTINGS.warnRatio))
    };
  } catch {
    return { ...DEFAULT_COST_SETTINGS };
  }
}

export function saveCostSettings(settings: CostSettings): CostSettings {
  storage()?.setItem(COST_KEY, JSON.stringify(settings));
  return settings;
}

export interface BudgetState {
  used: number;
  budget: number;
  remaining: number;
  ratio: number;
  level: 'ok' | 'warn' | 'exhausted';
}

/** 当前月预算状态，供界面显示进度条。budget=0 视为不限，level 恒为 ok。 */
export function budgetState(
  entries: UsageEntry[],
  settings: CostSettings,
  nowIso = new Date().toISOString()
): BudgetState {
  const month = nowIso.slice(0, 7);
  const used = entries
    .filter((entry) => entry.at.slice(0, 7) === month)
    .reduce((total, entry) => total + (entry.promptTokens || 0) + (entry.completionTokens || 0), 0);
  const budget = settings.monthlyTokenBudget;
  if (budget <= 0) {
    return { used, budget: 0, remaining: Number.POSITIVE_INFINITY, ratio: 0, level: 'ok' };
  }
  const ratio = Math.min(1, used / budget);
  return {
    used,
    budget,
    remaining: Math.max(0, budget - used),
    ratio,
    level: ratio >= 1 ? 'exhausted' : ratio >= settings.warnRatio ? 'warn' : 'ok'
  };
}

export interface CallGate {
  allowed: boolean;
  /** 拒绝原因，可直接展示给用户。 */
  reason?: string;
  estimatedPromptTokens: number;
}

/**
 * 发请求前的闸门：单次体积与月度预算都过才放行。
 * promptText 用来估算输入 token（含提示词与正文）。
 */
export function gateCloudCall(
  promptText: string,
  entries: UsageEntry[],
  settings: CostSettings,
  options: { maxOutputTokens: number; nowIso?: string }
): CallGate {
  const estimatedPromptTokens = estimateTokens(promptText);
  const estimatedTotal = estimatedPromptTokens + Math.max(0, options.maxOutputTokens);
  if (estimatedTotal > settings.perCallTokenLimit) {
    return {
      allowed: false,
      estimatedPromptTokens,
      reason: `本次约 ${estimatedTotal} token，超过单次上限 ${settings.perCallTokenLimit}，已拒绝（可缩小时间范围）`
    };
  }
  const state = budgetState(entries, settings, options.nowIso);
  if (state.level === 'exhausted') {
    return {
      allowed: false,
      estimatedPromptTokens,
      reason: `本月云端额度已用完（${state.used}/${state.budget} token），已自动改用本地模型`
    };
  }
  if (estimatedTotal > state.remaining) {
    return {
      allowed: false,
      estimatedPromptTokens,
      reason: `本次预计 ${estimatedTotal} token，超出本月剩余额度 ${state.remaining}，已自动改用本地模型`
    };
  }
  return { allowed: true, estimatedPromptTokens };
}
