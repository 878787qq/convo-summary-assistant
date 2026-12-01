/**
 * 微信导出记录：把「数据来源与授权」页面和本机导出功能连起来的索引。
 * 只存时间、条数、会话数与目录路径；不存聊天正文、媒体字节或密钥。
 */
import { createId } from '@convo/shared';

const STORAGE_KEY = 'convo-wechat-export-history-v1';
const MAX_ENTRIES = 30;

export interface ExportHistoryEntry {
  id: string;
  at: string;
  chatCount: number;
  messages: number;
  mediaExported: number;
  /** 用户设定的输出根目录（可能为空）。 */
  outputRoot: string;
  /** 本次每个会话的真实导出目录，按导出顺序排列。 */
  directories: string[];
  /** 会话显示名，仅用于授权页展示。 */
  chats: string[];
  /** 本次实际生成的 JSON / TXT 文件绝对路径，用于重新导入与定位。 */
  files: string[];
}

export function loadExportHistory(): ExportHistoryEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ExportHistoryEntry => {
      if (!item || typeof item !== 'object') return false;
      const entry = item as Partial<ExportHistoryEntry>;
      return typeof entry.id === 'string' && typeof entry.at === 'string' && Array.isArray(entry.directories);
    }).slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

export function appendExportHistory(
  entry: Omit<ExportHistoryEntry, 'id' | 'at'>
): ExportHistoryEntry[] {
  const saved: ExportHistoryEntry = { ...entry, id: createId('export'), at: new Date().toISOString() };
  const next = [saved, ...loadExportHistory()].slice(0, MAX_ENTRIES);
  saveExportHistory(next);
  return next;
}

export function saveExportHistory(entries: ExportHistoryEntry[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)));
  } catch {
    // 配额不足时保留内存中的本次记录，不影响导出结果本身。
  }
}

export function clearExportHistory(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 同上。
  }
}

/** 从绝对路径取所在目录；导出结果路径形如 <dir>/聊天记录.json。 */
export function parentDirectory(filePath: string): string {
  return filePath.replace(/[\\/][^\\/]+$/, '');
}
