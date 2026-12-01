/**
 * 隐私策略：决定哪些内容可以离开本机、离开前要脱敏到什么程度，以及数据留多久。
 *
 * 与 privacyService（只做基础脱敏函数）的分工：
 * - privacyService：正则替换的具体实现
 * - 本文件：策略本身（开关、等级、自定义词、保留期）与「能不能上云」的判定
 */

import { redactText } from './privacyService';

export type RedactionLevel = 'off' | 'contact' | 'strict';

export interface PrivacySettings {
  /** 允许把内容发送到云端模型 / 云端数据库。默认关闭。 */
  cloudEnabled: boolean;
  redaction: RedactionLevel;
  /** strict 档额外屏蔽的词（客户名、门店名等）。 */
  customWords: string[];
  /** 保留最近天数；0 表示不自动清理。 */
  retentionDays: number;
  /** 导出备份成功后自动删除本机数据。 */
  autoDeleteAfterExport: boolean;
}

const PRIVACY_KEY = 'convo-privacy-settings-v1';

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  cloudEnabled: false,
  redaction: 'contact',
  customWords: [],
  retentionDays: 0,
  autoDeleteAfterExport: false
};

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadPrivacySettings(): PrivacySettings {
  const raw = storage()?.getItem(PRIVACY_KEY);
  if (!raw) return { ...DEFAULT_PRIVACY_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<PrivacySettings>;
    const level = parsed.redaction;
    return {
      cloudEnabled: parsed.cloudEnabled === true,
      redaction: level === 'off' || level === 'strict' ? level : 'contact',
      customWords: Array.isArray(parsed.customWords)
        ? parsed.customWords.filter((word): word is string => typeof word === 'string' && word.trim() !== '').slice(0, 50)
        : [],
      retentionDays: clampDays(parsed.retentionDays),
      autoDeleteAfterExport: parsed.autoDeleteAfterExport === true
    };
  } catch {
    return { ...DEFAULT_PRIVACY_SETTINGS };
  }
}

function clampDays(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(3650, Math.round(parsed));
}

export function savePrivacySettings(settings: PrivacySettings): PrivacySettings {
  storage()?.setItem(PRIVACY_KEY, JSON.stringify(settings));
  return settings;
}

/** strict 档的补充规则：邮箱、车牌、常见地址后缀。 */
function strictReplace(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[邮箱]')
    .replace(/[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{5,6}/g, '[车牌]')
    .replace(/(路|街|巷|号|栋|单元|室|小区|大厦|广场|花园)[^\s，。；、]{0,6}/g, (match) => `［地址${match.slice(0, 1)}］`);
}

/**
 * 按等级脱敏。
 * - off：原样返回（用户明确要求不脱敏）
 * - contact：手机号、身份证、银行卡
 * - strict：在 contact 基础上加邮箱、车牌、地址片段与自定义词
 */
export function redactByLevel(text: string, level: RedactionLevel, customWords: string[] = []): string {
  if (level === 'off' || text === '') return text;
  let output = redactText(text, true);
  if (level === 'strict') {
    output = strictReplace(output);
    for (const word of customWords) {
      const trimmed = word.trim();
      if (trimmed.length < 2) continue;
      output = output.split(trimmed).join('[已隐藏]');
    }
  }
  return output;
}

/** 只有用户显式开云 + 关闭「仅本机」时才允许把原文送给云端。 */
export function canSendRawTextToCloud(settings: PrivacySettings): boolean {
  return settings.cloudEnabled;
}

export interface RetentionCandidate {
  id: string;
  createdAt: string;
}

/** 按保留天数找出应清理的数据；retentionDays<=0 时返回空数组。 */
export function findExpired(
  items: RetentionCandidate[],
  settings: PrivacySettings,
  nowIso = new Date().toISOString()
): string[] {
  if (settings.retentionDays <= 0) return [];
  const cutoff = new Date(nowIso).getTime() - settings.retentionDays * 86400_000;
  return items
    .filter((item) => {
      const at = new Date(item.createdAt).getTime();
      return Number.isFinite(at) && at < cutoff;
    })
    .map((item) => item.id);
}
