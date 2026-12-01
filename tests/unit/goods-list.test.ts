import { describe, expect, it } from 'vitest';
import type { ConversationRecord } from '@convo/shared';
import {
  buildGoodsLists,
  extractGoodsList,
  formatAmount,
  formatGoodsCount,
  formatItemLine,
  GOODS_LIST_MAX,
  goodsListCommand
} from '../../apps/desktop/src/services/goodsList';

function record(title: string, lines: Array<[string, string]>, startedAt = '2026-11-26T09:12:00+08:00'): ConversationRecord {
  return {
    id: `conv_${title}`,
    sourceType: 'chat-import',
    sourceHash: 'hash',
    title,
    participants: ['我', '对方'],
    startedAt,
    deviceId: 'test',
    processingMode: 'local',
    segments: lines.map(([speaker, text], index) => ({
      id: `s${index}`,
      speaker,
      text,
      startedAt,
      kind: 'text' as const,
      sourceRef: `messages[${index}]`
    })),
    consent: { granted: true, grantedAt: startedAt, source: 'test' },
    createdAt: startedAt,
    schemaVersion: 1
  };
}

describe('货品清单抽取', () => {
  it('把一条订货消息拆成货品 + 数量，并排除包装规格', () => {
    const list = extractGoodsList(
      record('川香阁火锅-李总', [
        ['我', '李总好，不忙。您说的“麻婆”是花椒还是麻婆豆腐底料？'],
        ['李总', '花椒要5斤，二荆条干辣椒段8斤，香叶2斤，八角3斤，老抽2箱（12瓶/箱），味精10斤。']
      ])
    );
    expect(list).not.toBeNull();
    expect(list!.title).toBe('川香阁火锅-李总');
    expect(list!.items.map(formatItemLine)).toEqual([
      '花椒 5 斤',
      '二荆条干辣椒段 8 斤',
      '香叶 2 斤',
      '八角 3 斤',
      '老抽 2 箱',
      '味精 10 斤'
    ]);
  });

  it('价格、抹零、日期不会被当成数量', () => {
    const list = extractGoodsList(
      record('鲜又多生鲜超市-王采购', [
        ['王采购', '千禾生抽2箱，海天老抽1箱。'],
        ['我', '这批货总价3860，给您抹到3800整，再送您两包鸡精试用装，行不？'],
        ['王采购', '2026年11月27日下午派人去拉，花椒最多每斤少5毛。']
      ])
    );
    expect(list!.items.map(formatItemLine)).toEqual(['千禾生抽 2 箱', '海天老抽 1 箱']);
  });

  it('同一货品重复出现时以最后一次为准', () => {
    const list = extractGoodsList(
      record('老街烧烤摊-赵哥', [
        ['赵哥', '孜然颗粒3斤，粗辣椒粉5斤。'],
        ['赵哥', '孜然颗粒4斤，粗辣椒粉5斤。']
      ])
    );
    expect(list!.items.map(formatItemLine)).toEqual(['孜然颗粒 4 斤', '粗辣椒粉 5 斤']);
  });

  it('口头前缀与品牌前缀都能清掉多余的字', () => {
    const list = extractGoodsList(
      record('粤港茶餐厅-陈老板', [
        ['陈老板', '那再给我来点沙茶酱6瓶，柱候酱4瓶，蚝油8瓶，生抽1箱（12瓶）。'],
        ['我', '好的，数量麻烦您说一下。']
      ])
    );
    expect(list!.items.map((item) => item.name)).toEqual(['沙茶酱', '柱候酱', '蚝油', '生抽']);
  });

  it('货品名里带「块」字不会被当成价格单位丢掉', () => {
    const list = extractGoodsList(
      record('社区便利店-吴姐', [['吴姐', '咖喱块2盒，芥末膏3支，郫县豆瓣酱2瓶。']])
    );
    expect(list!.items.map(formatItemLine)).toEqual(['咖喱块 2 盒', '芥末膏 3 支', '郫县豆瓣酱 2 瓶']);
  });

  it('转发汇总、聊天记录标记和购买记录不会被当成货品', () => {
    const list = extractGoodsList(
      record('易丙君', [
        ['系统', '君姐购买过的商品 | 3 斤'],
        ['我', '我购买 9 件'],
        ['系统', '[聊天记录] 7 条'],
        ['对方', '花椒5斤']
      ])
    );
    expect(list!.items.map(formatItemLine)).toEqual(['花椒 5 斤']);
  });

  it('没有货品时返回 null，不硬造清单', () => {
    const list = extractGoodsList(
      record('闲聊', [
        ['我', '在吗？'],
        ['对方', '在的，明天聊。']
      ])
    );
    expect(list).toBeNull();
  });

  it('批量汇总只保留能生成清单的会话，并给出全局计数', () => {
    const lists = buildGoodsLists([
      record('川香阁火锅-李总', [['李总', '花椒要5斤，香叶2斤。']]),
      record('闲聊', [['对方', '好的。']]),
      record('湘菜馆-周总', [['周总', '坛坛香剁椒3坛，野山椒泡椒2瓶。']])
    ]);
    expect(lists).toHaveLength(2);
    expect(formatGoodsCount(lists)).toContain('共 2 条会话可生成货品清单');
    expect(formatGoodsCount(lists)).toContain('合计 4 项货品');
  });

  it('识别「要一份货品清单」这类命令，但不劫持普通提问', () => {
    for (const question of ['生成货品清单', '帮我列一份可打印的货品清单', '导出货物清单', '货品清单']) {
      expect(goodsListCommand(question), question).toBe(true);
    }
    for (const question of ['这单货怎么算', '花椒多少钱', '货品清单能不能改一下时间']) {
      expect(goodsListCommand(question), question).toBe(false);
    }
  });

  it('清单不带日期：备注留空，由用户自己填', () => {
    const record: ConversationRecord = {
      id: 'd1',
      sourceType: 'chat-import',
      sourceHash: 'h',
      title: '川香阁火锅-李总',
      participants: [],
      deviceId: 'd',
      processingMode: 'local',
      createdAt: '2026-11-26T09:42:00+08:00',
      schemaVersion: 1,
      consent: { granted: true, grantedAt: '', source: '' },
      segments: [
        {
          id: 's1',
          speaker: '李总',
          startedAt: '2026-11-26T09:42:00+08:00',
          kind: 'text',
          text: '花椒要5斤，二荆条干辣椒段8斤。'
        }
      ]
    };
    const list = extractGoodsList(record);
    expect(list?.remark).toBe('');
    expect(JSON.stringify(list)).not.toMatch(/\d{4}年\d{1,2}月\d{1,2}日/);
  });

  it('数量格式化去掉多余的 0', () => {
    expect(formatAmount({ name: '花椒', amount: '5.0', unit: '斤' })).toBe('5 斤');
    expect(formatAmount({ name: '八角', amount: '1.50', unit: '公斤' })).toBe('1.5 公斤');
  });
});


describe('一次合并上限', () => {
  it('上限已提高到 50 条会话', () => {
    expect(GOODS_LIST_MAX).toBe(50);
    expect(formatGoodsCount([])).toContain('一次最多合并 50 条');
  });
});
