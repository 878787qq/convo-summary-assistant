/**
 * 微信导出面板的选项记忆：只保存在本机 localStorage，不含消息正文、密钥或令牌。
 * 用户点过一次的选项会在下次打开时自动恢复；「恢复默认」可随时清空。
 */
import type { MediaKind } from './wechatExport';

const STORAGE_KEY = 'convo-wechat-export-preferences-v1';

export type ExportWindowMode = 'minutes' | 'range' | 'all' | 'resume';

export interface ExportPreferences {
  consented: boolean;
  dbDir: string;
  keyword: string;
  selected: string[];
  mode: ExportWindowMode;
  minutes: number;
  start: string;
  end: string;
  outputRoot: string;
  allChats: boolean;
  overlapMinutes: number;
  messageKeywords: string;
  withActivity: boolean;
  mediaConsented: boolean;
  mediaKinds: MediaKind[];
  strictMedia: boolean;
}

export const DEFAULT_EXPORT_PREFERENCES: ExportPreferences = {
  consented: false,
  dbDir: '',
  keyword: '',
  selected: [],
  mode: 'minutes',
  minutes: 60,
  start: '',
  end: '',
  outputRoot: '',
  allChats: false,
  overlapMinutes: 180,
  messageKeywords: '',
  withActivity: false,
  mediaConsented: false,
  mediaKinds: ['image', 'sticker', 'voice', 'video', 'file'],
  strictMedia: true
};

const MODES: ExportWindowMode[] = ['minutes', 'range', 'all', 'resume'];
const KINDS: MediaKind[] = ['image', 'sticker', 'voice', 'video', 'file'];

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

export function loadExportPreferences(): ExportPreferences {
  const defaults = DEFAULT_EXPORT_PREFERENCES;
  if (typeof localStorage === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ExportPreferences>;
    return {
      consented: parsed.consented === true,
      dbDir: typeof parsed.dbDir === 'string' ? parsed.dbDir : defaults.dbDir,
      keyword: typeof parsed.keyword === 'string' ? parsed.keyword : defaults.keyword,
      selected: Array.isArray(parsed.selected)
        ? parsed.selected.filter((item): item is string => typeof item === 'string' && item.length > 0)
        : [],
      mode: MODES.includes(parsed.mode as ExportWindowMode) ? parsed.mode as ExportWindowMode : defaults.mode,
      minutes: positiveInt(parsed.minutes, defaults.minutes),
      start: typeof parsed.start === 'string' ? parsed.start : '',
      end: typeof parsed.end === 'string' ? parsed.end : '',
      outputRoot: typeof parsed.outputRoot === 'string' ? parsed.outputRoot : '',
      allChats: parsed.allChats === true,
      overlapMinutes: positiveInt(parsed.overlapMinutes, defaults.overlapMinutes),
      messageKeywords: typeof parsed.messageKeywords === 'string' ? parsed.messageKeywords : '',
      withActivity: parsed.withActivity === true,
      mediaConsented: parsed.mediaConsented === true,
      mediaKinds: Array.isArray(parsed.mediaKinds)
        ? KINDS.filter((kind) => parsed.mediaKinds?.includes(kind))
        : [...defaults.mediaKinds],
      strictMedia: parsed.strictMedia !== false
    };
  } catch {
    return defaults;
  }
}

export function saveExportPreferences(preferences: ExportPreferences): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // 隐私模式或配额不足时静默降级：本次会话仍然可用，只是不跨启动记忆。
  }
}

export function clearExportPreferences(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 同上。
  }
}
