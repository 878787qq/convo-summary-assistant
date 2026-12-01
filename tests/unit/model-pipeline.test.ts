import { describe, expect, it, vi } from 'vitest';
import type { ConversationRecord } from '@convo/shared';
import {
  ModelError,
  backoffDelayMs,
  chatComplete,
  describeHttpError,
  parseChatResponse,
  resolveEndpoint,
  shouldRetryStatus
} from '../../apps/desktop/src/services/modelClient';
import { DEFAULT_MODEL_SETTINGS, type ModelSettings } from '../../apps/desktop/src/services/modelSettings';
import { buildSummaryPrompt, generateSummary, parseSummaryPayload } from '../../apps/desktop/src/services/summaryEngine';
import { gateCloudCall, budgetState, DEFAULT_COST_SETTINGS } from '../../apps/desktop/src/services/costGuard';
import { redactByLevel } from '../../apps/desktop/src/services/privacyPolicy';
import type { PrivacySettings } from '../../apps/desktop/src/services/privacyPolicy';
import type { UsageEntry } from '../../apps/desktop/src/services/usageLedger';

const record: ConversationRecord = {
  id: 'conv_1',
  sourceType: 'chat-import',
  sourceHash: 'h1',
  title: '与老王的沟通',
  participants: ['我', '老王'],
  deviceId: 'dev',
  processingMode: 'local',
  createdAt: '2026-12-01T02:00:00.000Z',
  schemaVersion: 3,
  consent: { granted: true, source: 'chat.txt', notice: '确认', grantedAt: '2026-12-01T02:00:00.000Z' },
  segments: [
    { id: 's1', speaker: '老王', text: '这批货周三之前给我报价，电话 13800001111' },
    { id: 's2', speaker: '我', text: '好，12 元一斤，明天发报价单' }
  ]
};

const privacy: PrivacySettings = {
  cloudEnabled: false,
  redaction: 'contact',
  customWords: [],
  retentionDays: 0,
  autoDeleteAfterExport: false
};

function settingsWith(patch: Partial<ModelSettings>): ModelSettings {
  return { ...DEFAULT_MODEL_SETTINGS, ...patch, cloud: { ...DEFAULT_MODEL_SETTINGS.cloud } };
}

function fakeFetch(payload: unknown, status = 200) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return vi.fn(async () => ({ ok: status >= 200 && status < 300, status, text: async () => body }));
}

const okPayload = {
  model: 'deepseek-chat',
  choices: [{ message: { content: '{"brief":"确认报价","keyPoints":["周三前报价"],"decisions":[],"todos":[{"text":"发报价单","segmentId":"s2"}],"amounts":[],"commitments":[],"citations":[{"segmentId":"s1","quote":"周三之前"}]}' } }],
  usage: { prompt_tokens: 120, completion_tokens: 60 }
};

describe('endpoint 与错误映射', () => {
  it('本地固定走 127.0.0.1', () => {
    expect(resolveEndpoint('local', 'https://ignored.example')).toBe('http://127.0.0.1:8089/v1/chat/completions');
  });

  it('云端 base 带不带斜杠、给不给完整路径都能对上', () => {
    expect(resolveEndpoint('cloud', 'https://api.deepseek.com/v1')).toBe(
      'https://api.deepseek.com/v1/chat/completions'
    );
    expect(resolveEndpoint('cloud', 'https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1/chat/completions'
    );
    expect(resolveEndpoint('cloud', 'https://x.com/v1/chat/completions')).toBe(
      'https://x.com/v1/chat/completions'
    );
  });

  it('只有 429 / 5xx / 网络错误值得重试', () => {
    expect([0, 429, 500, 503].every(shouldRetryStatus)).toBe(true);
    expect([400, 401, 402, 404, 413].some(shouldRetryStatus)).toBe(false);
  });

  it('退避有上限，不会越等越离谱', () => {
    expect(backoffDelayMs(0, () => 0.5)).toBe(400);
    expect(backoffDelayMs(5, () => 0.5)).toBeLessThanOrEqual(8000);
  });

  it('错误信息能直接给用户看', () => {
    expect(describeHttpError(401, '').message).toContain('API Key');
    expect(describeHttpError(402, '').message).toContain('余额');
    expect(describeHttpError(413, '').message).toContain('上下文');
  });
});

describe('chatComplete', () => {
  it('成功时解析正文与用量', async () => {
    const fetchImpl = fakeFetch(okPayload);
    const result = await chatComplete({
      settings: settingsWith({ active: 'cloud' }),
      messages: [{ role: 'user', content: 'hi' }],
      apiKey: 'sk-test',
      fetchImpl
    });
    expect(result.text).toContain('确认报价');
    expect(result.usage).toEqual({ promptTokens: 120, completionTokens: 60 });
    expect(result.attempts).toBe(1);
  });

  it('云端带 Authorization，本地不带', async () => {
    const cloudFetch = fakeFetch(okPayload);
    await chatComplete({
      settings: settingsWith({ active: 'cloud' }),
      messages: [{ role: 'user', content: 'hi' }],
      apiKey: 'sk-test',
      fetchImpl: cloudFetch
    });
    const cloudInit = (cloudFetch.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1];
    expect(cloudInit.headers.Authorization).toBe('Bearer sk-test');

    const localFetch = fakeFetch(okPayload);
    await chatComplete({
      settings: settingsWith({ active: 'local' }),
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: localFetch
    });
    const localInit = (localFetch.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1];
    expect(localInit.headers.Authorization).toBeUndefined();
  });

  it('5xx 重试一次后成功', async () => {
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      if (call === 1) return { ok: false, status: 503, text: async () => 'busy' };
      return { ok: true, status: 200, text: async () => JSON.stringify(okPayload) };
    });
    const result = await chatComplete({
      settings: settingsWith({ active: 'cloud' }),
      messages: [{ role: 'user', content: 'hi' }],
      apiKey: 'k',
      fetchImpl,
      sleepImpl: async () => {}
    });
    expect(result.attempts).toBe(2);
  });

  it('401 不重试，直接报鉴权失败', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401, text: async () => 'bad key' }));
    await expect(
      chatComplete({
        settings: settingsWith({ active: 'cloud' }),
        messages: [{ role: 'user', content: 'hi' }],
        apiKey: 'k',
        fetchImpl,
        sleepImpl: async () => {}
      })
    ).rejects.toBeInstanceOf(ModelError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('云端没配 Key 时直接拒绝，不发请求', async () => {
    const fetchImpl = fakeFetch(okPayload);
    await expect(
      chatComplete({
        settings: settingsWith({ active: 'cloud' }),
        messages: [{ role: 'user', content: 'hi' }],
        apiKey: '',
        fetchImpl
      })
    ).rejects.toMatchObject({ code: 'NO_KEY' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('空内容算失败，避免把空摘要写进库', () => {
    expect(() => parseChatResponse(JSON.stringify({ choices: [{ message: { content: '  ' } }] }))).toThrow('空内容');
  });
});

describe('摘要解析与上下文', () => {
  it('容忍代码块包裹与尾随逗号', () => {
    const text = '```json\n{"brief":"x","keyPoints":["a",],}\n```';
    expect(parseSummaryPayload(text).brief).toBe('x');
  });

  it('不是 JSON 时抛 BAD_JSON', () => {
    expect(() => parseSummaryPayload('我觉得可以')).toThrow('JSON');
  });

  it('contact 档把手机号打码后再送模型', () => {
    const prompt = buildSummaryPrompt(record, privacy);
    expect(prompt.user).toContain('138****1111');
    expect(prompt.user).not.toContain('13800001111');
    expect(prompt.segmentIds.has('s1')).toBe(true);
  });

  it('超长会话保留头尾并标记截断', () => {
    const long: ConversationRecord = {
      ...record,
      segments: Array.from({ length: 400 }, (_, index) => ({
        id: `s${index}`,
        speaker: '老王',
        text: '这是一段比较长的聊天内容，用来把上下文撑爆。'.repeat(3)
      }))
    };
    const prompt = buildSummaryPrompt(long, { ...privacy, redaction: 'off' });
    expect(prompt.truncated).toBe(true);
    expect(prompt.user).toContain('中间省略');
    expect(prompt.inputChars).toBeLessThanOrEqual(15000);
  });
});

describe('generateSummary 降级链路', () => {
  it('模型未启用时直接用规则摘要，不发请求', async () => {
    const fetchImpl = fakeFetch(okPayload);
    const outcome = await generateSummary({
      record,
      settings: settingsWith({ enabled: false }),
      fetchImpl
    });
    expect(outcome.usedModel).toBe('rule');
    expect(outcome.summary.meta?.source).toBe('rule');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('本地模型成功时写入 meta 与指纹', async () => {
    const outcome = await generateSummary({
      record,
      settings: settingsWith({ enabled: true, active: 'local' }),
      fetchImpl: fakeFetch(okPayload)
    });
    expect(outcome.usedModel).toBe('local-model');
    expect(outcome.summary.meta?.source).toBe('local-model');
    expect(outcome.summary.meta?.contentFingerprint).toMatch(/^\d+-/);
    expect(outcome.summary.keyPoints).toEqual(['周三前报价']);
    expect(outcome.summary.schemaVersion).toBe(1);
  });

  it('模型返回垃圾时回退规则摘要并带原因', async () => {
    const outcome = await generateSummary({
      record,
      settings: settingsWith({ enabled: true, active: 'local' }),
      fetchImpl: fakeFetch('我无法完成这个任务')
    });
    expect(outcome.usedModel).toBe('rule');
    expect(outcome.warning).toContain('JSON');
  });

  it('云端失败自动降级本地', async () => {
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      if (call === 1) return { ok: false, status: 500, text: async () => 'boom' };
      return { ok: true, status: 200, text: async () => JSON.stringify(okPayload) };
    });
    // 通过伪造全局存储让云端授权为真
    const store = new Map<string, string>();
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key)
      }
    };
    try {
      const outcome = await generateSummary({
        record,
        settings: settingsWith({ enabled: true, active: 'cloud', fallbackToLocal: true }),
        fetchImpl
      });
      expect(outcome.usedModel).toBe('local-model');
      expect(outcome.warning).toBeTruthy();
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });
});

describe('费用闸门', () => {
  const entries: UsageEntry[] = [
    { at: '2026-12-01T00:00:00.000Z', kind: 'cloud', model: 'm', purpose: 'summary', promptTokens: 900, completionTokens: 100 }
  ];

  it('单次超上限直接拒绝', () => {
    const gate = gateCloudCall('字'.repeat(5000), entries, { ...DEFAULT_COST_SETTINGS, perCallTokenLimit: 2000 }, {
      maxOutputTokens: 500
    });
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toContain('单次上限');
  });

  it('本月额度用完时拒绝并提示改用本地', () => {
    const gate = gateCloudCall('短文本', entries, { ...DEFAULT_COST_SETTINGS, monthlyTokenBudget: 500 }, {
      maxOutputTokens: 100
    });
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toContain('本地模型');
  });

  it('额度充足时放行', () => {
    const gate = gateCloudCall('短文本', entries, DEFAULT_COST_SETTINGS, { maxOutputTokens: 100 });
    expect(gate.allowed).toBe(true);
  });

  it('预算为 0 视为不限', () => {
    const state = budgetState(entries, { ...DEFAULT_COST_SETTINGS, monthlyTokenBudget: 0 });
    expect(state.level).toBe('ok');
  });
});

describe('脱敏档位', () => {
  it('off 原样返回', () => {
    const text = '电话 13800001111';
    expect(redactByLevel(text, 'off')).toBe(text);
  });

  it('strict 额外处理邮箱、地址与自定义词', () => {
    const text = '寄到人民路 88 号，邮箱 a.b@c.com，老王收货';
    const output = redactByLevel(text, 'strict', ['老王']);
    expect(output).not.toContain('a.b@c.com');
    expect(output).not.toContain('老王');
  });
});
