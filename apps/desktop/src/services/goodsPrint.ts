/**
 * 货品清单的打印排版。
 *
 * 同一份可编辑文档（GoodsDoc）同时产出三样东西：
 *  1. 预览用的 HTML（React 直接注入，所以预览里的选中改格式、拖动排序都作用在同一份 DOM 上）；
 *  2. PDF 用的 HTML（同一段渲染，只是把页边距交给 @page）；
 *  3. 给 Rust 生成 .docx 的排版模型（含每段文字的字号/颜色/粗斜体）。
 *
 * 版式默认「自动铺满」：按纸宽算能放几栏，A4 纵向就是两栏，右侧不留大片空白。
 */
import { cardTitleRuns, type GoodsDoc, type TextRun } from './goodsDoc';

export type PaperKey = 'A4' | 'A5' | 'B5';

export interface GoodsPrintSettings {
  paper: PaperKey;
  landscape: boolean;
  marginMm: number;
  /** 中文字体名，直接写进 DOCX 的 font-family 与 HTML 的 font-family。 */
  fontFamily: string;
  fontSizePt: number;
  lineHeight: number;
  /** 0 = 自动铺满（按纸宽算栏数），1/2/3 = 固定栏数。 */
  columns: 0 | 1 | 2 | 3;
  titleAlign: 'left' | 'center';
  showRemark: boolean;
  pageBreakPerList: boolean;
  /** 单面：多份清单连续排版；双面：每份一页、两张一组并留装订边。 */
  printSide: 'single' | 'double';
}

export const PAPER_SIZES: Record<PaperKey, { width: number; height: number; label: string }> = {
  A4: { width: 210, height: 297, label: 'A4 · 210×297mm' },
  A5: { width: 148, height: 210, label: 'A5 · 148×210mm' },
  B5: { width: 176, height: 250, label: 'B5 · 176×250mm' }
};

export const FONT_OPTIONS = [
  { value: '微软雅黑', label: '微软雅黑（默认）' },
  { value: '宋体', label: '宋体（正式）' },
  { value: '黑体', label: '黑体（醒目）' },
  { value: '等线', label: '等线（紧凑）' }
] as const;

export const DEFAULT_PRINT_SETTINGS: GoodsPrintSettings = {
  paper: 'A4',
  landscape: false,
  marginMm: 15,
  fontFamily: '微软雅黑',
  fontSizePt: 11,
  lineHeight: 1.6,
  columns: 0,
  titleAlign: 'left',
  showRemark: true,
  pageBreakPerList: false,
  printSide: 'single'
};

/**
 * 铺满时每栏的目标宽度上限：一栏比这个还宽，右侧就明显空着，应该再多排一栏。
 * 90mm ≈ A4 两栏（85mm）、A5 两栏（54mm）——小而窄的纸也要横向排满。
 */
const MAX_COLUMN_MM = 90;
/** 栏与栏之间的间距，与 CSS 的 column-gap 保持一致。 */
const COLUMN_GAP_MM = 9;
/** 再窄就换行的绝对下限，防止把「货品名 + 数量」挤成两行。 */
const MIN_COLUMN_MM = 46;
/** 双面打印时装订边额外留出的宽度（奇数页靠左、偶数页靠右）。 */
const BINDING_MM = 6;

export function paperSizeMm(settings: GoodsPrintSettings): { width: number; height: number } {
  const base = PAPER_SIZES[settings.paper];
  return settings.landscape
    ? { width: base.height, height: base.width }
    : { width: base.width, height: base.height };
}

/** 一栏的实际宽度（mm）：可用宽度扣掉栏间距后平均分。 */
export function columnWidthMm(settings: GoodsPrintSettings): number {
  const page = paperSizeMm(settings);
  const content = page.width - settings.marginMm * 2;
  const count = resolveColumns(settings);
  return (content - COLUMN_GAP_MM * (count - 1)) / count;
}

/**
 * 实际栏数：0 表示自动铺满。
 *
 * 不再是「固定 78mm 一栏」——那样 A5（148mm 纸、正文只剩 118mm）永远只排一栏，
 * 右半张纸全空。现在按「每栏不超过 90mm」倒推能排几栏，再检查栏宽是否窄到放不下
 * 一行货品（同时随字号放大而放宽下限），所以 A5/B5 纵向都是两栏，A4 纵向两栏、
 * 横向三栏。
 */
export function resolveColumns(settings: GoodsPrintSettings): number {
  if (settings.columns > 0) return settings.columns;
  const page = paperSizeMm(settings);
  const content = page.width - settings.marginMm * 2;
  let count = Math.ceil(content / MAX_COLUMN_MM);
  count = Math.max(1, Math.min(3, count));
  // 字号越大，一行字越宽；栏太窄就退回上一档，宁可少一栏也不要挤成两行。
  const minWidth = Math.max(MIN_COLUMN_MM, settings.fontSizePt * 3.6);
  while (count > 1 && (content - COLUMN_GAP_MM * (count - 1)) / count < minWidth) {
    count -= 1;
  }
  return count;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function titleSizePt(settings: GoodsPrintSettings): number {
  return Math.min(24, Math.max(12, settings.fontSizePt + 5));
}

/**
 * 标题字号随栏宽自适应：客户名较长、栏又较窄时（A5 两栏每栏 54mm）自动收一点，
 * 保证「鲜又多生鲜超市-王采购」这种名字不会在栏里折成两行。
 */
export function autoTitleSizePt(settings: GoodsPrintSettings, title: string): number {
  const base = titleSizePt(settings);
  const chars = Math.max(6, Array.from(title).length);
  const fit = Math.floor((columnWidthMm(settings) / (chars * 0.3528)) * 10) / 10;
  return Math.max(settings.fontSizePt + 1, Math.min(base, fit));
}

/**
 * 整份文件统一用一个标题字号：取所有客户名里「最长的那份」能放下的字号，
 * 免得同一页上有的标题 16pt、有的 14pt，看着像排版出错。
 */
export function docTitleSizePt(doc: GoodsDoc, settings: GoodsPrintSettings): number {
  let size = titleSizePt(settings);
  for (const card of doc.cards) {
    size = Math.min(size, autoTitleSizePt(settings, card.title));
  }
  return Math.max(settings.fontSizePt + 1, Math.floor(size * 2) / 2);
}

function remarkSizePt(settings: GoodsPrintSettings): number {
  return Math.max(7, settings.fontSizePt - 2);
}

function cssColor(value: string | undefined, fallback: string): string {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

/** 单段文字的内联样式；没有自定义时返回空串，导出的 HTML 更干净。 */
export function runCss(run: TextRun): string {
  const parts: string[] = [];
  if (run.sizePt) parts.push(`font-size:${run.sizePt}pt`);
  if (run.color) parts.push(`color:${cssColor(run.color, '#111827')}`);
  if (run.bold) parts.push('font-weight:700');
  if (run.italic) parts.push('font-style:italic');
  return parts.join(';');
}

function runsHtml(runs: TextRun[]): string {
  return runs
    .map((run) => {
      const css = runCss(run);
      const text = escapeHtml(run.text);
      return css ? `<span style="${css}">${text}</span>` : text;
    })
    .join('');
}

function cardHtml(
  doc: GoodsDoc,
  cardId: string,
  settings: GoodsPrintSettings,
  withHandles: boolean,
  baseTitlePt: number
): string {
  const card = doc.cards.find((item) => item.id === cardId);
  if (!card) return '';
  const grip = withHandles
    ? `<span class="grip" draggable="true" data-drag="card" data-card="${escapeHtml(card.id)}" title="拖动调整顺序">⠿</span>`
    : '';
  // 有分段标题时，整段的默认色必须是黑色：否则「只把前三个字改红」会把整个标题染红。
  const titleFallback = card.titleRuns?.length ? '#111827' : cssColor(card.titleColor, '#111827');
  const titleStyle = [
    `font-size:${card.titleSizePt ?? baseTitlePt}pt`,
    `color:${titleFallback}`,
    `text-align:${settings.titleAlign}`
  ].join(';');
  const remark =
    settings.showRemark && card.remark.trim()
      ? `<p class="remark" style="font-size:${remarkSizePt(settings)}pt;text-align:${settings.titleAlign}">${escapeHtml(card.remark)}</p>`
      : '';
  const rows = card.items
    .map(
      (row, index) =>
        `<div class="row" data-card="${escapeHtml(card.id)}" data-row="${escapeHtml(row.id)}" data-index="${index}">` +
        `<span class="grip grip-row" draggable="true" data-drag="row" data-card="${escapeHtml(card.id)}" data-row="${escapeHtml(row.id)}" title="拖动调整这一行">⋮⋮</span>` +
        `<span class="name" data-part="name" data-card="${escapeHtml(card.id)}" data-row="${escapeHtml(row.id)}"${withHandles ? ' contenteditable="true" spellcheck="false"' : ''}>${runsHtml(row.name)}</span>` +
        `<span class="space"> </span>` +
        `<span class="qty" data-part="amount" data-card="${escapeHtml(card.id)}" data-row="${escapeHtml(row.id)}"${withHandles ? ' contenteditable="true" spellcheck="false"' : ''}>${runsHtml(row.amount)}</span>` +
        `</div>`
    )
    .join('');
  return (
    `<section class="list" data-card="${escapeHtml(card.id)}">` +
    `${grip}<h1 class="title" data-part="title" data-card="${escapeHtml(card.id)}"${withHandles ? ' contenteditable="true" spellcheck="false"' : ''} style="${titleStyle}">${runsHtml(cardTitleRuns(card))}</h1>` +
    `${remark}${rows}</section>`
  );
}

/**
 * 版面 CSS：预览与 PDF 共用同一份规则，只有 .sheet 的尺寸/页边距写法不同，
 * 这样「预览好看、导出变样」的经典问题不会出现。
 */
export function goodsDocCss(settings: GoodsPrintSettings, mode: 'preview' | 'print' | 'image'): string {
  const page = paperSizeMm(settings);
  const duplex = settings.printSide === 'double';
  const pad = settings.marginMm;
  // 显式分栏：HTML 用 flex 并排，每栏宽度由 planColumns 的分组决定。
  // 不再用 column-count——浏览器和 Word 的分栏算法不同，导出的文件会「变样」。
  const columnCss = `.sheet .cols{display:flex;gap:${COLUMN_GAP_MM}mm;align-items:flex-start;}
.sheet .col{flex:1 1 0;min-width:0;}`;
  // 图片导出是「截一张给用户打印的图」，拖动把手、悬停边框都必须消失，所以单独一档。
  const sheetCss =
    mode === 'print'
      ? duplex
        ? `@page{size:${page.width}mm ${page.height}mm;margin:0;}html,body{margin:0;padding:0;background:#fff}`
        : `@page{size:${page.width}mm ${page.height}mm;margin:${settings.marginMm}mm;}html,body{margin:0;padding:0;background:#fff}`
      : `.sheet{width:${page.width}mm;min-height:${page.height}mm;padding:${duplex ? 0 : settings.marginMm}mm;box-sizing:border-box;background:#fff;}`;
  const pageBreak = settings.pageBreakPerList && mode === 'print' && !duplex ? '.list+.list{break-before:page;}' : '';

  // 双面：每份清单独占一张纸，正反面成对。奇数份补一张空白背面，装订时不会翻错。
  const duplexCss = duplex
    ? `.sheet .paper{width:${page.width}mm;height:${(page.height - 0.4).toFixed(1)}mm;box-sizing:border-box;padding:${pad}mm;position:relative;break-after:page;page-break-after:always;overflow:hidden;}
.sheet .paper.front{padding-left:${pad + BINDING_MM}mm;}
.sheet .paper.back{padding-right:${pad + BINDING_MM}mm;}
.sheet .paper.blank:after{content:"";display:block;}
.sheet .paper:last-child{break-after:auto;page-break-after:auto;}
${mode === 'print' ? '' : `.sheet .paper:not(:last-child){margin-bottom:6mm;border-bottom:1px dashed rgba(79,107,255,.35);}
.sheet .paper.front:before,.sheet .paper.back:before{position:absolute;top:1mm;color:#9CA3AF;font-size:8px;content:"正面 · 装订边在左";}
.sheet .paper.back:before{left:auto;right:1mm;content:"背面 · 装订边在右";}
.sheet .paper.blank:before{content:"空白背面";left:1mm;}`}`
    : '';

  return `${sheetCss}
${columnCss}
.sheet{font-family:"${settings.fontFamily}","Microsoft YaHei",sans-serif;color:#111827;font-size:${settings.fontSizePt}pt;line-height:${settings.lineHeight};-webkit-print-color-adjust:exact;print-color-adjust:exact;}
/* 全部规则都挂在 .sheet 下：预览时这段样式和应用自身的类名互不干扰。 */
.sheet .list{position:relative;break-inside:avoid;page-break-inside:avoid;margin:0 0 6mm;padding:0;border-radius:2mm;}
/* 边框只作为「可以整块拖动」的提示：鼠标移上去或正在拖动时才出现，打印时永远不画。 */
.sheet .list:hover{outline:1px dashed #9CA3AF;outline-offset:2mm;}
.sheet .list.dragging{outline:1px dashed #4F6BFF;outline-offset:2mm;opacity:.42;}
.sheet .row.dragging{opacity:.35;}
.sheet .title{font-size:${titleSizePt(settings)}pt;line-height:1.3;margin:0 0 1.6mm;font-weight:700;letter-spacing:0.3px;}
.sheet .remark{font-size:${remarkSizePt(settings)}pt;line-height:1.4;color:#6B7280;margin:0 0 1.8mm;}
.sheet .row{position:relative;break-inside:avoid;page-break-inside:avoid;line-height:inherit;}

.sheet .name{white-space:nowrap;}
.sheet .space{white-space:pre;}
.sheet .qty{white-space:nowrap;font-variant-numeric:tabular-nums;}
/* 拖动把手放在页边距/栏间距里，平时淡显，hover 时加深；给足点击面积并禁用触摸滚动。 */
.sheet .grip{position:absolute;left:-5mm;top:0;width:4.6mm;text-align:center;opacity:.2;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none;font-size:10px;line-height:1.25;color:#6B7280;letter-spacing:-1px;}
.sheet .grip:active{cursor:grabbing;}
.sheet .grip-row{left:auto;right:-5mm;top:50%;transform:translateY(-50%);}
.sheet .list:hover>.grip,.sheet .row:hover>.grip,.sheet .grip:hover{opacity:.95;}
/* 拖动中跟着鼠标走的「幽灵卡片」：和真实卡片同一套样式，只是换成半透明浮层。 */
.sheet.ghost{width:auto;min-height:0;padding:0;background:transparent;}
.sheet.ghost .grip{display:none;}
.sheet.ghost .list{background:#fff;padding:2mm 3mm;border-radius:3mm;outline:1px solid rgba(79,107,255,.5);outline-offset:0;box-shadow:0 18px 42px rgba(17,24,39,.24);margin:0;}
.sheet.ghost .list:hover{outline:1px solid rgba(79,107,255,.5);}
.sheet.ghost .row{background:transparent;padding:0;box-shadow:none;}
/* 单独拖一行时没有卡片外框，就把这一行本身做成一张小卡片。 */
.sheet.ghost-row .row{background:#fff;padding:1.4mm 2.6mm;border-radius:2mm;outline:1px solid rgba(79,107,255,.45);box-shadow:0 12px 26px rgba(17,24,39,.22);}
@media print{.sheet .grip{display:none;}.sheet .list{outline:none!important;}}
/* 输出图片时不需要任何编辑痕迹：把手、悬停虚线全部藏掉。 */
${mode === 'image' ? '.sheet .grip{display:none;}.sheet .list:hover{outline:none;}' : ''}
/* 预览里直接改文字：给一点可编辑提示，但不改变打印出来的样子。 */
${mode === 'preview' ? '.sheet [contenteditable]{cursor:text;outline:none;}.sheet [contenteditable]:hover{background:rgba(79,107,255,.06);box-shadow:0 1px 0 rgba(79,107,255,.35);}' : ''}
${duplexCss}
${pageBreak}`;
}

/**
 * 把卡片明确分到每一栏，HTML 与 DOCX 共用这一份结果。
 *
 * CSS 的 column-count 与 Word 的 w:cols 都是「浏览器/Office 自己决定在哪断开」，
 * 两边算法不同：预览是一栏填满再下一栏、且会尽量等高；Word 分栏后手机/WPS 又常
 * 常按单栏渲染，于是出现「预览三栏、发到手机变一栏」。这里改成显式分栏：
 * 先按估算高度把卡片平均分成 N 组，HTML 用 flex 分栏、DOCX 用无边框表格分栏，
 * 两端的分组与顺序完全一致，任何阅读器都按同一布局显示。
 */
export function planColumns(doc: GoodsDoc, settings: GoodsPrintSettings): string[][] {
  const count = resolveColumns(settings);
  // 双面 / 每份单独一页：每张纸只放一份清单，纸张内部不再分栏。
  if (settings.printSide === 'double' || settings.pageBreakPerList || count <= 1) {
    return doc.cards.length ? [doc.cards.map((card) => card.id)] : [];
  }
  const groups: string[][] = Array.from({ length: count }, () => []);
  const weight = (card: (typeof doc.cards)[number]) =>
    1.4 + (settings.showRemark && card.remark.trim() ? 1 : 0) + card.items.length;
  const total = doc.cards.reduce((sum, card) => sum + weight(card), 0);
  const target = total / count;
  let column = 0;
  let filled = 0;
  for (const card of doc.cards) {
    const next = weight(card);
    // 已装到目标高度就换栏；最后一栏装下所有剩余，避免出现只有一行的空栏。
    if (column < count - 1 && filled > 0 && filled + next / 2 > target) {
      column += 1;
      filled = 0;
    }
    groups[column].push(card.id);
    filled += next;
  }
  return groups.filter((group) => group.length > 0);
}

function buildBody(
  doc: GoodsDoc,
  settings: GoodsPrintSettings,
  mode: 'preview' | 'print' | 'image',
  withHandles: boolean
): string {
  const titlePt = docTitleSizePt(doc, settings);
  const render = (cardId: string) => cardHtml(doc, cardId, settings, withHandles, titlePt);
  if (settings.printSide === 'double') {
    const pages: string[] = [];
    for (let index = 0; index < doc.cards.length; index += 2) {
      const front = render(doc.cards[index].id);
      const back = doc.cards[index + 1] ? render(doc.cards[index + 1].id) : '';
      pages.push(`<div class="paper front">${front}</div>`);
      pages.push(`<div class="paper ${back ? 'back' : 'blank'}">${back}</div>`);
    }
    return pages.join('');
  }
  // 单面：显式分栏，每栏是一个独立的 div；顺序与 DOCX 表格的列完全一致。
  const groups = planColumns(doc, settings);
  if (groups.length <= 1) {
    return doc.cards.map((card) => render(card.id)).join('');
  }
  return `<div class="cols">${groups
    .map((ids) => `<div class="col">${ids.map(render).join('')}</div>`)
    .join('')}</div>`;
}

export function buildGoodsPrintHtml(
  doc: GoodsDoc,
  settings: GoodsPrintSettings,
  mode: 'preview' | 'print' | 'image'
): string {
  const body = buildBody(doc, settings, mode, false);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<style>${goodsDocCss(settings, mode)}
html,body{margin:0;padding:0;background:#fff;}</style></head>
<body><div class="sheet">${body}</div></body></html>`;
}

/** 预览用：只给正文片段（卡片），带拖动把手与「图」按钮。 */
export function buildGoodsPreviewBody(doc: GoodsDoc, settings: GoodsPrintSettings): string {
  return buildBody(doc, settings, 'preview', true);
}

// ---------------------------------------------------------------- DOCX 模型

export interface DocxRun {
  text: string;
  sizePt?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
}

export interface DocxSection {
  title: string;
  /** 标题里被单独改过样式的字；Word 侧逐段绘制。 */
  titleRuns?: DocxRun[];
  remark: string;
  items: Array<{ runs: DocxRun[] }>;
  titleSizePt?: number;
  titleColor?: string;
  lineHeight?: number;
  /** 这张卡片属于第几栏；Rust 据此把卡片放进表格的对应单元格。 */
  columnIndex?: number;
}

export interface GoodsDocxModel {
  page: { widthMm: number; heightMm: number };
  marginMm: number;
  columns: number;
  fontName: string;
  fontSizePt: number;
  titleSizePt: number;
  remarkSizePt: number;
  lineHeight: number;
  titleAlign: 'left' | 'center';
  showRemark: boolean;
  pageBreakPerList: boolean;
  printSide: 'single' | 'double';
  /**
   * 每栏包含哪些卡片的 id（顺序即栏内顺序）。Rust 据此画无边框表格，
   * 保证导出的 DOCX 与预览、PDF、PNG 用的是同一份分栏结果。
   */
  columnGroups: string[][];
  sections: DocxSection[];
}

function toDocxRuns(runs: TextRun[]): DocxRun[] {
  return runs
    .filter((run) => run.text.length > 0)
    .map((run) => ({
      text: run.text,
      sizePt: run.sizePt,
      color: run.color,
      bold: run.bold,
      italic: run.italic
    }));
}

/** .docx 排版模型：Rust 侧只做机械绘制，不再猜测版式。 */
export function buildDocxModel(doc: GoodsDoc, settings: GoodsPrintSettings): GoodsDocxModel {
  const page = paperSizeMm(settings);
  const titlePt = docTitleSizePt(doc, settings);
  const columnGroups = planColumns(doc, settings);
  const columnOf = new Map<string, number>();
  columnGroups.forEach((group, index) => group.forEach((id) => columnOf.set(id, index)));
  return {
    page: { widthMm: page.width, heightMm: page.height },
    marginMm: settings.marginMm,
    columns: resolveColumns(settings),
    columnGroups,
    fontName: settings.fontFamily,
    fontSizePt: settings.fontSizePt,
    titleSizePt: titlePt,
    remarkSizePt: remarkSizePt(settings),
    lineHeight: settings.lineHeight,
    titleAlign: settings.titleAlign,
    showRemark: settings.showRemark,
    pageBreakPerList: settings.pageBreakPerList,
    printSide: settings.printSide,
    sections: doc.cards.map((card) => ({
      title: card.title,
      titleRuns: card.titleRuns ? toDocxRuns(card.titleRuns) : undefined,
      remark: settings.showRemark ? card.remark : '',
      titleSizePt: card.titleSizePt ?? titlePt,
      titleColor: card.titleColor,
      lineHeight: card.lineHeight,
      columnIndex: columnOf.get(card.id),
      items: card.items.map((row) => ({
        // 名称与数量之间固定一个空格，导出后也是一行。
        runs: [...toDocxRuns(row.name), { text: ' ' }, ...toDocxRuns(row.amount)]
      }))
    }))
  };
}

/** 保存名：货品清单_20261130_2055_3份。 */
export function buildFileName(count: number, extension: 'docx' | 'pdf' | 'png'): string {
  const stamp = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`;
  const time = `${pad(stamp.getHours())}${pad(stamp.getMinutes())}`;
  return `货品清单_${date}_${time}_${count}份.${extension}`;
}

/** 供界面显示：A4 自动铺满会排几栏。 */
export function describeColumns(settings: GoodsPrintSettings): string {
  const columns = resolveColumns(settings);
  return settings.columns > 0 ? `${columns} 栏（固定）` : `${columns} 栏（自动铺满纸宽）`;
}
