/**
 * 从会话里抽「货品 + 数量」清单。
 *
 * 目标不是理解整段对话，而是把老板们最常发的那种订货消息拆成可打印的两列：
 *   红花椒        5 斤
 *   二荆条干辣椒段  8 斤
 *
 * 因此规则必须确定性：只认「数字 + 计量单位」，并把价格、包装规格、日期这类
 * 同样带数字的内容排除掉，否则清单里会混进「3860 元」「12 瓶/箱」。
 */
import type { ConversationRecord, ConversationSegment } from '@convo/shared';

export interface GoodsItem {
  name: string;
  /** 去掉单位后的数量，如「5」「1.5」。 */
  amount: string;
  unit: string;
}

export interface GoodsList {
  recordId: string;
  /** 标题就是客户名，与打印纸上的大标题一致。 */
  title: string;
  /** 标题下方的小字备注，默认给出处与日期，用户可改。 */
  remark: string;
  items: GoodsItem[];
  /** 抽取时真正扫过的消息条数，用于界面说明。 */
  scanned: number;
}

/** 计量单位按长度降序排列，避免「公斤」被「斤」抢先匹配。 */
const UNITS = [
  '公斤', '千克', '毫升', '斤', '克', '升',
  '箱', '瓶', '袋', '包', '条', '把', '坛', '罐', '支', '盒',
  '桶', '件', '提', '组', '捆', '板', '卷', '张', '个', '只', '份',
  '排', '听', '打', '扎', '筐', '笼', '屉'
].sort((a, b) => b.length - a.length);

const QTY_RE = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNITS.join('|')})`, 'g');

/** 只允许出现在名字前面的口头语，不参与货品名。 */
const LEAD_NOISE =
  /^(?:(?:然后|另外|还有|以及|加上|再来点|再来|再要|再补|再|要|来点|补点|进点|搞点|整点|拿点|给我|帮我|麻烦|老张|张老板|张生|老板|李总|王经理|陈老板|刘姐|周总|吴姐|马老板|赵哥|郑哥|孙老板|一共|总共|共|各|每样|大概|大约|差不多|先|需要|要了|来|和|跟|与|那|就|再给我|再给)+)/;

/** 名字末尾的口头语与量词残渣。 */
const TAIL_NOISE = /(?:要|的|了|吧|呢|啊|哈|嘛|哦|各|都|分别|的话)+$/;

const STOP_WORDS = new Set([
  '价格', '单价', '总价', '合计', '金额', '一共', '总共', '零头', '整数', '优惠', '让价',
  '每斤', '每箱', '每瓶', '每袋', '元', '块', '毛', '折'
]);

const SEPARATORS = /[，,。；;、！!？?：:\n\t|｜]/;

/** 括号里的「12 瓶/箱」是包装规格，不是订货量。 */
function insideBrackets(text: string, index: number): boolean {
  const window = text.slice(Math.max(0, index - 24), index);
  const open = Math.max(window.lastIndexOf('（'), window.lastIndexOf('('));
  if (open < 0) return false;
  const close = Math.max(window.lastIndexOf('）'), window.lastIndexOf(')'));
  return open > close;
}

/** 数字后面紧跟「元/块/毛/折/%」是价格，不是数量。 */
function looksLikePrice(text: string, end: number): boolean {
  const tail = text.slice(end, end + 8);
  return /^[\s]*(?:元|块|毛|折|%|％|pay|rmb)/i.test(tail);
}

function cleanName(raw: string): string {
  let text = raw
    // 括号里的规格整段去掉，避免「老抽（海天）2 箱」把品牌塞进名字。
    .replace(/[（(][^）)]*[）)]/g, '')
    // 转发聊天记录会带「[聊天记录] 7 条」这类系统标记，不是货品。
    .replace(/[\[【][^\]】]*[\]】]/g, '')
    .trim();

  // 只取最后一个分隔符之后的部分：名字不会跨句。
  const parts = text.split(SEPARATORS);
  text = (parts[parts.length - 1] ?? '').trim();

  // 口头语可能叠好几层（「那再给我来点花椒」），循环剥到稳定为止。
  for (let i = 0; i < 4; i += 1) {
    const next = text.replace(LEAD_NOISE, '').trim();
    if (next === text) break;
    text = next;
  }
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(TAIL_NOISE, '').trim();
    if (next === text) break;
    text = next;
  }
  return text.replace(/^[的得]\s*/, '').trim();
}

function isGoodName(name: string): boolean {
  if (name.length < 2 || name.length > 24) return false;
  if (STOP_WORDS.has(name)) return false;
  // 转发汇总/系统提示不是货品：例如「君姐购买过的商品 | 3 斤」「我购买 9 件」。
  if (/购买过的?商品|我购[买賣]|聊天记录|聊天記錄/.test(name)) return false;
  if (/\d/.test(name)) return false;
  // 「咖喱块」「豆豉块」是货品名，不能因为带「块」字就被当成价格单位；
  // 价格由 looksLikePrice（数字后面紧跟元/块/毛）单独判断。
  if (/(?:元|毛|折)$/.test(name)) return false;
  // 必须含文字：纯符号、纯标点都不算货品。
  return /[\u4e00-\u9fa5A-Za-z]/.test(name);
}

function extractFromText(text: string): GoodsItem[] {
  const found: GoodsItem[] = [];
  QTY_RE.lastIndex = 0;
  for (const match of text.matchAll(QTY_RE)) {
    const amount = match[1];
    const unit = match[2];
    const index = match.index ?? 0;
    const end = index + match[0].length;
    if (insideBrackets(text, index)) continue;
    if (looksLikePrice(text, end)) continue;
    // 数字紧贴在字母/数字后面（型号如 A4、2026）不算数量。
    if (index > 0 && /[A-Za-z0-9.%]/.test(text[index - 1])) continue;
    const name = cleanName(text.slice(0, index));
    if (!isGoodName(name)) continue;
    found.push({ name, amount, unit });
  }
  return found;
}

function segmentText(segment: ConversationSegment): string {
  if (segment.kind === 'system') return '';
  const nested = segment.forwardedSegments?.map((item) => item.text).join('\n') ?? '';
  return nested ? `${segment.text}\n${nested}` : segment.text;
}

/** 抽取一条会话的货品清单；没有识别到货品时返回 null。 */
export function extractGoodsList(record: ConversationRecord): GoodsList | null {
  const merged = new Map<string, GoodsItem>();
  let scanned = 0;
  for (const segment of record.segments) {
    const text = segmentText(segment);
    if (!text) continue;
    scanned += 1;
    for (const item of extractFromText(text)) {
      // 同一货品多次出现时以最后一次为准：客户后来改数量是常事。
      merged.set(item.name, item);
    }
  }
  if (merged.size === 0) return null;

  return {
    recordId: record.id,
    title: record.title.trim() || '未命名会话',
    // 清单上不放日期：备注留空，由用户在清单面板里自己填（送货地址、到货时间等）。
    remark: '',
    items: [...merged.values()],
    scanned
  };
}

/** 扫全部会话，返回可生成清单的那些；顺序保持会话列表顺序。 */
export function buildGoodsLists(records: ConversationRecord[]): GoodsList[] {
  const lists: GoodsList[] = [];
  for (const record of records) {
    const list = extractGoodsList(record);
    if (list) lists.push(list);
  }
  return lists;
}

/** 「5」+「斤」→「5 斤」；小数点后多余的 0 去掉。 */
export function formatAmount(item: GoodsItem): string {
  const value = Number(item.amount);
  const text = Number.isFinite(value) ? String(value) : item.amount;
  return `${text} ${item.unit}`;
}

export function formatItemLine(item: GoodsItem): string {
  return `${item.name} ${formatAmount(item)}`;
}

export const GOODS_LIST_MAX = 50;

/** 界面上统一用这句说明「全局计数」的口径。 */
export function formatGoodsCount(lists: GoodsList[]): string {
  const totalItems = lists.reduce((sum, list) => sum + list.items.length, 0);
  return `共 ${lists.length} 条会话可生成货品清单，合计 ${totalItems} 项货品；一次最多合并 ${GOODS_LIST_MAX} 条。`;
}

/**
 * 判断用户是不是在要一份可打印清单。
 *
 * 只认「动词 + 清单」这种明确说法，避免「这单货怎么算」之类的普通提问被劫持；
 * 命中后由界面直接打开选择面板，不进入检索，也不会让模型凭空编清单。
 */
const GOODS_COMMAND_RE =
  /^(?:请|帮我|麻烦|给我|我要|来)?\s*(?:生成|列出|列|导出|整理|做|弄|来|打印|要)\s*(?:一份|一个|一张|张|份)?\s*(?:可打印的?|打印用的?|打印的?)?\s*(?:货品|货物|订货|商品|订单|发货)?\s*清单\s*(?:吧|看看|出来)?\s*[。.!！]?$/;
const GOODS_SHORT_RE = /^(?:货品清单|货物清单|订货清单|商品清单|打印清单|清单)\s*[。.!！]?$/;

export function goodsListCommand(question: string): boolean {
  const text = question.trim();
  if (!text || text.length > 24) return false;
  return GOODS_COMMAND_RE.test(text) || GOODS_SHORT_RE.test(text);
}
