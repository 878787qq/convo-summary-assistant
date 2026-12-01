import { describe, expect, it } from 'vitest';
import type { GoodsList } from '../../apps/desktop/src/services/goodsList';
import {
  applyFormat,
  buildGoodsDoc,
  clearCardFormat,
  hasFormatting,
  reorderCards,
  reorderRows,
  setPartRuns,
  styleRange,
  type GoodsDoc
} from '../../apps/desktop/src/services/goodsDoc';
import {
  buildDocxModel,
  buildFileName,
  buildGoodsPrintHtml,
  columnWidthMm,
  DEFAULT_PRINT_SETTINGS,
  describeColumns,
  paperSizeMm,
  planColumns,
  resolveColumns
} from '../../apps/desktop/src/services/goodsPrint';

const lists: GoodsList[] = [
  {
    recordId: 'a',
    title: '川香阁火锅-李总',
    remark: '',
    items: [
      { name: '红花椒', amount: '5', unit: '斤' },
      { name: '二荆条干辣椒段', amount: '8', unit: '斤' }
    ],
    scanned: 7
  },
  {
    recordId: 'b',
    title: '鲜又多生鲜超市-王采购',
    remark: '',
    items: [{ name: '千禾生抽', amount: '2', unit: '箱' }],
    scanned: 7
  }
];

const doc = buildGoodsDoc(lists);

describe('货品清单排版', () => {
  it('标题是客户名，备注紧随其后且是更小的字号', () => {
    const withRemark: GoodsDoc = {
      cards: [{ ...doc.cards[0], remark: '送货地址：后厨收货口' }]
    };
    const html = buildGoodsPrintHtml(withRemark, DEFAULT_PRINT_SETTINGS, 'preview');
    expect(html).toContain('class="title"');
    expect(html).toContain('送货地址：后厨收货口');
    expect(html).toMatch(/\.title\{font-size:16pt/);
    expect(html).toMatch(/\.remark\{font-size:9pt/);
  });

  it('没填备注时不打印任何日期小字', () => {
    const html = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'print');
    expect(html).not.toContain('class="remark"');
    expect(html).not.toMatch(/\d{4}年\d{1,2}月\d{1,2}日/);
  });

  it('货品名与数量在同一行，中间只有一个空格，且没有 1、2、3 标号', () => {
    const html = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'preview');
    expect(html).toContain('<span class="space"> </span>');
    expect(html).not.toMatch(/<ol|<li|list-style:decimal/);
    expect(html).not.toContain('1. 红花椒');
  });

  it('货品名与数量之间不画点线', () => {
    const html = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'print');
    expect(html).not.toContain('class="leader"');
    expect(html).not.toContain('dotted');
  });

  it('纸张、方向、页边距都写进版面', () => {
    const html = buildGoodsPrintHtml(
      doc,
      { ...DEFAULT_PRINT_SETTINGS, paper: 'A5', landscape: true, marginMm: 20, columns: 1 },
      'print'
    );
    expect(html).toContain('@page{size:210mm 148mm;margin:20mm;}');
    expect(paperSizeMm({ ...DEFAULT_PRINT_SETTINGS, paper: 'A5', landscape: true })).toEqual({
      width: 210,
      height: 148
    });
  });

  it('默认自动铺满：A4 纵向排两栏，右侧不留白', () => {
    expect(resolveColumns({ ...DEFAULT_PRINT_SETTINGS, columns: 0 })).toBe(2);
    expect(describeColumns(DEFAULT_PRINT_SETTINGS)).toContain('自动铺满');
    const html = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'print');
    expect(html).toContain('display:flex;gap:9mm;align-items:flex-start;');
    expect(html).toContain('class="cols"');
  });

  it('A5 / B5 也自动排两栏，不再右半页空白', () => {
    const a5 = { ...DEFAULT_PRINT_SETTINGS, paper: 'A5' as const };
    const b5 = { ...DEFAULT_PRINT_SETTINGS, paper: 'B5' as const };
    expect(resolveColumns(a5)).toBe(2);
    expect(resolveColumns(b5)).toBe(2);
    // A5 正文宽 148-30=118mm，两栏各约 54.5mm
    expect(columnWidthMm(a5)).toBeCloseTo((118 - 9) / 2, 1);
    expect(buildGoodsPrintHtml(doc, a5, 'print')).toContain('class="cols"');
    // A4 横向铺满三栏；竖向仍是两栏
    expect(resolveColumns({ ...DEFAULT_PRINT_SETTINGS, landscape: true })).toBe(3);
    expect(resolveColumns({ ...DEFAULT_PRINT_SETTINGS, paper: 'A5', landscape: true })).toBe(2);
  });

  it('字号很大时宁可退回一栏，也不把货品名挤成两行', () => {
    const huge = { ...DEFAULT_PRINT_SETTINGS, paper: 'A5' as const, fontSizePt: 16 };
    expect(resolveColumns(huge)).toBe(1);
    expect(resolveColumns({ ...DEFAULT_PRINT_SETTINGS, columns: 2 })).toBe(2);
  });

  it('选单栏时不再分栏', () => {
    const html = buildGoodsPrintHtml(doc, { ...DEFAULT_PRINT_SETTINGS, columns: 1 }, 'print');
    // 单栏时不包 .cols，正文直接是一列卡片。
    expect(html).not.toContain('class="cols"');
    expect(planColumns(doc, { ...DEFAULT_PRINT_SETTINGS, columns: 1 })).toHaveLength(1);
  });

  it('每份清单单独一页只在打印模式生效', () => {
    const settings = { ...DEFAULT_PRINT_SETTINGS, pageBreakPerList: true };
    expect(buildGoodsPrintHtml(doc, settings, 'print')).toContain('.list+.list{break-before:page;}');
    expect(buildGoodsPrintHtml(doc, settings, 'preview')).not.toContain('break-before:page');
  });

  it('打印版面不画卡片边框，只有 hover/拖动时给虚线提示', () => {
    const html = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'print');
    expect(html).not.toContain('class="list card"');
    expect(html).not.toContain('.list.card{');
    // 边框只作为拖动提示存在，且不会被打印
    expect(html).toContain('.sheet .list:hover{outline:1px dashed');
    expect(html).toContain('@media print{.sheet .grip{display:none;');
  });

  it('关闭备注后标题下不再出现小字', () => {
    const html = buildGoodsPrintHtml(doc, { ...DEFAULT_PRINT_SETTINGS, showRemark: false }, 'print');
    expect(html).not.toContain('class="remark"');
  });

  it('DOCX 模型与版式参数一致，且行内是逐段文字', () => {
    const model = buildDocxModel(doc, { ...DEFAULT_PRINT_SETTINGS, titleAlign: 'center' });
    expect(model.page).toEqual({ widthMm: 210, heightMm: 297 });
    expect(model.columns).toBe(2);
    expect(model.titleAlign).toBe('center');
    expect(model.sections[0].items[0].runs.map((run) => run.text)).toEqual(['红花椒', ' ', '5 斤']);
    expect(model.sections).toHaveLength(2);
  });

  it('HTML 分栏与 DOCX 分栏使用同一份分组，导出不会变样', () => {
    const three = buildGoodsDoc([
      ...lists,
      { recordId: 'c', title: '第三家', remark: '', items: [{ name: '醋', amount: '1', unit: '箱' }], scanned: 1 }
    ]);
    const settings = { ...DEFAULT_PRINT_SETTINGS, columns: 3 as const };
    const groups = planColumns(three, settings);
    const model = buildDocxModel(three, settings);
    const html = buildGoodsPrintHtml(three, settings, 'print');
    expect(groups.length).toBe(3);
    expect(model.columnGroups).toEqual(groups);
    expect(html.match(/class="col"/g)).toHaveLength(3);
    groups.forEach((group, index) => {
      for (const id of group) {
        const cardIndex = three.cards.findIndex((card) => card.id === id);
        expect(model.sections[cardIndex].columnIndex).toBe(index);
      }
    });
  });

  it('导出文件名带日期与份数', () => {
    expect(buildFileName(2, 'pdf')).toMatch(/^货品清单_\d{8}_\d{4}_2份\.pdf$/);
  });
});

describe('清单文档模型', () => {
  it('按字符区间改样式时只动选中的几个字', () => {
    const runs = styleRange([{ text: '二荆条干辣椒段' }], 0, 3, { color: '#B91C1C', bold: true });
    expect(runs.map((run) => run.text)).toEqual(['二荆条', '干辣椒段']);
    expect(runs[0].color).toBe('#B91C1C');
    expect(runs[0].bold).toBe(true);
    expect(runs[1].color).toBeUndefined();
  });

  it('选区跨多段时切开并保持其余文字不变', () => {
    const runs = styleRange(
      [{ text: '红花椒', bold: true }, { text: ' 5 斤' }],
      1,
      5,
      { sizePt: 14 }
    );
    expect(runs.map((run) => run.text)).toEqual(['红', '花椒', ' 5', ' 斤']);
    expect(runs[1].sizePt).toBe(14);
    expect(runs[1].bold).toBe(true);
    expect(runs[3].sizePt).toBeUndefined();
  });

  it('applyFormat 只改对应卡片的那一行', () => {
    const next = applyFormat(
      doc,
      [{ cardId: doc.cards[0].id, rowId: doc.cards[0].items[0].id, part: 'amount', start: 0, end: 2 }],
      { color: '#15803D' }
    );
    expect(next.cards[0].items[0].amount[0].color).toBe('#15803D');
    expect(next.cards[0].items[1].amount[0].color).toBeUndefined();
    expect(next.cards[1].items[0].amount[0].color).toBeUndefined();
    expect(hasFormatting(next)).toBe(true);
  });

  it('标题格式落到卡片上，清除后回到默认', () => {
    const styled = applyFormat(doc, [{ cardId: doc.cards[0].id, part: 'title', start: 0, end: 3 }], {
      sizePt: 20,
      color: '#1D4ED8'
    });
    expect(styled.cards[0].titleSizePt).toBe(20);
    expect(styled.cards[0].titleColor).toBe('#1D4ED8');
    const cleared = clearCardFormat(styled, doc.cards[0].id);
    expect(cleared.cards[0].titleSizePt).toBeUndefined();
    expect(cleared.cards[0].items[0].name[0].color).toBeUndefined();
  });

  it('卡片和货品行都能重排，行不拆开', () => {
    const moved = reorderCards(doc, 0, 1);
    expect(moved.cards.map((card) => card.recordId)).toEqual(['b', 'a']);
    const rows = reorderRows(doc, doc.cards[0].id, 0, 1);
    expect(rows.cards[0].items.map((row) => row.name[0].text)).toEqual([
      '二荆条干辣椒段',
      '红花椒'
    ]);
    expect(rows.cards[0].items[0].amount[0].text).toBe('8 斤');
  });

  it('格式会进到 DOCX 模型的每段文字上', () => {
    const styled = applyFormat(
      doc,
      [{ cardId: doc.cards[0].id, rowId: doc.cards[0].items[0].id, part: 'name', start: 0, end: 3 }],
      { sizePt: 13, color: '#B45309', bold: true }
    );
    const model = buildDocxModel(styled, DEFAULT_PRINT_SETTINGS);
    const runs = model.sections[0].items[0].runs;
    expect(runs[0]).toMatchObject({ text: '红花椒', sizePt: 13, color: '#B45309', bold: true });
    expect(runs[2]).toMatchObject({ text: '5 斤' });
  });
});

describe('输出格式：Word / PDF / 图片', () => {
  it('图片导出用 image 版 HTML：没有分页断点，也没有拖动把手', () => {
    const doc = buildGoodsDoc(lists);
    const image = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'image');
    const print = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'print');
    // 打印版才有 @page；图片版要的是整张长图，分页交给纸张外框。
    expect(print).toContain('@page');
    expect(image).not.toContain('@page');
    // 截给用户打印的图上不能出现 ⠿ / ⋮⋮ 这类编辑痕迹。
    expect(image).toContain('.sheet .grip{display:none;}');
    expect(buildFileName(2, 'png')).toMatch(/_2份\.png$/);
  });

  it('预览与打印共用同一份正文，不会出现「预览好看、导出变样」', () => {
    const doc = buildGoodsDoc(lists);
    const preview = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'preview');
    const print = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'print');
    for (const title of doc.cards.map((card) => card.title)) {
      expect(preview).toContain(title);
      expect(print).toContain(title);
    }
  });
});


describe('直接改文字与标题局部变色', () => {
  it('改货品名/数量/标题会写回模型', () => {
    const doc = buildGoodsDoc(lists);
    const card = doc.cards[0];
    const row = card.items[0];
    const renamed = setPartRuns(doc, card.id, row.id, 'name', [{ text: '青花椒' }]);
    expect(renamed.cards[0].items[0].name[0].text).toBe('青花椒');
    const retitled = setPartRuns(renamed, card.id, undefined, 'title', [{ text: '川香阁-李总' }]);
    expect(retitled.cards[0].title).toBe('川香阁-李总');
    const requantity = setPartRuns(retitled, card.id, row.id, 'amount', [{ text: '8 斤' }]);
    expect(requantity.cards[0].items[0].amount[0].text).toBe('8 斤');
  });

  it('标题只给选中的一段改颜色，其余段落保持默认', () => {
    const doc = buildGoodsDoc(lists);
    const card = doc.cards[0];
    // 「川香阁」三个字改红，后面的名字不变色。
    const styled = applyFormat(
      doc,
      [{ cardId: card.id, part: 'title', start: 0, end: 3 }],
      { color: '#B91C1C' }
    );
    expect(styled.cards[0].titleRuns).toHaveLength(2);
    expect(styled.cards[0].titleRuns?.[0]).toMatchObject({ text: '川香阁', color: '#B91C1C' });
    expect(styled.cards[0].titleColor).toBe('#B91C1C');
    expect(styled.cards[0].titleRuns?.[1].color).toBeUndefined();
    expect(styled.cards[0].title).toBe(card.title);

    const html = buildGoodsPrintHtml(styled, DEFAULT_PRINT_SETTINGS, 'print');
    expect(html).toContain('<span style="color:#B91C1C">川香阁</span>');
    // 没选中的部分不能跟着变红：标题底色仍是默认黑。
    expect(html).toContain('color:#111827');
    expect(html).not.toContain('<span style="color:#B91C1C">火锅-李总</span>');
    const model = buildDocxModel(styled, DEFAULT_PRINT_SETTINGS);
    expect(model.sections[0].titleRuns?.[0]).toMatchObject({ text: '川香阁', color: '#B91C1C' });
  });
});

describe('单面 / 双面打印排版', () => {
  const duplex = { ...DEFAULT_PRINT_SETTINGS, printSide: 'double' as const };

  it('双面每份清单独占一张纸，正反面留不同装订边', () => {
    const doc = buildGoodsDoc(lists);
    const html = buildGoodsPrintHtml(doc, duplex, 'print');
    expect(html).toContain('class="paper front"');
    expect(html).toContain('class="paper back"');
    expect(html).toContain('padding-left:21mm');
    expect(html).toContain('padding-right:21mm');
    expect(html).toContain('@page{size:210mm 297mm;margin:0;}');
  });

  it('奇数份自动补空白背面', () => {
    const one = buildGoodsDoc(lists.slice(0, 1));
    expect(buildGoodsPrintHtml(one, duplex, 'print')).toContain('class="paper blank"');
  });

  it('单面保持连续排版，不预留装订边', () => {
    const doc = buildGoodsDoc(lists);
    const html = buildGoodsPrintHtml(doc, DEFAULT_PRINT_SETTINGS, 'print');
    expect(html).not.toContain('class="paper');
    expect(html).not.toContain('padding-left:21mm');
    expect(html).toContain('@page{size:210mm 297mm;margin:15mm;}');
  });

  it('DOCX 模型带上双面标记', () => {
    expect(buildDocxModel(buildGoodsDoc(lists), duplex).printSide).toBe('double');
    expect(buildDocxModel(buildGoodsDoc(lists), DEFAULT_PRINT_SETTINGS).printSide).toBe('single');
  });
});
