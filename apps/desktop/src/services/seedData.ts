import { SCHEMA_VERSION, nowIso, type ConversationRecord, type ConversationSegment } from '@convo/shared';

const consent = {
  granted: true,
  source: '示例数据',
  notice: '示例内容仅用于界面演示，不来自真实通信记录。',
  grantedAt: nowIso()
};

function seg(id: string, speaker: string, text: string, minutesAgo: number): ConversationSegment {
  return {
    id,
    speaker,
    text,
    startedAt: new Date(Date.now() - minutesAgo * 60000).toISOString()
  };
}

export const seedRecords: ConversationRecord[] = [
  {
    id: 'conv_seed_renewal',
    sourceType: 'chat-import',
    sourceHash: 'seed-renewal',
    title: '客户续约沟通',
    participants: ['我', '林经理'],
    startedAt: new Date(Date.now() - 180 * 60000).toISOString(),
    endedAt: new Date(Date.now() - 120 * 60000).toISOString(),
    deviceId: 'desktop-local',
    processingMode: 'local',
    consent,
    createdAt: nowIso(),
    schemaVersion: SCHEMA_VERSION,
    segments: [
      seg('s1', '林经理', '我们决定续约一年，方案按原合同执行，明天把盖章版发给你。', 180),
      seg('s2', '我', '好的，我会负责整理发票信息，本周三之前提交给财务。', 175),
      seg('s3', '林经理', '费用金额是 128000 元，分两期支付，首期在本月底。', 168),
      seg('s4', '我', '收到，我承诺本周内安排技术同事做一次回访。', 160),
      seg('s5', '林经理', '结论：续约确认，后续对接由林经理和我同步。', 120)
    ]
  },
  {
    id: 'conv_seed_weekly',
    sourceType: 'audio-import',
    sourceHash: 'seed-weekly',
    title: '产品需求周会',
    participants: ['我', '产品', '研发'],
    startedAt: new Date(Date.now() - 720 * 60000).toISOString(),
    endedAt: new Date(Date.now() - 660 * 60000).toISOString(),
    deviceId: 'desktop-local',
    processingMode: 'local',
    consent,
    createdAt: nowIso(),
    schemaVersion: SCHEMA_VERSION,
    segments: [
      seg('w1', '产品', '最终确定下周上线摘要卡片，先做微信聊天和通话两个入口。', 720),
      seg('w2', '研发', '我负责把本地转写队列接好，明天给出联调版本。', 710),
      seg('w3', '我', '记得补充隐私提示，所有云端调用必须用户确认。', 700),
      seg('w4', '产品', '预算 30000 元用于模型评测，本周确认供应商。', 680),
      seg('w5', '研发', '决定采用三栏布局，移动端只做采集和查看。', 660)
    ]
  },
  {
    id: 'conv_seed_vendor',
    sourceType: 'mobile-capture',
    sourceHash: 'seed-vendor',
    title: '供应商报价确认',
    participants: ['我', '供应商'],
    startedAt: new Date(Date.now() - 1500 * 60000).toISOString(),
    endedAt: new Date(Date.now() - 1440 * 60000).toISOString(),
    deviceId: 'mobile-pixel-8',
    processingMode: 'local',
    consent,
    createdAt: nowIso(),
    schemaVersion: SCHEMA_VERSION,
    segments: [
      seg('v1', '供应商', '报价是 6.8 万，包含一年维护和模型升级。', 1500),
      seg('v2', '我', '我们需要在下周一前确认付款方式。', 1490),
      seg('v3', '供应商', '我保证提供本地部署文档，后天发到你邮箱。', 1470),
      seg('v4', '我', '结论：价格可接受，等法务确认合同。', 1440)
    ]
  }
];
