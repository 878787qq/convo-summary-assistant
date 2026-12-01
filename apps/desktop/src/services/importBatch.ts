/**
 * 工作台批量导入的清单与进度模型。
 *
 * 只做纯计算，不读磁盘、不碰 React：目录列表来自 list_export_directories，
 * 已在应用内的会话用来判断「这条导出是否导入过」，界面据此默认不重复勾选。
 */
import type { ConversationRecord } from '@convo/shared';
import { isExportedConversation, pathKey } from './deleteRecordAction';
import type { ExportDirectoryInfo } from './importBundle';

export type BatchItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

/** 清单里的一行：一个导出目录。 */
export interface BatchItem {
  id: string;
  name: string;
  path: string;
  textFile: string;
  mediaCount: number;
  modified: number;
  /** 应用内已经有这条导出导入的会话（默认不重复勾选）。 */
  alreadyImported: boolean;
  /** 用户是否勾选本次导入。 */
  checked: boolean;
  status: BatchItemStatus;
  /** 失败原因 / 完成说明，展示在清单行尾。 */
  message?: string;
  /** 本次导入生成的会话条数。 */
  imported?: number;
  /** 本次合并进已有会话的条数（同一个微信聊天对象重复导出）。 */
  merged?: number;
  /** 合并一共补进多少条消息。 */
  mergedMessages?: number;
  /** 摘要是否已生成并同步。 */
  summarySynced?: boolean;
}

export interface BatchProgress {
  total: number;
  done: number;
  failed: number;
  running: number;
  percent: number;
}

export interface BatchSummary {
  at: string;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  /** 共生成多少条会话。 */
  records: number;
  /** 合并进已有会话的条数与其补进的消息数。 */
  mergedRecords: number;
  mergedMessages: number;
}

function normalize(value: string): string {
  return value.replace(/[\s（）()『』「」"'"]/g, '').toLowerCase();
}

/** 应用内已有的「导出目录 → 会话」映射，用路径 key 精确对齐。 */
export function importedDirectoryKeys(records: ConversationRecord[]): Set<string> {
  const keys = new Set<string>();
  for (const record of records) {
    if (isExportedConversation(record) && record.sourceDirectory) {
      keys.add(pathKey(record.sourceDirectory));
    }
  }
  return keys;
}

/**
 * 旧版导入没写 sourceDirectory，只能按标题对齐目录名
 * （导出目录名形如「赵欣瑜_20261128_195611_1de77e」）。
 */
function matchesLegacyTitle(directoryName: string, titles: string[]): boolean {
  const name = normalize(directoryName);
  return titles.some((title) => {
    const value = normalize(title).replace(/群聊?$/, '');
    if (!value) return false;
    return name === value || name.startsWith(`${value}_`) || name.startsWith(value);
  });
}

/** 这个导出目录对应的会话是否已经在应用内（路径优先，旧数据按标题兜底）。 */
export function isDirectoryImported(
  directory: Pick<ExportDirectoryInfo, 'name' | 'path'>,
  records: ConversationRecord[]
): boolean {
  if (importedDirectoryKeys(records).has(pathKey(directory.path))) return true;
  const titles = records.filter(isExportedConversation).map((record) => record.title);
  return matchesLegacyTitle(directory.name, titles);
}

/** 用本机导出目录 + 应用内会话，生成可勾选的导入清单。 */
export function buildBatchItems(
  directories: ExportDirectoryInfo[],
  records: ConversationRecord[]
): BatchItem[] {
  const keys = importedDirectoryKeys(records);
  const titles = records.filter(isExportedConversation).map((record) => record.title);
  const seen = new Set<string>();
  const items: BatchItem[] = [];
  for (const directory of directories) {
    const key = pathKey(directory.path);
    // 同一个目录只出现一次，避免重复导入同一份正文。
    if (seen.has(key)) continue;
    seen.add(key);
    const alreadyImported = keys.has(key) || matchesLegacyTitle(directory.name, titles);
    items.push({
      id: `batch_${key}`,
      name: directory.name,
      path: directory.path,
      textFile: directory.textFile,
      mediaCount: directory.mediaCount,
      modified: directory.modified,
      alreadyImported,
      checked: !alreadyImported,
      status: 'pending'
    });
  }
  return items;
}

/** 已勾选且还没处理的清单项，按队列顺序执行。 */
export function pendingItems(items: BatchItem[]): BatchItem[] {
  return items.filter((item) => item.checked && (item.status === 'pending' || item.status === 'failed'));
}

export function batchProgress(items: BatchItem[]): BatchProgress {
  const total = items.length;
  const done = items.filter((item) => item.status === 'done').length;
  const failed = items.filter((item) => item.status === 'failed').length;
  const running = items.filter((item) => item.status === 'running').length;
  const handled = done + failed;
  return {
    total,
    done,
    failed,
    running,
    percent: total === 0 ? 0 : Math.round((handled / total) * 100)
  };
}

/** 队列跑完后的结果，供 agent 回答「刚才导入成功了吗」。 */
export function summarizeBatch(items: BatchItem[], at = new Date().toISOString()): BatchSummary {
  return {
    at,
    total: items.length,
    done: items.filter((item) => item.status === 'done').length,
    failed: items.filter((item) => item.status === 'failed').length,
    skipped: items.filter((item) => item.status === 'skipped').length,
    records: items.reduce((total, item) => total + (item.imported ?? 0), 0),
    mergedRecords: items.reduce((total, item) => total + (item.merged ?? 0), 0),
    mergedMessages: items.reduce((total, item) => total + (item.mergedMessages ?? 0), 0)
  };
}

export function formatBatchSummary(summary: BatchSummary): string {
  const parts = [`成功 ${summary.done} 项`];
  if (summary.failed > 0) parts.push(`失败 ${summary.failed} 项`);
  if (summary.skipped > 0) parts.push(`跳过 ${summary.skipped} 项`);
  const merged =
    summary.mergedRecords > 0
      ? `，其中 ${summary.mergedRecords} 个聊天对象合并进已有会话并补入 ${summary.mergedMessages} 条消息`
      : '';
  return `本次批量导入：${parts.join('、')}，共生成 ${summary.records} 条新会话${merged}。`;
}
