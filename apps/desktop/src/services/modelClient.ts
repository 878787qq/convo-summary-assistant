/**
 * 模型调用客户端：本机 llama-server 与任意 OpenAI 兼容云端共用一套代码。
 *
 * 设计约束：
 * - 只走 chat/completions 一个接口，不绑死厂商；
 * - 重试只针对「重试有意义」的失败（429 / 5xx / 网络中断），4xx 立即失败并把原因翻成人话；
 * - 所有错误都抛 ModelError，带上 code，界面据此给出可操作提示。
 */

import { loadModelApiKey, type ModelSettings } from './modelSettings';

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface ChatResult {
  text: string;
  usage: ChatUsage;
  model: string;
  latencyMs: number;
  endpoint: string;
  attempts: number;
}

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export const LOCAL_ENDPOINT = 'http://127.0.0.1:8089/v1/chat/completions';

export class ModelError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status = 0) {
    super(message);
    this.name = 'ModelError';
    this.code = code;
    this.status = status;
  }
}

/** 云端 baseUrl 可能写成 …/v1、…/v1/ 或完整 …/chat/completions，这里统一收口。 */
export function resolveEndpoint(kind: 'local' | 'cloud', baseUrl: string): string {
  if (kind === 'local') return LOCAL_ENDPOINT;
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

export function shouldRetryStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

/** 指数退避 + 抖动，避免多个任务同时重试把限流打得更狠。 */
export function backoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(8000, 400 * 2 ** attempt);
  return Math.round(base * (0.7 + random() * 0.6));
}

export function describeHttpError(status: number, body: string): ModelError {
  const detail = body.replace(/\s+/g, ' ').slice(0, 180);
  const suffix = detail ? `：${detail}` : '';
  if (status === 401 || status === 403) {
    return new ModelError(`API Key 无效或没有该模型权限（${status}）${suffix}`, 'AUTH', status);
  }
  if (status === 402) return new ModelError(`账户余额不足（402）${suffix}`, 'BALANCE', status);
  if (status === 404) return new ModelError(`接口地址或模型名不对（404）${suffix}`, 'NOT_FOUND', status);
  if (status === 413) return new ModelError('内容超过模型上下文长度（413），请改用本地模型或缩短范围', 'TOO_LONG', status);
  if (status === 429) return new ModelError(`请求太频繁被限流（429）${suffix}`, 'RATE_LIMIT', status);
  if (status >= 500) return new ModelError(`模型服务异常（${status}）${suffix}`, 'SERVER', status);
  return new ModelError(`模型调用失败（${status}）${suffix}`, 'HTTP', status);
}

export function parseChatResponse(body: string): { text: string; usage: ChatUsage; model: string } {
  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch {
    throw new ModelError('模型返回的不是合法 JSON', 'BAD_RESPONSE');
  }
  const root = payload as {
    model?: string;
    choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const first = root.choices?.[0];
  const raw = first?.message?.content ?? first?.text ?? '';
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '') throw new ModelError('模型返回了空内容', 'EMPTY');
  return {
    text,
    model: typeof root.model === 'string' ? root.model : 'unknown',
    usage: {
      promptTokens: Number(root.usage?.prompt_tokens) || 0,
      completionTokens: Number(root.usage?.completion_tokens) || 0
    }
  };
}

export interface ChatOptions {
  settings: ModelSettings;
  messages: ChatMessage[];
  /** 覆盖调用目标；默认用 settings.active。 */
  kind?: 'local' | 'cloud';
  apiKey?: string;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  signal?: AbortSignal;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 发起一次补全调用。失败抛 ModelError；重试耗尽的错误 code 保留最后一次的原因。
 */
export async function chatComplete(options: ChatOptions): Promise<ChatResult> {
  const { settings, messages } = options;
  const kind = options.kind ?? settings.active;
  const endpoint = resolveEndpoint(kind, settings.cloud.baseUrl);
  const apiKey = kind === 'cloud' ? (options.apiKey ?? loadModelApiKey()) : '';
  if (kind === 'cloud' && apiKey === '') {
    throw new ModelError('还没有配置 API Key', 'NO_KEY');
  }

  const doFetch = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const sleep = options.sleepImpl ?? defaultSleep;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const timeoutMs = settings.cloud.timeoutMs;

  let lastError: ModelError | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort);
    try {
      const response = await doFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify({
          model: kind === 'local' ? 'local' : settings.cloud.model,
          messages,
          temperature: settings.cloud.temperature,
          max_tokens: settings.cloud.maxOutputTokens,
          stream: false
        }),
        signal: controller.signal
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const error = describeHttpError(response.status, body);
        if (shouldRetryStatus(response.status) && attempt < maxAttempts - 1) {
          lastError = error;
          await sleep(backoffDelayMs(attempt));
          continue;
        }
        throw error;
      }

      const parsed = parseChatResponse(await response.text());
      return {
        ...parsed,
        latencyMs: Date.now() - startedAt,
        endpoint,
        attempts: attempt + 1
      };
    } catch (error) {
      const normalized =
        error instanceof ModelError
          ? error
          : error instanceof Error && error.name === 'AbortError'
            ? new ModelError(`模型响应超时（${Math.round(timeoutMs / 1000)} 秒）`, 'TIMEOUT')
            : new ModelError(`网络请求失败：${(error as Error)?.message ?? '未知错误'}`, 'NETWORK');
      if (normalized.code === 'NETWORK' || normalized.code === 'TIMEOUT') {
        if (attempt < maxAttempts - 1) {
          lastError = normalized;
          await sleep(backoffDelayMs(attempt));
          continue;
        }
      }
      throw normalized;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  throw lastError ?? new ModelError('模型调用失败', 'UNKNOWN');
}

export interface ProbeResult {
  ok: boolean;
  kind: 'local' | 'cloud';
  model: string;
  latencyMs: number;
  message: string;
}

/** 设置页的「测试连接」：发一条最小请求，验证地址、Key、模型名三者都对。 */
export async function probeModel(
  settings: ModelSettings,
  kind: 'local' | 'cloud' = settings.active
): Promise<ProbeResult> {
  const startedAt = Date.now();
  try {
    const result = await chatComplete({
      settings,
      kind,
      maxAttempts: 1,
      messages: [
        { role: 'system', content: '只回复两个字：可用' },
        { role: 'user', content: '连接测试' }
      ]
    });
    return {
      ok: true,
      kind,
      model: result.model,
      latencyMs: result.latencyMs,
      message: `连接正常，${result.latencyMs} ms，模型 ${result.model}`
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误';
    return { ok: false, kind, model: '', latencyMs: Date.now() - startedAt, message };
  }
}
