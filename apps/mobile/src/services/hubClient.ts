import type { CaptureTask } from './offlineQueue';

export interface SyncResult {
  accepted: boolean;
  hub: string;
  receivedAt: string;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendCapture(task: CaptureTask): Promise<SyncResult> {
  await sleep(420);
  return {
    accepted: true,
    hub: '桌面枢纽 · 本地网络',
    receivedAt: new Date().toISOString()
  };
}

export function connectionLabel(online: boolean): string {
  return online ? '已连接桌面枢纽' : '离线 · 任务将排队';
}
