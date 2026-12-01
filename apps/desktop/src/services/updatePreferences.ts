/**
 * 自动更新的本机偏好。
 *
 * 只记两件事：是否在启动时自动检查、上次检查的时间。
 * 读取失败一律回退默认值——更新偏好坏掉不该影响软件启动。
 */
const STORAGE_KEY = 'convo-update-preferences-v1';

export interface UpdatePreferences {
  /** 启动时静默检查一次更新。 */
  autoCheck: boolean;
  /** 上次检查的时间戳（毫秒），0 表示从未检查。 */
  lastCheckedAt: number;
}

const DEFAULTS: UpdatePreferences = { autoCheck: true, lastCheckedAt: 0 };

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadUpdatePreferences(): UpdatePreferences {
  const store = storage();
  if (!store) return { ...DEFAULTS };
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { ...DEFAULTS };
    const record = parsed as Record<string, unknown>;
    return {
      autoCheck: typeof record.autoCheck === 'boolean' ? record.autoCheck : DEFAULTS.autoCheck,
      lastCheckedAt:
        typeof record.lastCheckedAt === 'number' && record.lastCheckedAt >= 0
          ? record.lastCheckedAt
          : DEFAULTS.lastCheckedAt
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function write(preferences: UpdatePreferences): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    /* 配额满或隐私模式：忽略，偏好不落盘不影响功能 */
  }
}

export function loadAutoCheck(): boolean {
  return loadUpdatePreferences().autoCheck;
}

export function saveAutoCheck(autoCheck: boolean): void {
  write({ ...loadUpdatePreferences(), autoCheck });
}

export function markCheckedAt(time: number): void {
  write({ ...loadUpdatePreferences(), lastCheckedAt: time });
}
