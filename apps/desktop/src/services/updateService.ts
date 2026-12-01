/**
 * 自动更新：检查 → 下载 → 安装 → 重启。
 *
 * 更新包由 GitHub Releases 托管，`latest.json` 里带 minisign 签名；
 * 客户端用编译进 exe 的 pubkey 验签，签名不符会直接拒绝安装。
 * 这条链路保护的是「更新包没被替换」，与 Windows 代码签名证书（消除「未知发布者」）
 * 是两件独立的事，互不替代。
 */
import { isTauri } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

/** 供界面层标注 update 句柄的类型，避免各个组件都去 import 插件包。 */
export type { Update };

/** 更新源地址，与 tauri.conf.json 的 endpoints 保持一致，用于界面上的「手动下载」。 */
export const UPDATE_ENDPOINT =
  'https://github.com/878787qq/convo-summary-assistant/releases/latest/download/latest.json';
export const RELEASES_PAGE = 'https://github.com/878787qq/convo-summary-assistant/releases/latest';

export interface UpdateCheckResult {
  available: boolean;
  version?: string;
  currentVersion?: string;
  notes?: string;
  date?: string;
  message?: string;
  failed?: boolean;
  update?: Update;
}

export interface UpdateInstallResult {
  restarted: boolean;
}

/**
 * 把底层异常翻译成用户能照着做的说明。
 *
 * 这几种情况在发版初期几乎必然出现，原文（`Could not fetch a valid release JSON`）
 * 对用户没有任何帮助，所以要逐条认出来。
 */
export function describeUpdateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const text = raw.toLowerCase();

  if (text.includes('404') || text.includes('not found') || text.includes('could not fetch')) {
    return '还没有可用的发布版本：更新源里找不到 latest.json，通常是尚未在 GitHub 发布正式版本。';
  }
  if (text.includes('signature') || text.includes('minisign') || text.includes('verify')) {
    return '更新包签名校验失败，已拒绝安装。可能是发布时签名密钥与客户端公钥不一致，或文件被改动过。';
  }
  if (text.includes('timed out') || text.includes('timeout')) {
    return '连接更新服务器超时，请检查网络后重试。';
  }
  if (text.includes('dns') || text.includes('connect') || text.includes('network')) {
    return '无法连接更新服务器，请检查网络或代理设置。';
  }
  if (text.includes('permission') || text.includes('denied')) {
    return '没有权限写入安装目录，请用管理员身份重新打开软件后再更新。';
  }
  return raw || '检查更新时发生未知错误。';
}

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  if (!isTauri()) {
    return { available: false, message: '当前是网页版，桌面更新仅在原生客户端可用' };
  }
  try {
    const update = await check({ timeout: 12000 });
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
  } catch (error) {
    return { available: false, failed: true, message: describeUpdateError(error) };
  }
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
