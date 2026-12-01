/**
 * Supabase 兼容的云端客户端（登录 + 同步表读写）。
 *
 * 表结构（在 Supabase SQL Editor 里执行一次，见 docs/CLOUD_SYNC.md）：
 *   convo_sync(entity, id, device_id, revision, updated_at, deleted, payload, user_id)
 *   primary key (entity, id)，并开启 RLS：user_id = auth.uid()
 *
 * 客户端不假设表里还有其他表，也不做跨表 join，方便换成任何 PostgREST 兼容实现。
 */

import type { CloudConfig, CloudSession } from './cloudSettings';

export const SYNC_TABLE = 'convo_sync';

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export class CloudError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status = 0) {
    super(message);
    this.name = 'CloudError';
    this.code = code;
    this.status = status;
  }
}

export interface SyncRow {
  entity: string;
  id: string;
  device_id: string;
  revision: number;
  updated_at: string;
  deleted: boolean;
  payload: unknown;
}

function textOf(body: string): string {
  const compact = body.replace(/\s+/g, ' ').trim();
  return compact.length > 180 ? `${compact.slice(0, 180)}…` : compact;
}

export function mapCloudError(status: number, body: string): CloudError {
  const detail = textOf(body);
  if (status === 400) {
    if (/already registered|already exists/i.test(body)) {
      return new CloudError('这个邮箱已经注册过了，直接登录即可', 'EMAIL_TAKEN', status);
    }
    return new CloudError(`请求格式不对（400）：${detail}`, 'BAD_REQUEST', status);
  }
  if (status === 401) return new CloudError(`邮箱或密码不对，或登录已过期（401）`, 'UNAUTHORIZED', status);
  if (status === 403) return new CloudError('没有权限（403）：请检查数据库 RLS 策略是否允许当前用户', 'FORBIDDEN', status);
  if (status === 409) return new CloudError('这个邮箱已经注册过了，直接登录即可', 'EMAIL_TAKEN', status);
  if (status === 422) return new CloudError(`数据被数据库拒绝（422）：${detail}`, 'UNPROCESSABLE', status);
  if (status === 429) return new CloudError('请求太频繁，稍等一会儿再试（429）', 'RATE_LIMIT', status);
  if (status >= 500) return new CloudError(`云端服务异常（${status}）`, 'SERVER', status);
  return new CloudError(`云端请求失败（${status}）：${detail}`, 'HTTP', status);
}

function headers(config: CloudConfig, accessToken: string, extra: Record<string, string> = {}) {
  return {
    apikey: config.anonKey,
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    ...extra
  };
}

function authHeaders(config: CloudConfig, extra: Record<string, string> = {}) {
  return { apikey: config.anonKey, 'Content-Type': 'application/json', ...extra };
}

async function readJson<T>(response: { ok: boolean; status: number; text: () => Promise<string> }): Promise<T> {
  const body = await response.text();
  if (!response.ok) throw mapCloudError(response.status, body);
  if (body.trim() === '') return {} as T;
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new CloudError('云端返回的不是合法 JSON', 'BAD_RESPONSE', response.status);
  }
}

interface AuthPayload {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id?: string; email?: string };
}

export function toSession(payload: AuthPayload, now = Date.now()): CloudSession | null {
  if (!payload.access_token || !payload.refresh_token || !payload.user?.id) return null;
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt: now + Math.max(60, payload.expires_in ?? 3600) * 1000,
    userId: payload.user.id,
    email: payload.user.email ?? ''
  };
}

export interface AuthOutcome {
  session: CloudSession | null;
  /** 需要先去邮箱点确认链接时给出提示。 */
  message?: string;
}

export async function signUp(
  config: CloudConfig,
  email: string,
  password: string,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
): Promise<AuthOutcome> {
  const response = await fetchImpl(`${config.url}/auth/v1/signup`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify({ email: email.trim(), password })
  });
  const payload = await readJson<AuthPayload>(response);
  const session = toSession(payload);
  return session
    ? { session }
    : { session: null, message: '注册成功，请到邮箱点确认链接后再登录' };
}

export async function signIn(
  config: CloudConfig,
  email: string,
  password: string,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
): Promise<CloudSession> {
  const response = await fetchImpl(`${config.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify({ email: email.trim(), password })
  });
  const session = toSession(await readJson<AuthPayload>(response));
  if (!session) throw new CloudError('登录返回里没有会话信息', 'NO_SESSION');
  return session;
}

export async function refreshSession(
  config: CloudConfig,
  session: CloudSession,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
): Promise<CloudSession> {
  const response = await fetchImpl(`${config.url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify({ refresh_token: session.refreshToken })
  });
  const next = toSession(await readJson<AuthPayload>(response));
  if (!next) throw new CloudError('会话续期失败，请重新登录', 'REFRESH_FAILED');
  return { ...next, email: next.email || session.email };
}

export async function signOut(
  config: CloudConfig,
  session: CloudSession,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
): Promise<void> {
  await fetchImpl(`${config.url}/auth/v1/logout`, {
    method: 'POST',
    headers: headers(config, session.accessToken)
  }).catch(() => undefined);
}

/* ------------------------------ 同步表读写 ------------------------------ */

export async function upsertRows(
  config: CloudConfig,
  session: CloudSession,
  rows: SyncRow[],
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
): Promise<number> {
  if (rows.length === 0) return 0;
  const response = await fetchImpl(`${config.url}/rest/v1/${SYNC_TABLE}?on_conflict=entity,id`, {
    method: 'POST',
    headers: headers(config, session.accessToken, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify(rows)
  });
  const body = await response.text();
  if (!response.ok) throw mapCloudError(response.status, body);
  return rows.length;
}

export async function fetchSince(
  config: CloudConfig,
  session: CloudSession,
  sinceIso: string,
  limit = 500,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
): Promise<SyncRow[]> {
  const query = [
    'select=entity,id,device_id,revision,updated_at,deleted,payload',
    `updated_at=gt.${encodeURIComponent(sinceIso)}`,
    'order=updated_at.asc',
    `limit=${limit}`
  ].join('&');
  const response = await fetchImpl(`${config.url}/rest/v1/${SYNC_TABLE}?${query}`, {
    headers: headers(config, session.accessToken)
  });
  const rows = await readJson<SyncRow[]>(response);
  return Array.isArray(rows) ? rows : [];
}

export async function deleteRow(
  config: CloudConfig,
  session: CloudSession,
  entity: string,
  id: string,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
): Promise<void> {
  const query = `entity=eq.${encodeURIComponent(entity)}&id=eq.${encodeURIComponent(id)}`;
  const response = await fetchImpl(`${config.url}/rest/v1/${SYNC_TABLE}?${query}`, {
    method: 'DELETE',
    headers: headers(config, session.accessToken, { Prefer: 'return=minimal' })
  });
  const body = await response.text();
  if (!response.ok) throw mapCloudError(response.status, body);
}

/** 云端连通性自检：登录态下读一行，验证地址、Key、RLS 三者都对。 */
export async function probeCloud(
  config: CloudConfig,
  session: CloudSession,
  fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
): Promise<{ ok: boolean; message: string }> {
  try {
    const response = await fetchImpl(`${config.url}/rest/v1/${SYNC_TABLE}?select=id&limit=1`, {
      headers: headers(config, session.accessToken)
    });
    const body = await response.text();
    if (!response.ok) {
      const error = mapCloudError(response.status, body);
      return { ok: false, message: error.message };
    }
    return { ok: true, message: '云端可读写' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '网络不通' };
  }
}
