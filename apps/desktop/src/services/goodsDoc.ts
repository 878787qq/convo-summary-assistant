/**
 * 货品清单的可编辑文档模型。
 *
 * 抽取结果（GoodsList）是只读快照；这里把它变成「卡片 → 货品行 → 文本片段」的结构，
 * 每段文本可以单独带字号/颜色/粗斜体，所以预览里选中几个字就能像 Word 一样改格式，
 * 而且导出 HTML / DOCX 都从这份模型出发，不会出现「预览改了、导出没变」。
 */
import type { GoodsList } from './goodsList';

export interface TextRun {
  text: string;
  /** 绝对字号（pt）；不填则跟随版式设置。 */
  sizePt?: number;
  /** #RRGGBB；不填则跟随版式设置。 */
  color?: string;
  bold?: boolean;
  italic?: boolean;
}

export interface DocRow {
  id: string;
  name: TextRun[];
  amount: TextRun[];
}

export interface DocCard {
  id: string;
  recordId: string;
  title: string;
  /** 标题也可以逐字设样式：选中一部分改颜色时只改这几段。缺省时用 title。 */
  titleRuns?: TextRun[];
  remark: string;
  items: DocRow[];
  /** 卡片级覆盖：标题字号、标题颜色、行距倍数。 */
  titleSizePt?: number;
  titleColor?: string;
  lineHeight?: number;
}

export interface GoodsDoc {
  cards: DocCard[];
}

export interface RunStyle {
  sizePt?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
}

export type DocPart = 'title' | 'name' | 'amount';

/** 一段选中范围：卡片 + 行 + 部位 + 字符区间。 */
export interface DocSelection {
  cardId: string;
  rowId?: string;
  part: DocPart;
  start: number;
  end: number;
}

export function runsText(runs: TextRun[]): string {
  return runs.map((run) => run.text).join('');
}

/** 标题的文字片段：老数据没有 titleRuns 时退回整段标题。 */
export function cardTitleRuns(card: DocCard): TextRun[] {
  return card.titleRuns?.length ? card.titleRuns : [{ text: card.title }];
}

/** 浏览器会把 #RRGGBB 读成 rgb(...)，这里统一转回 #RRGGBB。 */
function colorToHex(value: string): string | undefined {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  const match = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!match) return undefined;
  return `#${match.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`;
}

/** 从 `<span style="...">` 上读出显式样式；没写的样式保持缺省，不继承上一 run。 */
function styleOf(element: HTMLElement): RunStyle {
  const style: RunStyle = {};
  const color = colorToHex(element.style.color);
  if (color) style.color = color;
  const size = Number.parseFloat(element.style.fontSize);
  if (Number.isFinite(size) && element.style.fontSize.includes('pt')) style.sizePt = size;
  if (element.style.fontWeight === '700' || element.style.fontWeight === 'bold') style.bold = true;
  if (element.style.fontStyle === 'italic') style.italic = true;
  return style;
}

/**
 * 预览里直接改文字后，把 [data-part] 节点的 DOM 收回到 TextRun[]。
 * 只认 text node 和包着它的 span：用户敲字、删字都不会丢掉已经设好的部分颜色。
 */
export function runsFromElement(element: HTMLElement, inherited: RunStyle = {}): TextRun[] {
  const out: TextRun[] = [];
  const walk = (node: Node, style: RunStyle) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      if (text) out.push({ text, ...style });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const child = node as HTMLElement;
    if (child.tagName === 'BR') {
      out.push({ text: '\n', ...style });
      return;
    }
    // div/p 是浏览器在 contentEditable 里回车时自己加的，按换行处理。
    const next = child.style.length > 0 ? { ...style, ...styleOf(child) } : style;
    for (const grand of Array.from(child.childNodes)) walk(grand, next);
  };
  for (const child of Array.from(element.childNodes)) walk(child, inherited);
  return mergeRuns(out);
}

/** 把某一段（标题 / 某行货品名 / 数量）的文本连同逐字样式写回文档。 */
export function setPartRuns(
  doc: GoodsDoc,
  cardId: string,
  rowId: string | undefined,
  part: DocPart,
  runs: TextRun[]
): GoodsDoc {
  return updateCard(doc, cardId, (card) => {
    if (part === 'title') {
      return { ...card, title: runsText(runs), titleRuns: runs };
    }
    return {
      ...card,
      items: card.items.map((row) => (row.id === rowId ? { ...row, [part]: runs } : row))
    };
  });
}

/**
 * 把预览里所有被直接改过的文字一次性收回模型。
 * 没变化的部位返回同一份 doc，避免重绘把用户正在输入的选区冲掉。
 */
export function syncDocFromDom(doc: GoodsDoc, root: HTMLElement): GoodsDoc {
  let next = doc;
  root.querySelectorAll<HTMLElement>('[data-part]').forEach((element) => {
    const cardId = element.dataset.card;
    if (!cardId) return;
    const part = element.dataset.part as DocPart;
    const rowId = element.dataset.row;
    const runs = runsFromElement(element);
    const text = runsText(runs);
    const current = part === 'title'
      ? cardTitleRuns(next.cards.find((card) => card.id === cardId) ?? { id: cardId, recordId: '', title: '', remark: '', items: [] })
      : (() => {
          const card = next.cards.find((item) => item.id === cardId);
          const row = card?.items.find((item) => item.id === rowId);
          return row ? row[part] : [];
        })();
    if (runsText(current) !== text) {
      next = setPartRuns(next, cardId, rowId, part, runs);
      return;
    }
    // 文字没变但格式变了（例如浏览器把粘贴内容包了一层 span），同样收回来。
    if (JSON.stringify(current.map(stripEmptyStyle)) !== JSON.stringify(runs.map(stripEmptyStyle))) {
      next = setPartRuns(next, cardId, rowId, part, runs);
    }
  });
  return next;
}

function stripEmptyStyle(run: TextRun): TextRun {
  return {
    text: run.text,
    ...(run.sizePt !== undefined ? { sizePt: run.sizePt } : {}),
    ...(run.color !== undefined ? { color: run.color } : {}),
    ...(run.bold ? { bold: true } : {}),
    ...(run.italic ? { italic: true } : {})
  };
}

function mergeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const last = out[out.length - 1];
    if (
      last &&
      last.sizePt === run.sizePt &&
      last.color === run.color &&
      Boolean(last.bold) === Boolean(run.bold) &&
      Boolean(last.italic) === Boolean(run.italic)
    ) {
      last.text += run.text;
      continue;
    }
    out.push({ ...run });
  }
  return out;
}

/**
 * 把 [start, end) 这一段文字换上样式，其余保持不变。
 * 区间按纯文本字符计，跨 run 时自动切开。
 */
export function styleRange(runs: TextRun[], start: number, end: number, patch: RunStyle): TextRun[] {
  const from = Math.max(0, Math.min(start, runsText(runs).length));
  const to = Math.max(from, Math.min(end, runsText(runs).length));
  const out: TextRun[] = [];
  let cursor = 0;
  for (const run of runs) {
    const runStart = cursor;
    const runEnd = cursor + run.text.length;
    cursor = runEnd;
    if (runEnd <= from || runStart >= to) {
      out.push({ ...run });
      continue;
    }
    const localStart = Math.max(0, from - runStart);
    const localEnd = Math.min(run.text.length, to - runStart);
    if (localStart > 0) out.push({ ...run, text: run.text.slice(0, localStart) });
    // patch 里显式写 undefined 表示「清掉这个样式」，所以逐个判断而不是整体展开。
    const styled: TextRun = { text: run.text.slice(localStart, localEnd) };
    const pick = <K extends keyof RunStyle>(key: K) =>
      key in patch ? patch[key] : run[key];
    const size = pick('sizePt');
    const color = pick('color');
    const bold = pick('bold');
    const italic = pick('italic');
    if (size !== undefined) styled.sizePt = size;
    if (color !== undefined) styled.color = color;
    if (bold !== undefined) styled.bold = bold;
    if (italic !== undefined) styled.italic = italic;
    out.push(styled);
    if (localEnd < run.text.length) out.push({ ...run, text: run.text.slice(localEnd) });
  }
  return mergeRuns(out);
}

function updateCard(doc: GoodsDoc, cardId: string, updater: (card: DocCard) => DocCard): GoodsDoc {
  return { ...doc, cards: doc.cards.map((card) => (card.id === cardId ? updater(card) : card)) };
}

/** 对一组选区套样式；同一行有多段选区时依次合并。 */
export function applyFormat(doc: GoodsDoc, selections: DocSelection[], patch: RunStyle): GoodsDoc {
  let next = doc;
  for (const selection of selections) {
    if (selection.part === 'title') {
      next = updateCard(next, selection.cardId, (card) => {
        const runs = styleRange(cardTitleRuns(card), selection.start, selection.end, patch);
        return {
          ...card,
          title: runsText(runs),
          titleRuns: runs,
          titleSizePt: patch.sizePt ?? card.titleSizePt,
          titleColor: patch.color ?? card.titleColor
        };
      });
      continue;
    }
    const key: 'name' | 'amount' = selection.part === 'amount' ? 'amount' : 'name';
    next = updateCard(next, selection.cardId, (card) => ({
      ...card,
      items: card.items.map((row) =>
        row.id === selection.rowId
          ? { ...row, [key]: styleRange(row[key], selection.start, selection.end, patch) }
          : row
      )
    }));
  }
  return next;
}

export function clearCardFormat(doc: GoodsDoc, cardId: string): GoodsDoc {
  return updateCard(doc, cardId, (card) => ({
    ...card,
    titleSizePt: undefined,
    titleColor: undefined,
    titleRuns: undefined,
    lineHeight: undefined,
    items: card.items.map((row) => ({
      ...row,
      name: mergeRuns(row.name.map((run) => ({ text: run.text }))),
      amount: mergeRuns(row.amount.map((run) => ({ text: run.text })))
    }))
  }));
}

export function setCardLineHeight(doc: GoodsDoc, cardId: string, lineHeight: number | undefined): GoodsDoc {
  return updateCard(doc, cardId, (card) => ({ ...card, lineHeight }));
}

/** 拖动/上下移动卡片：fill 是整份文档里卡片的顺序，index 为目标位置。 */
export function reorderCards(doc: GoodsDoc, from: number, to: number): GoodsDoc {
  if (from === to || from < 0 || to < 0 || from >= doc.cards.length) return doc;
  const cards = [...doc.cards];
  const [moved] = cards.splice(from, 1);
  cards.splice(Math.min(to, cards.length), 0, moved);
  return { ...doc, cards };
}

/** 卡片内移动单个货品行；一行始终是「名称 + 数量」，不会拆开。 */
export function reorderRows(doc: GoodsDoc, cardId: string, from: number, to: number): GoodsDoc {
  return updateCard(doc, cardId, (card) => {
    if (from === to || from < 0 || to < 0 || from >= card.items.length) return card;
    const items = [...card.items];
    const [moved] = items.splice(from, 1);
    items.splice(Math.min(to, items.length), 0, moved);
    return { ...card, items };
  });
}

/** 把抽取结果转成可编辑文档；同一份清单重复生成时 id 保持稳定。 */
export function buildGoodsDoc(lists: GoodsList[]): GoodsDoc {
  return {
    cards: lists.map((list, cardIndex) => ({
      id: `card_${list.recordId || cardIndex}`,
      recordId: list.recordId,
      title: list.title,
      remark: list.remark,
      items: list.items.map((item, itemIndex) => ({
        id: `row_${cardIndex}_${itemIndex}`,
        name: [{ text: item.name }],
        amount: [{ text: `${formatQty(item)}` }]
      }))
    }))
  };
}

function formatQty(item: { amount: string; unit: string }): string {
  const value = Number(item.amount);
  const text = Number.isFinite(value) ? String(value) : item.amount;
  return `${text} ${item.unit}`;
}

/** 判断文档里是否已经有用户改过的格式（导出按钮据此提示「含自定义格式」）。 */
export function hasFormatting(doc: GoodsDoc): boolean {
  return doc.cards.some(
    (card) =>
      card.titleSizePt !== undefined ||
      card.titleColor !== undefined ||
      card.titleRuns?.some((run) => run.sizePt || run.color || run.bold || run.italic) ||
      card.lineHeight !== undefined ||
      card.items.some((row) =>
        [...row.name, ...row.amount].some(
          (run) =>
            run.sizePt !== undefined || run.color !== undefined || run.bold || run.italic
        )
      )
  );
}
