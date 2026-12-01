/**
 * 打印预览（可编辑版）。
 *
 * 页面不是 iframe 里的死图，而是一份由 GoodsDoc 渲染出来的真实 DOM：
 *  - 选中文字会浮出格式工具条，可以改字号、颜色、加粗、斜体（选区精确到字，像 Word）；
 *  - 每份清单是一张卡片，标题左侧的 ⠿ 可拖动换位置，右侧 ⋮⋮ 在卡片内调整货品行；
 *  - 货品名和数量永远在同一行，拖动只换行序，不拆行；
 *  - 默认「自动铺满纸宽」，A4/A5/B5 纵向都会排两栏，右侧不再留大片空白。
 * 预览与 PDF 共用同一段 HTML/CSS，DOCX 走同一份模型重绘，所以三处版式一致。
 *
 * 拖动没有用 HTML5 的 drag&drop（在 transform 缩放过的页面里常常收不到事件，
 * 表现就是「按着拖不动」），改成 Pointer Events + 自己画的浮层：
 * 按下即抓住卡片，移动超过 4px 才真正起飞，蓝色指示线告诉你松手会插到哪。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bold,
  CheckCircle2,
  FileDown,
  FileText,
  FolderOpen,
  Italic,
  Loader2,
  MoveUp,
  Palette,
  Printer,
  RotateCcw,
  Type,
  X
} from 'lucide-react';
import { cn, ghostButtonClass, glassCardClass, primaryButtonClass } from '@convo/ui';
import type { GoodsList } from '../services/goodsList';
import {
  applyFormat,
  buildGoodsDoc,
  clearCardFormat,
  hasFormatting,
  reorderCards,
  reorderRows,
  runsText,
  setCardLineHeight,
  syncDocFromDom,
  type DocPart,
  type DocSelection,
  type GoodsDoc
} from '../services/goodsDoc';
import {
  buildDocxModel,
  buildFileName,
  buildGoodsPreviewBody,
  buildGoodsPrintHtml,
  columnWidthMm,
  DEFAULT_PRINT_SETTINGS,
  describeColumns,
  FONT_OPTIONS,
  goodsDocCss,
  PAPER_SIZES,
  paperSizeMm,
  resolveColumns,
  type GoodsPrintSettings,
  type PaperKey
} from '../services/goodsPrint';
import {
  exportGoodsList,
  getGoodsDefaultOutputDir,
  openGoodsPath,
  type GoodsExportResult
} from '../services/goodsExport';
import {
  clearGoodsOutputDir,
  loadGoodsOutputDir,
  loadGoodsPushToWechat,
  saveGoodsOutputDir,
  saveGoodsPushToWechat
} from '../services/goodsPrintPreferences';
import { sendBridgeFile } from '../services/wechatBridge';

interface GoodsListPreviewProps {
  open: boolean;
  lists: GoodsList[];
  onClose: () => void;
}

const MM_TO_PX = 96 / 25.4;

const COLORS = ['#111827', '#B91C1C', '#B45309', '#15803D', '#1D4ED8', '#7C5CFF', '#DB2777'];
const SIZES = [9, 10, 11, 12, 14, 16, 18, 20, 24];

/** 文件名始终跟当前格式一致；用户自定义的名字只保留主干。 */
function withExtension(name: string, extension: 'docx' | 'pdf' | 'png'): string {
  const base = name.trim().replace(/\.(docx|pdf|png)$/i, '').trim();
  return `${base || '货品清单'}.${extension}`;
}

/** 正在拖的东西：按下时只记录起点，移动超过阈值才 active。 */
interface DragState {
  type: 'card' | 'row';
  cardId: string;
  rowId?: string;
  active: boolean;
  x: number;
  y: number;
  startX: number;
  startY: number;
  /** 指针相对被拖元素左上角的距离（屏幕像素），用来让浮层跟着手不跳。 */
  offsetX: number;
  offsetY: number;
  /** 未缩放时的尺寸，浮层按它排版再整体 scale。 */
  width: number;
  height: number;
  /** 被拖元素的 HTML 快照，浮层直接复用同一套样式。 */
  html: string;
}

/** 松手会插到哪里：before = 插到目标卡片/货品行之前。 */
interface DropTarget {
  kind: 'card' | 'row';
  cardId: string;
  rowId?: string;
  before: boolean;
  /** 指示线的屏幕坐标（position:fixed）。 */
  left: number;
  top: number;
  width: number;
}

function paperPixels(settings: GoodsPrintSettings): { width: number; height: number } {
  const size = paperSizeMm(settings);
  return { width: size.width * MM_TO_PX, height: size.height * MM_TO_PX };
}

function OptionRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-[11px] font-medium text-[#6B7280]">{label}</p>
      {children}
    </div>
  );
}

function Segmented<T extends string | number>({
  options,
  value,
  onChange
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1 rounded-lg bg-[#4F6BFF]/6 p-1">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          onClick={() => onChange(option.value)}
          className={cn(
            'flex-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] transition',
            option.value === value
              ? 'bg-white font-medium text-[#4F46E5] shadow-sm'
              : 'text-[#6B7280] hover:text-[#4F6BFF]'
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 选区端点 → 元素内的字符偏移。 */
function offsetIn(element: HTMLElement, node: Node, offset: number): number {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let current = walker.nextNode();
  while (current) {
    if (current === node) return acc + offset;
    acc += current.textContent?.length ?? 0;
    current = walker.nextNode();
  }
  return acc;
}

function collectSelections(root: HTMLElement, range: Range): DocSelection[] {
  const out: DocSelection[] = [];
  root.querySelectorAll<HTMLElement>('[data-part]').forEach((element) => {
    if (!range.intersectsNode(element)) return;
    const part = element.dataset.part as DocPart;
    const cardId = element.dataset.card ?? '';
    const length = element.textContent?.length ?? 0;
    const start = element.contains(range.startContainer)
      ? offsetIn(element, range.startContainer, range.startOffset)
      : 0;
    const end = element.contains(range.endContainer)
      ? offsetIn(element, range.endContainer, range.endOffset)
      : length;
    if (cardId && end > start) {
      out.push({ cardId, rowId: element.dataset.row, part, start, end });
    }
  });
  return out;
}

export default function GoodsListPreview({ open, lists, onClose }: GoodsListPreviewProps) {
  const [settings, setSettings] = useState<GoodsPrintSettings>(DEFAULT_PRINT_SETTINGS);
  const [doc, setDoc] = useState<GoodsDoc>(() => buildGoodsDoc(lists));
  const [format, setFormat] = useState<'docx' | 'pdf' | 'image'>('docx');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<GoodsExportResult | null>(null);
  const [outputDir, setOutputDir] = useState(() => loadGoodsOutputDir());
  const [pushToWechat, setPushToWechat] = useState(() => loadGoodsPushToWechat());
  const [pushNotice, setPushNotice] = useState('');
  const [fileName, setFileName] = useState(() => buildFileName(lists.length, 'docx'));
  const [selection, setSelection] = useState<DocSelection[]>([]);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [scale, setScale] = useState(1);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pendingSelection = useRef<DocSelection[] | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const dropRef = useRef<DropTarget | null>(null);
  /** 拖动结束后会紧跟着一个 mouseup，别让它把文字选区当成「点了一下」。 */
  const didDragRef = useRef(false);

  // 每次打开都用当前会话重新生成文档，避免上一轮的格式串到下一批。
  useEffect(() => {
    if (!open) return;
    setDoc(buildGoodsDoc(lists));
    setSelection([]);
    setAnchor(null);
    setConfirming(false);
    setResult(null);
    setError('');
    setFormat('docx');
    setFileName(buildFileName(lists.length, 'docx'));
    // 用户改过的保存位置优先；只有没记住时才回退到系统默认目录。
    const remembered = loadGoodsOutputDir();
    if (remembered) {
      setOutputDir(remembered);
    } else {
      void getGoodsDefaultOutputDir()
        .then((dir) => setOutputDir(dir))
        .catch(() => setOutputDir(''));
    }
  }, [open, lists]);

  useEffect(() => {
    const node = stageRef.current;
    if (!node || !open) return;
    const update = () => {
      const paper = paperPixels(settings);
      const available = node.clientWidth - 40;
      setScale(Math.min(1, Math.max(0.35, available / paper.width)));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, settings]);

  const body = useMemo(() => (open ? buildGoodsPreviewBody(doc, settings) : ''), [open, doc, settings]);
  const paper = paperPixels(settings);

  useEffect(() => {
    const node = sheetRef.current;
    if (!node) return;
    const measure = () => setSheetHeight(Math.max(paper.height, node.scrollHeight + 4));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [body, settings, paper.height]);

  /** 用户直接在预览里改的文字，先收回模型再导出/套格式，否则会「看得见改、导出没改」。 */
  const syncedDoc = useCallback(
    () => (sheetRef.current ? syncDocFromDom(doc, sheetRef.current) : doc),
    [doc]
  );

  const syncEdits = useCallback(() => {
    const next = syncedDoc();
    if (next !== doc) setDoc(next);
  }, [doc, syncedDoc]);

  /** 重绘后把选区放回去，方便连续调字号、再调颜色。 */
  useEffect(() => {
    const saved = pendingSelection.current;
    if (!saved || !saved.length || !sheetRef.current) return;
    pendingSelection.current = null;
    const first = saved[0];
    const selector = `[data-part="${first.part}"][data-card="${first.cardId}"]${
      first.rowId ? `[data-row="${first.rowId}"]` : ''
    }`;
    const element = sheetRef.current.querySelector<HTMLElement>(selector);
    if (!element) return;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let acc = 0;
    let startNode: Node | null = null;
    let endNode: Node | null = null;
    let startOffset = 0;
    let endOffset = 0;
    let current = walker.nextNode();
    while (current) {
      const length = current.textContent?.length ?? 0;
      if (!startNode && acc + length >= first.start) {
        startNode = current;
        startOffset = Math.max(0, first.start - acc);
      }
      if (acc + length >= first.end) {
        endNode = current;
        endOffset = Math.min(length, first.end - acc);
        break;
      }
      acc += length;
      current = walker.nextNode();
    }
    if (!startNode || !endNode) return;
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selectionApi = window.getSelection();
    selectionApi?.removeAllRanges();
    selectionApi?.addRange(range);
    const wrap = wrapRef.current;
    if (wrap) {
      const rect = range.getBoundingClientRect();
      const host = wrap.getBoundingClientRect();
      setAnchor({ x: rect.left - host.left + rect.width / 2, y: rect.top - host.top });
    }
  }, [doc]);

  const readSelection = useCallback(() => {
    if (!sheetRef.current) return;
    const selectionApi = window.getSelection();
    if (!selectionApi || selectionApi.isCollapsed || selectionApi.rangeCount === 0) {
      setSelection([]);
      setAnchor(null);
      return;
    }
    const range = selectionApi.getRangeAt(0);
    if (!sheetRef.current.contains(range.commonAncestorContainer)) {
      setSelection([]);
      setAnchor(null);
      return;
    }
    const picks = collectSelections(sheetRef.current, range);
    if (!picks.length) {
      setSelection([]);
      setAnchor(null);
      return;
    }
    setSelection(picks);
    const wrap = wrapRef.current;
    if (wrap) {
      const rect = range.getBoundingClientRect();
      const host = wrap.getBoundingClientRect();
      setAnchor({ x: rect.left - host.left + rect.width / 2, y: rect.top - host.top });
    }
  }, []);

  /** 给被拖的那张卡片/那一行加个「虚」的效果，松手后恢复。 */
  const markSource = useCallback((state: DragState | null, on: boolean) => {
    const root = sheetRef.current;
    if (!root || !state) return;
    const selector =
      state.type === 'row' && state.rowId
        ? `.row[data-card="${state.cardId}"][data-row="${state.rowId}"]`
        : `.list[data-card="${state.cardId}"]`;
    root.querySelector(selector)?.classList.toggle('dragging', on);
  }, []);

  /** 指针位置 → 松手插到哪：先看指针压在哪张卡片/哪一行，压空处就取最近的那张。 */
  const findDrop = useCallback((state: DragState): DropTarget | null => {
    const root = sheetRef.current;
    if (!root) return null;

    if (state.type === 'row') {
      const card = root.querySelector<HTMLElement>(`.list[data-card="${state.cardId}"]`);
      if (!card) return null;
      const rows = Array.from(card.querySelectorAll<HTMLElement>('.row[data-row]'));
      if (!rows.length) return null;
      let best: HTMLElement | null = null;
      let bestDistance = Infinity;
      for (const row of rows) {
        const box = row.getBoundingClientRect();
        const inside =
          state.x >= box.left - 14 &&
          state.x <= box.right + 14 &&
          state.y >= box.top &&
          state.y <= box.bottom;
        const dy = Math.max(box.top - state.y, 0, state.y - box.bottom);
        if (inside) {
          best = row;
          break;
        }
        if (dy < bestDistance) {
          bestDistance = dy;
          best = row;
        }
      }
      if (!best) return null;
      const box = best.getBoundingClientRect();
      const before = state.y < box.top + box.height / 2;
      return {
        kind: 'row',
        cardId: state.cardId,
        rowId: best.dataset.row,
        before,
        left: box.left,
        top: before ? box.top - 2 : box.bottom,
        width: box.width
      };
    }

    const cards = Array.from(root.querySelectorAll<HTMLElement>('.list[data-card]'));
    if (!cards.length) return null;
    let target: HTMLElement | null = null;
    let bestDistance = Infinity;
    for (const card of cards) {
      const box = card.getBoundingClientRect();
      const inside =
        state.x >= box.left - 10 &&
        state.x <= box.right + 10 &&
        state.y >= box.top - 10 &&
        state.y <= box.bottom + 10;
      if (inside) {
        target = card;
        break;
      }
      const dx = Math.max(box.left - state.x, 0, state.x - box.right);
      const dy = Math.max(box.top - state.y, 0, state.y - box.bottom);
      const distance = Math.hypot(dx, dy);
      if (distance < bestDistance) {
        bestDistance = distance;
        target = card;
      }
    }
    if (!target) return null;
    const box = target.getBoundingClientRect();
    const before = state.y < box.top + box.height / 2;
    return {
      kind: 'card',
      cardId: target.dataset.card ?? '',
      before,
      left: box.left - 4,
      top: (before ? box.top : box.bottom + 2) - 1,
      width: box.width + 8
    };
  }, []);

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-drag]');
    if (!handle) return;
    const cardEl = handle.closest<HTMLElement>('.list[data-card]');
    if (!cardEl) return;
    const rowEl =
      handle.dataset.drag === 'row' ? handle.closest<HTMLElement>('.row[data-row]') : null;
    const sourceEl = rowEl ?? cardEl;
    const box = sourceEl.getBoundingClientRect();
    // 阻止默认行为，避免按住把手时顺带选中文字、或触发原生拖图。
    event.preventDefault();
    const next: DragState = {
      type: rowEl ? 'row' : 'card',
      cardId: cardEl.dataset.card ?? '',
      rowId: rowEl?.dataset.row,
      active: false,
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - box.left,
      offsetY: event.clientY - box.top,
      width: box.width / scale,
      height: box.height / scale,
      html: sourceEl.outerHTML
    };
    dragRef.current = next;
    setDrag(next);
    // 捕获指针：手指/鼠标移出预览区也不会丢事件，这是之前「拖不动」的关键。
    wrapRef.current?.setPointerCapture?.(event.pointerId);
  };

  const moveDrag = (event: { clientX: number; clientY: number; preventDefault: () => void }) => {
    const current = dragRef.current;
    if (!current) return;
    if (!current.active) {
      const travelled = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      if (travelled < 4) return;
      markSource(current, true);
      didDragRef.current = true;
    }
    event.preventDefault();
    const next: DragState = { ...current, active: true, x: event.clientX, y: event.clientY };
    dragRef.current = next;
    setDrag(next);
    const target = findDrop(next);
    dropRef.current = target;
    setDrop(target);
  };

  const endDrag = () => {
    const state = dragRef.current;
    const target = dropRef.current;
    dragRef.current = null;
    dropRef.current = null;
    setDrag(null);
    setDrop(null);
    if (state) markSource(state, false);
    // 只是点了一下把手（没移动）就当什么都没发生。
    if (!state || !state.active || !target) return;

    if (state.type === 'card') {
      if (target.kind !== 'card' || !target.cardId || target.cardId === state.cardId) return;
      const ids = doc.cards.map((card) => card.id);
      const from = ids.indexOf(state.cardId);
      if (from < 0) return;
      const rest = ids.filter((id) => id !== state.cardId);
      const to = rest.indexOf(target.cardId) + (target.before ? 0 : 1);
      if (to < 0) return;
      setDoc((current) => reorderCards(current, from, to));
      return;
    }

    if (target.kind !== 'row' || !state.rowId || !target.rowId || target.rowId === state.rowId) return;
    const card = doc.cards.find((item) => item.id === state.cardId);
    if (!card) return;
    const from = card.items.findIndex((row) => row.id === state.rowId);
    const rest = card.items.map((row) => row.id).filter((id) => id !== state.rowId);
    const to = rest.indexOf(target.rowId) + (target.before ? 0 : 1);
    if (from < 0 || to < 0) return;
    setDoc((current) => reorderRows(current, state.cardId, from, to));
  };

  /**
   * 拖动期间把指针事件挂在 window 上：即使指针跑出预览区、跑出缩放后的纸张，
   * 甚至滑到侧栏上方，move/up 也一定会被收到——这是「拖不动」最常见的坑。
   */
  const dragHandlers = useRef({ move: moveDrag, end: endDrag });
  dragHandlers.current = { move: moveDrag, end: endDrag };
  const isDragging = drag !== null;

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (event: PointerEvent) => dragHandlers.current.move(event);
    const onUp = () => dragHandlers.current.end();
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };
  }, [isDragging]);

  /** 拖到预览区上下边缘时自动滚动，长清单不用先松手再滚。 */
  useEffect(() => {
    if (!drag?.active) return;
    let frame = 0;
    const tick = () => {
      const state = dragRef.current;
      const stage = stageRef.current;
      if (state && stage) {
        const box = stage.getBoundingClientRect();
        const edge = 56;
        let speed = 0;
        if (state.y > box.bottom - edge) speed = Math.min(18, (state.y - box.bottom + edge) / 2);
        else if (state.y < box.top + edge) speed = -Math.min(18, (box.top + edge - state.y) / 2);
        if (speed !== 0) {
          stage.scrollTop += speed;
          const target = findDrop(state);
          dropRef.current = target;
          setDrop(target);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [drag?.active, findDrop]);

  if (!open) return null;

  const totalItems = doc.cards.reduce((sum, card) => sum + card.items.length, 0);
  // 量出来的高度带了几像素余量（阴影/圆角），页数要减掉，否则一页内容也会显示「约 2 页」。
  const pages =
    settings.printSide === 'double'
      ? Math.max(1, doc.cards.length + (doc.cards.length % 2))
      : Math.max(1, Math.ceil((sheetHeight - 8) / paper.height));

  const patch = (next: Partial<GoodsPrintSettings>) => {
    setSettings((current) => ({ ...current, ...next }));
    setResult(null);
    setConfirming(false);
  };

  const formatSelection = (style: Parameters<typeof applyFormat>[2]) => {
    if (!selection.length) return;
    pendingSelection.current = selection;
    setDoc(applyFormat(syncedDoc(), selection, style));
  };

  const selectedRuns = selection.flatMap((pick) => {
    const card = doc.cards.find((item) => item.id === pick.cardId);
    if (!card) return [];
    if (pick.part === 'title') return [];
    const row = card.items.find((item) => item.id === pick.rowId);
    return row ? row[pick.part].slice(0) : [];
  });
  const allBold = selectedRuns.length > 0 && selectedRuns.every((run) => run.bold);
  const allItalic = selectedRuns.length > 0 && selectedRuns.every((run) => run.italic);
  const activeCardId = selection[0]?.cardId ?? '';

  const doExport = async () => {
    const current = syncedDoc();
    if (current !== doc) setDoc(current);
    setBusy(true);
    setError('');
    const extension = format === 'image' ? 'png' : format;
    try {
      const response = await exportGoodsList({
        format,
        fileName: withExtension(fileName, extension),
        outputDir: outputDir.trim(),
        docx: buildDocxModel(current, settings),
        // 图片走「image」版 HTML：不带分页断点，也没有拖动把手，截出来是一张干净长图。
        html: buildGoodsPrintHtml(current, settings, format === 'image' ? 'image' : 'print'),
        image:
          format === 'image'
            ? {
                widthPx: Math.round(paper.width),
                heightPx: Math.max(400, Math.ceil(sheetRef.current?.scrollHeight ?? sheetHeight)),
                scale: 2
              }
            : undefined
      });
      setResult(response);
      setOutputDir(response.directory);
      setFileName(response.fileName);
      setConfirming(false);

      // 推送失败不能盖掉「文件已经生成成功」这件事：文件在本机，推送只是附加动作，
      // 所以这里单独记一条提示，不写进 error。
      if (pushToWechat) {
        setPushNotice('正在推送到微信…');
        try {
          const sent = await sendBridgeFile(
            response.path,
            `货品清单 ${response.fileName}（${current.cards.length} 份 / ${totalItems} 项）`
          );
          setPushNotice(
            sent.quota?.warn
              ? '已推送到微信。这个窗口快到 10 条上限了，在微信里随便回一句就能继续发。'
              : `已推送到微信（本次窗口还剩 ${sent.quota?.remaining ?? '未知'} 条）`
          );
        } catch (cause) {
          setPushNotice(
            `微信推送失败（文件已正常生成）：${cause instanceof Error ? cause.message : String(cause)}`
          );
        }
      } else {
        setPushNotice('');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const openResult = async () => {
    if (!result) return;
    setError('');
    try {
      await openGoodsPath(result.path);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-[#111827]/45 backdrop-blur-sm">
      <div className="mx-auto flex h-full w-full max-w-[1500px] flex-col p-4">
        <div className={`${glassCardClass} flex min-h-0 flex-1 flex-col overflow-hidden p-0`}>
          <div className="flex items-start justify-between gap-4 border-b border-[#E5E7EB]/70 px-5 py-3.5">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#4F6BFF] to-[#7C5CFF] text-white">
                <Printer size={18} />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-[#1F2937]">打印预览</h3>
                <p className="mt-0.5 text-[11px] text-[#9CA3AF]">
                  {doc.cards.length} 份清单 · {totalItems} 项货品 · {describeColumns(settings)} · 约 {pages} 页 ·
                  直接点文字可改内容，选中文字可改颜色，拖 ⠿ 换顺序
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#4F6BFF]/5"
              aria-label="关闭预览"
            >
              <X size={18} />
            </button>
          </div>

          <div className="grid min-h-0 flex-1 lg:grid-cols-[300px_minmax(0,1fr)]">
            <aside className="min-h-0 overflow-y-auto border-r border-[#E5E7EB]/70 px-4 py-4">
              <div className="space-y-4">
                <OptionRow label="纸张">
                  <Segmented<PaperKey>
                    options={(Object.keys(PAPER_SIZES) as PaperKey[]).map((key) => ({
                      value: key,
                      label: key
                    }))}
                    value={settings.paper}
                    onChange={(value) => patch({ paper: value })}
                  />
                  <p className="mt-1 text-[10px] text-[#9CA3AF]">{PAPER_SIZES[settings.paper].label}</p>
                </OptionRow>

                <OptionRow label="方向">
                  <Segmented<'portrait' | 'landscape'>
                    options={[
                      { value: 'portrait', label: '纵向' },
                      { value: 'landscape', label: '横向' }
                    ]}
                    value={settings.landscape ? 'landscape' : 'portrait'}
                    onChange={(value) => patch({ landscape: value === 'landscape' })}
                  />
                </OptionRow>

                <OptionRow label={`页边距 · ${settings.marginMm}mm`}>
                  <Segmented<number>
                    options={[
                      { value: 10, label: '窄' },
                      { value: 15, label: '标准' },
                      { value: 20, label: '宽' }
                    ]}
                    value={settings.marginMm}
                    onChange={(value) => patch({ marginMm: value })}
                  />
                </OptionRow>

                <OptionRow label={`分栏 · ${describeColumns(settings)}`}>
                  <Segmented<0 | 1 | 2 | 3>
                    options={[
                      { value: 0, label: '铺满' },
                      { value: 1, label: '单栏' },
                      { value: 2, label: '双栏' },
                      { value: 3, label: '三栏' }
                    ]}
                    value={settings.columns}
                    onChange={(value) => patch({ columns: value })}
                  />
                  <p className="mt-1 text-[10px] leading-4 text-[#9CA3AF]">
                    铺满 = 每栏最宽 90mm 自动定栏数（{settings.paper} {settings.landscape ? '横向' : '纵向'} ·{' '}
                    {resolveColumns({ ...settings, columns: 0 })} 栏 · 每栏约{' '}
                    {columnWidthMm({ ...settings, columns: 0 }).toFixed(0)}mm），把右侧空间也用上，页数更少。
                  </p>
                </OptionRow>

                <OptionRow label="打印方式">
                  <Segmented<'single' | 'double'>
                    options={[
                      { value: 'single', label: '单面打印' },
                      { value: 'double', label: '双面打印' }
                    ]}
                    value={settings.printSide}
                    onChange={(value) => patch({ printSide: value })}
                  />
                  <p className="mt-1 text-[10px] leading-4 text-[#9CA3AF]">
                    {settings.printSide === 'double'
                      ? '双面：每份清单独占一页，两张为一组；正面左边、背面右边各多留 6mm 装订边，奇数份自动补空白背面。'
                      : '单面：多份清单连续排版，不预留装订边，一张纸尽量多放几份。'}
                  </p>
                </OptionRow>

                <OptionRow label="字体">
                  <select
                    className="w-full rounded-lg border border-[#4F6BFF]/15 bg-white px-2.5 py-1.5 text-xs text-[#1F2937] outline-none focus:border-[#4F6BFF]/45"
                    value={settings.fontFamily}
                    onChange={(event) => patch({ fontFamily: event.target.value })}
                  >
                    {FONT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </OptionRow>

                <OptionRow label={`正文字号 · ${settings.fontSizePt}pt`}>
                  <input
                    type="range"
                    min={9}
                    max={16}
                    step={1}
                    value={settings.fontSizePt}
                    onChange={(event) => patch({ fontSizePt: Number(event.target.value) })}
                    className="w-full accent-[#4F6BFF]"
                  />
                </OptionRow>

                <OptionRow label={`行距 · ${settings.lineHeight.toFixed(1)} 倍`}>
                  <Segmented<number>
                    options={[
                      { value: 1.3, label: '紧凑' },
                      { value: 1.6, label: '标准' },
                      { value: 1.9, label: '宽松' }
                    ]}
                    value={settings.lineHeight}
                    onChange={(value) => patch({ lineHeight: value })}
                  />
                </OptionRow>

                <OptionRow label="标题对齐">
                  <Segmented<'left' | 'center'>
                    options={[
                      { value: 'left', label: '左对齐' },
                      { value: 'center', label: '居中' }
                    ]}
                    value={settings.titleAlign}
                    onChange={(value) => patch({ titleAlign: value })}
                  />
                </OptionRow>

                <div className="space-y-2 rounded-xl bg-[#4F6BFF]/5 px-3 py-2.5">
                  {[
                    { key: 'showRemark' as const, label: '显示标题下的备注' },
                    { key: 'pageBreakPerList' as const, label: '每份清单单独一页' }
                  ].map((item) => (
                    <label key={item.key} className="flex items-center gap-2 text-[11px] text-[#4B5563]">
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 accent-[#4F6BFF]"
                        checked={settings[item.key]}
                        onChange={(event) => patch({ [item.key]: event.target.checked })}
                      />
                      {item.label}
                    </label>
                  ))}
                </div>

                <div className="rounded-xl border border-[#E5E7EB] px-3 py-2.5">
                  <p className="mb-1.5 flex items-center gap-1 text-[11px] font-medium text-[#6B7280]">
                    <MoveUp size={12} /> 清单顺序（也可直接拖卡片）
                  </p>
                  <ul className="space-y-1">
                    {doc.cards.map((card, index) => (
                      <li key={card.id} className="flex items-center gap-1">
                        <span className="min-w-0 flex-1 truncate text-[11px] text-[#4B5563]">
                          {index + 1}. {card.title}
                        </span>
                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={() => setDoc((current) => reorderCards(current, index, index - 1))}
                          className="rounded px-1 text-[11px] text-[#6B7280] hover:bg-[#4F6BFF]/10 hover:text-[#4F6BFF] disabled:opacity-30"
                          title="上移"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          disabled={index === doc.cards.length - 1}
                          onClick={() => setDoc((current) => reorderCards(current, index, index + 1))}
                          className="rounded px-1 text-[11px] text-[#6B7280] hover:bg-[#4F6BFF]/10 hover:text-[#4F6BFF] disabled:opacity-30"
                          title="下移"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          onClick={() => setDoc((current) => clearCardFormat(current, card.id))}
                          className="rounded px-1 text-[10px] text-[#9CA3AF] hover:bg-[#FEF2F2] hover:text-[#B91C1C]"
                          title="清除这份清单的自定义格式"
                        >
                          清
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSettings(DEFAULT_PRINT_SETTINGS);
                    setDoc(buildGoodsDoc(lists));
                    setResult(null);
                    setConfirming(false);
                  }}
                  className="inline-flex items-center gap-1.5 text-[11px] text-[#6B7280] hover:text-[#4F6BFF]"
                >
                  <RotateCcw size={12} /> 恢复默认版式
                </button>
              </div>
            </aside>

            <div ref={stageRef} className="relative min-h-0 overflow-auto bg-[#EEF1F6] px-4 py-4">
              <div
                ref={wrapRef}
                className="relative mx-auto"
                style={{ width: paper.width * scale, height: (sheetHeight || paper.height) * scale }}
                onPointerDown={beginDrag}
                onBlurCapture={(event) => {
                  const target = event.target as HTMLElement;
                  if (target.closest('[data-part]')) syncEdits();
                }}
                onKeyDownCapture={(event) => {
                  if (event.key !== 'Enter') return;
                  if ((event.target as HTMLElement).closest('[data-part]')) event.preventDefault();
                }}
                onMouseUp={() => {
                  // 拖动结束时浏览器同样会补一个 mouseup，别把它当成「点了一下空白」。
                  if (didDragRef.current) {
                    didDragRef.current = false;
                    return;
                  }
                  readSelection();
                }}
              >
                <style>{goodsDocCss(settings, 'preview')}</style>
                <div
                  ref={sheetRef}
                  className="sheet"
                  style={{
                    width: paper.width,
                    minHeight: paper.height,
                    transform: `scale(${scale})`,
                    transformOrigin: 'top left',
                    boxShadow: '0 12px 32px rgba(17,24,39,0.14)',
                    background: '#fff',
                    userSelect: 'text'
                  }}
                  dangerouslySetInnerHTML={{ __html: body }}
                />

                {Array.from({ length: pages - 1 }).map((_, index) => (
                  <div
                    key={index}
                    className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-[#4F6BFF]/35"
                    style={{ top: (index + 1) * paper.height * scale }}
                  >
                    <span className="absolute right-1 top-0.5 rounded bg-white/85 px-1 text-[10px] text-[#9CA3AF]">
                      第 {index + 2} 页
                    </span>
                  </div>
                ))}

                {selection.length > 0 && anchor && (
                  <div
                    className="absolute z-20 -translate-x-1/2 -translate-y-full rounded-xl border border-[#E5E7EB] bg-white px-2 py-1.5 shadow-lg"
                    style={{ left: anchor.x, top: Math.max(0, anchor.y - 8) }}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="flex items-center gap-0.5 text-[11px] text-[#6B7280]">
                        <Type size={12} />
                        <select
                          className="rounded border border-[#E5E7EB] px-1 py-0.5 text-[11px] outline-none"
                          value={selectedRuns.find((run) => run.sizePt)?.sizePt ?? ''}
                          onChange={(event) =>
                            formatSelection({
                              sizePt: event.target.value ? Number(event.target.value) : undefined
                            })
                          }
                        >
                          <option value="">默认</option>
                          {SIZES.map((size) => (
                            <option key={size} value={size}>
                              {size}
                            </option>
                          ))}
                        </select>
                      </span>
                      <span className="flex items-center gap-1 border-l border-[#E5E7EB] pl-1.5">
                        {COLORS.map((color) => (
                          <button
                            key={color}
                            type="button"
                            onClick={() => formatSelection({ color })}
                            className="h-4 w-4 rounded-full border border-white ring-1 ring-[#E5E7EB]"
                            style={{ background: color }}
                            title={`颜色 ${color}`}
                          />
                        ))}
                        <button
                          type="button"
                          onClick={() => formatSelection({ color: undefined })}
                          className="rounded px-1 text-[10px] text-[#9CA3AF] hover:text-[#4F6BFF]"
                          title="恢复默认颜色"
                        >
                          <Palette size={11} />
                        </button>
                      </span>
                      <span className="flex items-center gap-1 border-l border-[#E5E7EB] pl-1.5">
                        <button
                          type="button"
                          onClick={() => formatSelection({ bold: allBold ? undefined : true })}
                          className={cn(
                            'rounded px-1 py-0.5 text-[#4B5563] hover:bg-[#4F6BFF]/10',
                            allBold && 'bg-[#4F6BFF]/12 text-[#4F46E5]'
                          )}
                          title="加粗"
                        >
                          <Bold size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => formatSelection({ italic: allItalic ? undefined : true })}
                          className={cn(
                            'rounded px-1 py-0.5 text-[#4B5563] hover:bg-[#4F6BFF]/10',
                            allItalic && 'bg-[#4F6BFF]/12 text-[#4F46E5]'
                          )}
                          title="斜体"
                        >
                          <Italic size={12} />
                        </button>
                      </span>
                      <span className="flex items-center gap-1 border-l border-[#E5E7EB] pl-1.5">
                        <span className="text-[10px] text-[#9CA3AF]">行距</span>
                        {[1.3, 1.6, 1.9].map((value) => (
                          <button
                            key={value}
                            type="button"
                            onClick={() =>
                              activeCardId &&
                              setDoc((current) => setCardLineHeight(current, activeCardId, value))
                            }
                            className="rounded px-1 text-[10px] text-[#4B5563] hover:bg-[#4F6BFF]/10"
                          >
                            {value}
                          </button>
                        ))}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          formatSelection({ sizePt: undefined, color: undefined, bold: undefined, italic: undefined })
                        }
                        className="rounded px-1 text-[10px] text-[#B91C1C] hover:bg-[#FEF2F2]"
                        title="清除选中文字的格式"
                      >
                        清除
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <p className="mt-3 text-center text-[11px] text-[#9CA3AF]">
                直接点标题、货品名或数量即可改文字；选中其中几个字再改颜色，只会改选中的部分。
                虚线是分页位置提示；按住卡片左侧 ⠿ 或货品行右侧 ⋮⋮ 可拖动，蓝色横线就是落点。
              </p>
            </div>
          </div>

          <div className="border-t border-[#E5E7EB]/70 px-5 py-3">
            {error && (
              <p className="mb-2 flex items-start gap-1.5 rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                <AlertCircle size={13} className="mt-0.5 shrink-0" /> {error}
              </p>
            )}
            {result && (
              <div className="mb-2 flex items-start gap-2 rounded-lg bg-[#F0FDF4] px-3 py-2 text-xs text-[#15803D]">
                <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
                <span className="min-w-0 flex-1 break-all">
                  已生成 {result.format.toUpperCase()}（{(result.bytes / 1024).toFixed(1)} KB）：
                  {result.path}
                  {!result.opened && ' · 没能自动打开，可点右侧按钮查看'}
                </span>
                <button
                  type="button"
                  onClick={() => void openResult()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#15803D]/25 px-2 py-1 text-[11px] font-medium hover:bg-[#15803D]/8"
                >
                  <FolderOpen size={12} /> 打开查看文件
                </button>
              </div>
            )}

            {!confirming ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-[#6B7280]">输出格式</span>
                    <Segmented<'docx' | 'pdf' | 'image'>
                      options={[
                        { value: 'docx', label: 'Word（.docx）' },
                        { value: 'pdf', label: 'PDF（.pdf）' },
                        { value: 'image', label: '图片（.png）' }
                      ]}
                      value={format}
                      onChange={(value) => {
                        setFormat(value);
                        setFileName((current) => withExtension(current, value === 'image' ? 'png' : value));
                        setResult(null);
                      }}
                    />
                    {hasFormatting(doc) && (
                      <span className="text-[10px] text-[#B45309]">含自定义格式，导出会一并保留</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" className={ghostButtonClass} onClick={onClose}>
                      关闭
                    </button>
                    <button
                      type="button"
                      className={primaryButtonClass}
                      onClick={() => setConfirming(true)}
                      disabled={busy}
                    >
                      <FileDown size={16} /> 生成可浏览文件
                    </button>
                  </div>
                </div>
                <div className="mt-3 grid gap-2 md:grid-cols-[minmax(0,1fr)_260px]">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-[#6B7280]">
                      保存位置（可改成任意本机文件夹，修改后会记住；留空恢复默认）
                    </span>
                    <input
                      type="text"
                      value={outputDir}
                      onChange={(event) => {
                        const value = event.target.value;
                        setOutputDir(value);
                        if (value.trim()) saveGoodsOutputDir(value);
                        else clearGoodsOutputDir();
                      }}
                      placeholder={outputDir || '例如：D:\\货品清单'}
                      className="w-full rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-[11px] text-[#1F2937] outline-none focus:border-[#4F6BFF]/50"
                      spellCheck={false}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-[#6B7280]">文件名（可改）</span>
                    <input
                      type="text"
                      value={fileName}
                      onChange={(event) => setFileName(event.target.value)}
                      placeholder="货品清单.docx"
                      className="w-full rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-[11px] text-[#1F2937] outline-none focus:border-[#4F6BFF]/50"
                      spellCheck={false}
                    />
                  </label>
                </div>
                <label className="mt-2 flex items-center gap-2 text-[11px] text-[#6B7280]">
                  <input
                    type="checkbox"
                    checked={pushToWechat}
                    onChange={(event) => {
                      setPushToWechat(event.target.checked);
                      saveGoodsPushToWechat(event.target.checked);
                    }}
                    className="h-3.5 w-3.5 accent-[#4F6BFF]"
                  />
                  <span>生成后顺便发到我的微信（需先在「隐私与智能体 → 微信通道」扫码）</span>
                </label>
                {pushNotice && (
                  <p className="mt-1 text-[11px] text-[#4B5563]">{pushNotice}</p>
                )}
              </>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#4F6BFF]/6 px-3 py-2.5">
                <p className="text-xs leading-5 text-[#4B5563]">
                  将生成{' '}
                  <span className="font-medium text-[#1F2937]">
                    {format === 'pdf' ? 'PDF' : format === 'image' ? '图片（PNG，高清）' : 'Word 文档'}
                  </span>
                  ：{PAPER_SIZES[settings.paper].label} · {settings.landscape ? '横向' : '纵向'} ·
                  {settings.printSide === 'double' ? '双面（留装订边）' : '单面'} · {describeColumns(settings)} ·
                  约 {pages} 页 · {doc.cards.length} 份清单，
                  {format === 'image' ? '整张清单输出为一张长图，可直接打印或发微信。' : ''}
                  保存到：{outputDir.trim() || '文档 / Convo Insight 货品清单'} /{' '}
                  {withExtension(fileName, format === 'image' ? 'png' : format)}。
                </p>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    className={ghostButtonClass}
                    onClick={() => setConfirming(false)}
                    disabled={busy}
                  >
                    返回调整
                  </button>
                  <button type="button" className={primaryButtonClass} onClick={() => void doExport()} disabled={busy}>
                    {busy ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />}
                    {busy ? '生成中…' : '确认生成'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 拖动时跟着鼠标走的浮层：与真实卡片同一套 CSS，只是放大一点阴影、轻微倾斜。 */}
      {drag?.active && (
        <div
          className="pointer-events-none fixed z-[95]"
          style={{
            left: drag.x - drag.offsetX,
            top: drag.y - drag.offsetY,
            width: drag.width,
            transform: `rotate(1.2deg) scale(${scale})`,
            transformOrigin: `${drag.offsetX}px ${drag.offsetY}px`
          }}
        >
          <style>{goodsDocCss(settings, 'preview')}</style>
          <div
            className={drag.type === 'row' ? 'sheet ghost ghost-row' : 'sheet ghost ghost-card'}
            dangerouslySetInnerHTML={{ __html: drag.html }}
          />
        </div>
      )}

      {/* 落点：卡片之间是一条通栏蓝线，货品行之间是行距级别的短线。 */}
      {drop && (
        <div
          className="pointer-events-none fixed z-[96] rounded-full bg-[#4F6BFF] shadow-[0_0_0_2px_rgba(255,255,255,0.85)]"
          style={{ left: drop.left, top: drop.top, width: drop.width, height: 3 }}
        />
      )}
    </div>
  );
}
