/**
 * 真实模型配置（本机 llama.cpp / OpenAI 兼容云端）。
 *
 * 只存配置，不存对话内容。API Key 单独存放且不回显给界面（界面只显示是否已配置）。
 */

export type ModelKind = 'local' | 'cloud';

export interface CloudModelConfig {
  /** 形如 https://api.deepseek.com/v1；客户端自动补 /chat/completions。 */
  baseUrl: string;
  model: string;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface ModelSettings {
  /** 关掉时一律用规则摘要，不发起任何模型请求（默认关闭，用户显式开启）。 */
  enabled: boolean;
  active: ModelKind;
  cloud: CloudModelConfig;
  /** 云端失败时自动用本地模型重试一次。 */
  fallbackToLocal: boolean;
  /** 本地也失败时回退规则摘要（保证界面永远有结果）。 */
  fallbackToRule: boolean;
}

const SETTINGS_KEY = 'convo-model-settings-v1';
const API_KEY_KEY = 'convo-model-api-key-v1';

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  enabled: false,
  active: 'cloud',
  cloud: {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    temperature: 0.2,
    maxOutputTokens: 1600,
    timeoutMs: 90000
  },
  fallbackToLocal: true,
  fallbackToRule: true
};

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function safeBaseUrl(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^https?:\/\//i.test(text)) return fallback;
  return text.replace(/\/+$/, '');
}

/** 读配置：任何字段坏掉都用默认值兜住，绝不因为配置损坏导致应用起不来。 */
export function loadModelSettings(): ModelSettings {
  const store = storage();
  if (!store) return { ...DEFAULT_MODEL_SETTINGS, cloud: { ...DEFAULT_MODEL_SETTINGS.cloud } };
  const raw = store.getItem(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_MODEL_SETTINGS, cloud: { ...DEFAULT_MODEL_SETTINGS.cloud } };
  try {
    const parsed = JSON.parse(raw) as Partial<ModelSettings> & { cloud?: Partial<CloudModelConfig> };
    return {
      enabled: parsed.enabled === true,
      active: parsed.active === 'local' ? 'local' : 'cloud',
      fallbackToLocal: parsed.fallbackToLocal !== false,
      fallbackToRule: parsed.fallbackToRule !== false,
      cloud: {
        baseUrl: safeBaseUrl(parsed.cloud?.baseUrl, DEFAULT_MODEL_SETTINGS.cloud.baseUrl),
        model:
          typeof parsed.cloud?.model === 'string' && parsed.cloud.model.trim() !== ''
            ? parsed.cloud.model.trim()
            : DEFAULT_MODEL_SETTINGS.cloud.model,
        temperature: clampNumber(parsed.cloud?.temperature, 0, 1.5, DEFAULT_MODEL_SETTINGS.cloud.temperature),
        maxOutputTokens: Math.round(
          clampNumber(parsed.cloud?.maxOutputTokens, 256, 8192, DEFAULT_MODEL_SETTINGS.cloud.maxOutputTokens)
        ),
        timeoutMs: Math.round(
          clampNumber(parsed.cloud?.timeoutMs, 10000, 300000, DEFAULT_MODEL_SETTINGS.cloud.timeoutMs)
        )
      }
    };
  } catch {
    return { ...DEFAULT_MODEL_SETTINGS, cloud: { ...DEFAULT_MODEL_SETTINGS.cloud } };
  }
}

export function saveModelSettings(settings: ModelSettings): ModelSettings {
  const store = storage();
  const normalized = {
    ...settings,
    cloud: {
      ...settings.cloud,
      baseUrl: safeBaseUrl(settings.cloud.baseUrl, DEFAULT_MODEL_SETTINGS.cloud.baseUrl)
    }
  };
  store?.setItem(SETTINGS_KEY, JSON.stringify(normalized));
  return normalized;
}

export function patchModelSettings(patch: Partial<ModelSettings>): ModelSettings {
  const current = loadModelSettings();
  return saveModelSettings({
    ...current,
    ...patch,
    cloud: { ...current.cloud, ...(patch.cloud ?? {}) }
  });
}

/* ------------------------------- API Key ------------------------------- */

export function loadModelApiKey(): string {
  return storage()?.getItem(API_KEY_KEY) ?? '';
}

export function saveModelApiKey(key: string): void {
  const store = storage();
  if (!store) return;
  const trimmed = key.trim();
  if (trimmed === '') store.removeItem(API_KEY_KEY);
  else store.setItem(API_KEY_KEY, trimmed);
}

export function hasModelApiKey(): boolean {
  return loadModelApiKey() !== '';
}

export function clearModelApiKey(): void {
  storage()?.removeItem(API_KEY_KEY);
}

/** 界面展示用的掩码，任何情况下都不把完整 Key 渲染出来。 */
export function maskApiKey(key: string): string {
  if (key === '') return '';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}
