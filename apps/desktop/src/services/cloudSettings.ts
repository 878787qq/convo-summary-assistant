/**
 * 云端（Supabase 兼容）配置与会话。
 *
 * 只支持 Supabase REST 协议：/auth/v1/* 与 /rest/v1/*，任何自建 Supabase
 * 或兼容实现都能直接用，不需要额外后端代码。
 *
 * 安全边界：
 * - anonKey 是公开密钥，可以放在客户端；真正的权限靠数据库 RLS 与用户 JWT。
 * - refresh token 存在本机 localStorage，仅本机可见；退出登录会清除。
 */

export interface CloudConfig {
  url: string;
  anonKey: string;
}

export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  /** Unix 毫秒时间戳。 */
  expiresAt: number;
  userId: string;
  email: string;
}

const CONFIG_KEY = 'convo-cloud-config-v1';
const SESSION_KEY = 'convo-cloud-session-v1';

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function normalizeCloudUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) return '';
  return trimmed;
}

export function loadCloudConfig(): CloudConfig {
  const raw = storage()?.getItem(CONFIG_KEY);
  if (!raw) return { url: '', anonKey: '' };
  try {
    const parsed = JSON.parse(raw) as Partial<CloudConfig>;
    return {
      url: normalizeCloudUrl(typeof parsed.url === 'string' ? parsed.url : ''),
      anonKey: typeof parsed.anonKey === 'string' ? parsed.anonKey.trim() : ''
    };
  } catch {
    return { url: '', anonKey: '' };
  }
}

export function saveCloudConfig(config: CloudConfig): CloudConfig {
  const normalized = { url: normalizeCloudUrl(config.url), anonKey: config.anonKey.trim() };
  storage()?.setItem(CONFIG_KEY, JSON.stringify(normalized));
  return normalized;
}

export function isCloudConfigured(config: CloudConfig = loadCloudConfig()): boolean {
  return config.url !== '' && config.anonKey !== '';
}

export function loadSession(): CloudSession | null {
  const raw = storage()?.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CloudSession;
    if (!parsed.accessToken || !parsed.refreshToken || !parsed.userId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveSession(session: CloudSession): void {
  storage()?.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  storage()?.removeItem(SESSION_KEY);
}

/** 会话是否还有效（预留 60 秒余量，避免刚好在请求途中过期）。 */
export function isSessionFresh(session: CloudSession | null, now = Date.now()): boolean {
  if (!session) return false;
  return session.expiresAt - 60_000 > now;
}
