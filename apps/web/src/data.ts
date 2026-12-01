import { summarizeConversation } from '@convo/agents';
import { SCHEMA_VERSION, nowIso, type ConversationRecord } from '@convo/shared';

const consent = {
  granted: true,
  source: '演示数据',
  notice: '用于展示 Web 轻量端界面，未来自真实通信内容。',
  grantedAt: nowIso()
};

function segment(id: string, speaker: string, text: string, minutesAgo: number) {
  return { id, speaker, text, startedAt: new Date(Date.now() - minutesAgo * 60000).toISOString() };
}

export const webRecords: ConversationRecord[] = [
  {
    id: 'web_conv_1',
    sourceType: 'chat-import',
    sourceHash: 'web-demo-1',
    title: '续约方案同步',
    participants: ['我', '客户'],
    startedAt: new Date(Date.now() - 240 * 60000).toISOString(),
    deviceId: 'desktop-hub',
    processingMode: 'local',
    consent,
    createdAt: nowIso(),
    schemaVersion: SCHEMA_VERSION,
    segments: [
      segment('ws1', '客户', '我们决定按原方案续约，金额 96000 元，明天发盖章版。', 240),
      segment('ws2', '我', '我负责整理发票，周三前提交财务。', 232),
      segment('ws3', '客户', '结论：续约确认，下次会议安排在本周五。', 220)
    ]
  },
  {
    id: 'web_conv_2',
    sourceType: 'mobile-capture',
    sourceHash: 'web-demo-2',
    title: '现场沟通录音',
    participants: ['我', '供应商'],
    startedAt: new Date(Date.now() - 900 * 60000).toISOString(),
    deviceId: 'mobile-pixel-8',
    processingMode: 'local',
    consent,
    createdAt: nowIso(),
    schemaVersion: SCHEMA_VERSION,
    segments: [
      segment('wr1', '供应商', '报价 5.2 万，包含一年维护。', 900),
      segment('wr2', '我', '我承诺下周确认合同，并安排技术评估。', 890)
    ]
  }
];

export const webSummaries = webRecords.map(summarizeConversation);
