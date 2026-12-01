import { invoke } from '@tauri-apps/api/core';
import { isDesktopRuntime } from './wechatExport';

export interface LlmInfo {
  available: boolean;
  running: boolean;
  model: string;
  tier: string;
  tierLabel: string;
  acceleration: string;
  memoryGb: number;
  vulkanAvailable: boolean;
  port: number;
  note: string;
}

const LOCAL_ENDPOINT = 'http://127.0.0.1:8089/v1/chat/completions';

export async function llmStatus(): Promise<LlmInfo> {
  if (!isDesktopRuntime()) {
    return {
      available: false,
      running: false,
      model: '',
      tier: '',
      tierLabel: '',
      acceleration: 'cpu',
      memoryGb: 0,
      vulkanAvailable: false,
      port: 8089,
      note: '浏览器预览不支持本地模型'
    };
  }
  return invoke<LlmInfo>('llm_status');
}

export async function llmStart(vulkan?: boolean): Promise<LlmInfo> {
  if (!isDesktopRuntime()) throw new Error('浏览器预览不支持本地模型');
  return invoke<LlmInfo>('llm_start', { vulkan });
}

export async function llmStop(): Promise<void> {
  if (!isDesktopRuntime()) return;
  await invoke('llm_stop');
}

const SYSTEM_PROMPT = [
  '你是 Convo Insight 的本地离线问答助手。',
  '只能依据用户消息里提供的【聊天片段】【结构化摘要】【未完成待办】回答，禁止编造资料中没有的信息。',
  '先用中文写出完整回答，分点列出具体内容；绝对不要只输出片段编号。',
  '回答末尾另起一行写“依据：[片段N]、[片段M]”，最多 5 个编号。',
  '如果资料不足以回答问题，直接说“知识库中没有相关信息”，并说明还缺什么线索。',
  '只回答用户当前这个问题本身，不要复述与本问题无关的待办、摘要或数字。',
  '用户问“我未做的任务/待办”时，仅从【未完成待办】中列出，并带上截止日期与来源会话；用户问其他问题时不要把待办当作答案。',
  '你没有任何修改权限：绝不能说“已创建/已完成/已删除/已改期/已作废”。这类请求必须由程序直接执行；如果你收到这种请求，只回复“该操作需要由程序执行，请确认界面是否已更新”，不要声称操作成功。'
].join('\n');

/** 直接请求本机 llama-server；任何失败都向上抛出，由界面给出明确提示。 */
export async function askLocalModel(
  question: string,
  context: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
): Promise<string> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 180000);
  try {
    const priorTurns = (history ?? []).slice(-12);
    const response = await fetch(LOCAL_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: 'local',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          ...priorTurns,
          { role: 'user', content: `问题：${question}\n\n${context}` }
        ],
        temperature: 0.2,
        max_tokens: 480,
        stream: false
      })
    });
    if (!response.ok) throw new Error(`LOCAL_MODEL_HTTP_${response.status}`);
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = payload.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('LOCAL_MODEL_EMPTY_ANSWER');
    return text;
  } finally {
    window.clearTimeout(timer);
  }
}
