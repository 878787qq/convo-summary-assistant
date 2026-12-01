import { createId, nowIso, type ConversationSegment } from '@convo/shared';

export interface AudioInput {
  name: string;
  size: number;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export async function transcribeAudio(
  input: AudioInput,
  onProgress?: (progress: number) => void
): Promise<ConversationSegment[]> {
  onProgress?.(8);
  await sleep(140);
  onProgress?.(42);
  await sleep(180);
  onProgress?.(76);
  await sleep(120);
  const title = input.name.replace(/\.[^.]+$/, '');
  onProgress?.(100);
  return [
    {
      id: createId('seg'),
      speaker: '说话人 1',
      text: `${title} 的本地转写结果：我们确认了本周的交付范围，并约定下周三前完成复核。`,
      startedAt: nowIso()
    },
    {
      id: createId('seg'),
      speaker: '说话人 2',
      text: '费用预算为 24000 元，决定采用本地处理方案，云端调用需要单独授权。',
      startedAt: nowIso()
    }
  ];
}
