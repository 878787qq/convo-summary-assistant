import { summarizeConversation } from '@convo/agents';
import { SCHEMA_VERSION, nowIso, type ConversationRecord } from '@convo/shared';

export const mobileRecord: ConversationRecord = {
  id: 'mobile_conv_demo',
  sourceType: 'mobile-capture',
  sourceHash: 'mobile-demo-1',
  title: '客户现场沟通',
  participants: ['我', '客户'],
  startedAt: new Date(Date.now() - 120 * 60000).toISOString(),
  deviceId: 'mobile-device',
  processingMode: 'queued',
  consent: {
    granted: true,
    source: '手机主动录音',
    notice: '用户已确认录音用于本人会话摘要，重处理在桌面枢纽完成。',
    grantedAt: nowIso()
  },
  createdAt: nowIso(),
  schemaVersion: SCHEMA_VERSION,
  segments: [
    {
      id: 'mseg1',
      speaker: '客户',
      text: '我们决定续约，费用金额 78000 元，明天发合同。',
      startedAt: new Date(Date.now() - 120 * 60000).toISOString()
    },
    {
      id: 'mseg2',
      speaker: '我',
      text: '我负责整理资料，本周三前提交。',
      startedAt: new Date(Date.now() - 115 * 60000).toISOString()
    }
  ]
};

export const mobileSummary = summarizeConversation(mobileRecord);
