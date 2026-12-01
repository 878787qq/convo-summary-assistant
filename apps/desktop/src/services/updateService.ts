/**
 * 自动更新能力（当前 0.3.0 未启用）。
 *
 * 界面已改为「关于与版本」的手动替换说明，不再调用这里；
 * 保留实现是为了将来解除版本与打包约束后，按签名自动更新方案直接接回。
 */
import { isTauri } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

export interface UpdateCheckResult {
  available: boolean;
  version?: string;
  currentVersion?: string;
  notes?: string;
  date?: string;
  message?: string;
  update?: Update;
}

export interface UpdateInstallResult {
  restarted: boolean;
}

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  if (!isTauri()) {
    return { available: false, message: '当前是网页版，桌面更新仅在原生客户端可用' };
  }
  const update = await check({ timeout: 8000 });
  if (!update) {
    return { available: false, message: '当前已是最新版本' };
  }
  return {
    available: true,
    version: update.version,
    currentVersion: update.currentVersion,
    notes: update.body || '修复问题并改进稳定性',
    date: update.date,
    update
  };
}

export async function installUpdate(
  update: Update,
  onProgress: (progress: number) => void
): Promise<UpdateInstallResult> {
  let downloaded = 0;
  let contentLength = 0;
  await update.downloadAndInstall(
    (event) => {
      if (event.event === 'Started') contentLength = event.data.contentLength || 0;
      if (event.event === 'Progress') {
        downloaded += event.data.chunkLength;
        const ratio = contentLength > 0 ? downloaded / contentLength : 0;
        onProgress(Math.min(99, Math.round(ratio * 100)));
      }
      if (event.event === 'Finished') onProgress(100);
    },
    { restartAfterInstall: true }
  );

  const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  if (!isWindows) {
    await relaunch();
    return { restarted: true };
  }
  return { restarted: false };
}
