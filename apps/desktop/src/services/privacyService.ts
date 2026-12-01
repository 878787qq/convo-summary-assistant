import type { SourceType } from '@convo/shared';

export const defaultConsentNotice =
  '仅处理你本人提供或已获明确授权的通信内容。默认在本机处理，不会自动上传或发送。';

export function sourceLabel(sourceType: SourceType): string {
  const labels: Record<SourceType, string> = {
    'chat-import': '聊天导入',
    'audio-import': '录音导入',
    'authorized-api': '授权接口',
    'mobile-capture': '手机采集',
    'manual-paste': '手动粘贴'
  };
  return labels[sourceType];
}

export function redactText(text: string, enabled: boolean): string {
  if (!enabled) return text;
  return text
    .replace(/1[3-9]\d{9}/g, (value) => `${value.slice(0, 3)}****${value.slice(-4)}`)
    .replace(/\d{17}[\dXx]/g, (value) => `${value.slice(0, 6)}********${value.slice(-4)}`)
    .replace(/\d{16,19}/g, (value) => `**** **** **** ${value.slice(-4)}`);
}
