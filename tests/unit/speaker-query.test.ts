import { describe, expect, it } from 'vitest';
import type { ConversationRecord } from '@convo/shared';
import { answerSpeakerQuestion, parseSpeakerQuestion } from '../../apps/desktop/src/services/speakerQuery';

function makeRecord(speaker: string, text: string, time: string, title = 'zuo耶班群聊'): ConversationRecord {
  return {
    id: `rec-${speaker}-${time}`,
    sourceType: 'wechat',
    sourceHash: 'h',
    title,
    participants: [speaker],
    startedAt: time,
    endedAt: time,
    deviceId: 'd',
    processingMode: 'local',
    segments: [{ id: `seg-${speaker}-${time}`, speaker, text, startedAt: time, kind: 'text' }],
    consent: { granted: true, scope: 'local', grantedAt: time },
    createdAt: time,
    schemaVersion: 1
  } as unknown as ConversationRecord;
}

const records: ConversationRecord[] = [
  makeRecord('我', '手掐彭于晏脚踩吴彦祖', '2026-11-28T10:06:19+08:00'),
  makeRecord('我', '能不能发点可爱的表情包', '2026-11-28T10:07:00+08:00'),
  makeRecord('李琪骏（熊大）', '奶群', '2026-11-28T10:06:30+08:00'),
  makeRecord('李琪骏（熊大）', '全是奶龙', '2026-11-28T10:06:45+08:00'),
  makeRecord('鞋子会飞', '收到', '2026-11-28T10:08:00+08:00')
];

describe('parseSpeakerQuestion', () => {
  it('解析明确人名', () => {
    expect(parseSpeakerQuestion('李琪骏说过什么')).toBe('李琪骏');
    expect(parseSpeakerQuestion('李琪骏说了什么')).toBe('李琪骏');
  });

  it('解析代词', () => {
    expect(parseSpeakerQuestion('我说过什么')).toBe('我');
    expect(parseSpeakerQuestion('他说了什么')).toBe('他');
  });

  it('不误伤任务查询与其他问法', () => {
    expect(parseSpeakerQuestion('我还有哪些待办')).toBeNull();
    expect(parseSpeakerQuestion('10:06:19谁发言了')).toBeNull();
    expect(parseSpeakerQuestion('续约的金额是多少')).toBeNull();
  });
});

describe('answerSpeakerQuestion（截图场景）', () => {
  it('明确人名直接列举其发言并附引用', () => {
    const result = answerSpeakerQuestion('李琪骏说过什么', records);
    expect(result).not.toBeNull();
    expect(result!.answer).toContain('李琪骏');
    expect(result!.answer).toContain('奶群');
    expect(result!.answer).toContain('全是奶龙');
    expect(result!.answer).not.toContain('手掐彭于晏');
    expect(result!.citations.length).toBeGreaterThan(0);
    expect(result!.clarificationOptions).toBeUndefined();
  });

  it('「我说过什么」先反问确认，给出可点击选项', () => {
    const result = answerSpeakerQuestion('我说过什么', records);
    expect(result).not.toBeNull();
    expect(result!.answer).toContain('我');
    expect(result!.answer).toContain('点选');
    expect(result!.clarificationOptions).toBeDefined();
    const labels = result!.clarificationOptions!.map((o) => o.label);
    expect(labels.some((l) => l.includes('聊天记录里标注为「我」'))).toBe(true);
    expect(labels.some((l) => l.includes('李琪骏'))).toBe(true);
  });

  it('点选「我本人说过什么」后直接列举记录里标注为「我」的发言，不再反问', () => {
    const result = answerSpeakerQuestion('我本人说过什么', records);
    expect(result).not.toBeNull();
    expect(result!.clarificationOptions).toBeUndefined();
    expect(result!.answer).toContain('手掐彭于晏脚踩吴彦祖');
    expect(result!.answer).toContain('能不能发点可爱的表情包');
    expect(result!.answer).not.toContain('奶群');
  });

  it('点选成员名后按该成员发言列举', () => {
    const result = answerSpeakerQuestion('鞋子会飞说过什么', records);
    expect(result).not.toBeNull();
    expect(result!.answer).toContain('收到');
    expect(result!.answer).not.toContain('奶群');
  });

  it('「他/对方」等裸代词同样先反问', () => {
    expect(answerSpeakerQuestion('他说了什么', records)!.clarificationOptions?.length).toBeGreaterThan(0);
    expect(answerSpeakerQuestion('对方说过什么', records)!.clarificationOptions?.length).toBeGreaterThan(0);
  });

  it('非发言列举问句返回 null，交回 RAG 链路', () => {
    expect(answerSpeakerQuestion('续约金额是多少', records)).toBeNull();
    expect(answerSpeakerQuestion('帮我创建待办：发工资', records)).toBeNull();
  });
});
