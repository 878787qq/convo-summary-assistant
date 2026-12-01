import { describe, expect, it } from 'vitest';
import {
  findExactMessages,
  formatExactMessageAnswer,
  parseMessageLocatorQuery
} from '../../apps/desktop/src/services/messageLocator';
import type { ConversationRecord } from '@convo/shared';

function iso(hour: number, minute: number, second: number): string {
  const date = new Date(2026, 10, 23, hour, minute, second, 0);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(hour)}:${pad(minute)}:${pad(second)}+08:00`;
}

function record(id: string, title: string, segments: Array<{ speaker: string; text: string; at: string }>): ConversationRecord {
  return {
    id,
    title,
    segments: segments.map((s, i) => ({ id: `${id}_s${i}`, speaker: s.speaker, text: s.text, startedAt: s.at })),
    participants: [],
    sourceType: 'wechat-json',
    sourceHash: id,
    deviceId: 'd',
    processingMode: 'local',
    consent: {},
    createdAt: '2026-11-23T00:00:00.000Z',
    schemaVersion: 2
  } as unknown as ConversationRecord;
}

const records: ConversationRecord[] = [
  record('c1', 'zuo耶班群聊', [
    { speaker: '李琪骏', text: '我10:06发一下工资表', at: iso(10, 5, 58) },
    { speaker: '李琪骏', text: '工资表已经发群里了，大家查收', at: iso(10, 6, 19) },
    { speaker: '韩鑫昊（大宝）', text: '收到', at: iso(10, 6, 20) }
  ]),
  record('c2', '另一个群', [
    { speaker: '李琪骏', text: '这条是干扰项，同样是时间点', at: iso(10, 6, 19) }
  ])
];

describe('精准发言定位', () => {
  it('解析出时分秒、说话人和会话名', () => {
    const q = parseMessageLocatorQuery('李琪骏在zuo耶班群聊的10:06:19说了什么');
    expect(q).not.toBeNull();
    expect(q?.time).toBe('10:06:19');
    expect(q?.speaker).toBe('李琪骏');
    expect(q?.conversation).toContain('zuo耶班群聊');
  });

  it('只给 HH:MM 时按秒 00 处理', () => {
    const q = parseMessageLocatorQuery('王五14:30说了什么');
    expect(q?.time).toBe('14:30:00');
  });

  it('按人+会话+时间精确命中，排除其他会话的同一时刻', () => {
    const { hits } = findExactMessages('李琪骏在zuo耶班群聊的10:06:19说了什么', records);
    expect(hits.length).toBe(1);
    expect(hits[0].segment.text).toContain('工资表已经发群里了');
    expect(hits[0].record.id).toBe('c1');
    expect(hits[0].clock).toBe('10:06:19');
  });

  it('说话人带括号备注也能匹配', () => {
    const { hits } = findExactMessages('韩鑫昊在zuo耶班群聊10:06:20说了什么', records);
    expect(hits.length).toBe(1);
    expect(hits[0].segment.speaker).toBe('韩鑫昊（大宝）');
  });

  it('没有时间点的普通问题不触发定位', () => {
    expect(parseMessageLocatorQuery('续约金额是多少')).toBeNull();
    expect(findExactMessages('续约金额是多少', records).hits).toHaveLength(0);
  });

  it('时间越界不解析', () => {
    expect(parseMessageLocatorQuery('某人25:99:99说了什么')).toBeNull();
  });

  it('格式化答复含会话名、说话人与原文', () => {
    const { hits } = findExactMessages('李琪骏在zuo耶班群聊的10:06:19说了什么', records);
    const answer = formatExactMessageAnswer(hits);
    expect(answer).toContain('10:06:19');
    expect(answer).toContain('zuo耶班群聊');
    expect(answer).toContain('李琪骏');
    expect(answer).toContain('工资表已经发群里了');
  });
});
