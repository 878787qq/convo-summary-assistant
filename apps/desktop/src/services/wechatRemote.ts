/**
 * 微信遥控指令的解析。
 *
 * 判定是纯函数、不碰任何数据：真正读会话、读待办、开窗口都在 App 里做。
 * 这样「哪些话算命令」可以单独测，也不会因为一句话就误触发抓取。
 *
 * 安全边界：这里只认**只读查询**和**需要本机确认才会落地的动作**。
 * 删除、清空、覆盖这类不可逆操作用微信一句话就能做的设计一律不做——手机丢了就等于数据没了。
 */

export type RemoteCommand =
  | { kind: 'status' }
  | { kind: 'conversations' }
  | { kind: 'tasks' }
  | { kind: 'fetch' }
  | { kind: 'goods' }
  | { kind: 'help' }
  | { kind: 'refused'; reason: string }
  | { kind: 'unknown' };

/** 不可逆操作的词表：命中就明确拒绝，并告诉用户该在哪做。 */
const DESTRUCTIVE = /(删除|清空|彻底清除|移入回收站|覆盖|格式化|卸载)/;

export const REMOTE_HELP = [
  '我可以处理这几件事（只读，或需要你在电脑上点一下确认）：',
  '· 发「状态」——看已导入会话数、抓取环境、登录状态',
  '· 发「会话」——看最近导入的会话',
  '· 发「待办」——看今天要办的事',
  '· 发「抓取」——在电脑上打开抓取窗口（需要你在电脑上确认）',
  '· 发「清单」——在电脑上打开货品清单',
  '删除和清空不在遥控范围内，只能在本机操作。',
].join('\n');

export const REMOTE_REFUSED =
  '删除、清空这类不可逆操作不接受微信遥控：手机丢了就等于数据没了。请在本机的软件里操作。';

/** 把一句话解析成命令；顺序很重要——危险词先拦，再判断具体意图。 */
export function parseRemoteCommand(input: string): RemoteCommand {
  const text = input.replace(/\s+/g, '');
  if (text === '') return { kind: 'unknown' };

  if (DESTRUCTIVE.test(text)) return { kind: 'refused', reason: REMOTE_REFUSED };

  // 「抓取」要先判断：它既含「微信」也含「获取」类的词，放在后面会被会话查询抢走。
  if (/(抓取|拉取|采集|同步)(一下)?(微信|聊天记录)?/.test(text) && /(抓取|拉取|采集|同步)/.test(text)) {
    return { kind: 'fetch' };
  }
  if (/(清单|货品|打印)/.test(text)) return { kind: 'goods' };
  if (/(状态|在吗|活着|健康)/.test(text)) return { kind: 'status' };
  if (/(会话|聊天记录|聊了|最近聊)/.test(text) && !/(抓取|拉取|采集|同步)/.test(text)) {
    return { kind: 'conversations' };
  }
  if (/(待办|任务|要做|日程)/.test(text)) return { kind: 'tasks' };
  if (/(帮助|help|菜单|能做什么|指令)/i.test(text)) return { kind: 'help' };
  return { kind: 'unknown' };
}

/** 状态回复：只写实测到的数字，缺数据时写「未知」而不是编一个。 */
export function formatStatusReply(input: {
  conversationCount: number;
  loggedIn: boolean;
  remaining: number;
  lastInboundAt: number;
}): string {
  const last = input.lastInboundAt > 0 ? new Date(input.lastInboundAt).toLocaleString('zh-CN') : '还没收到过消息';
  return [
    '【Convo Insight 状态】',
    `已导入会话：${input.conversationCount} 个`,
    `微信通道：${input.loggedIn ? '已连接' : '未登录'}`,
    `本窗口剩余可发：${input.remaining} 条`,
    `上次收到消息：${last}`,
  ].join('\n');
}

/** 会话清单回复：最多列 5 条，超出部分用「还有 N 个」收口，避免一次刷屏。 */
export function formatConversationReply(titles: string[], total: number): string {
  if (titles.length === 0) return '还没有导入任何会话。发「抓取」可以在电脑上打开抓取窗口。';
  const head = titles.slice(0, 5).map((title, index) => `${index + 1}. ${title}`);
  const rest = total - head.length;
  return ['【最近会话】', ...head, rest > 0 ? `还有 ${rest} 个未列出。` : ''].filter(Boolean).join('\n');
}

/** 待办回复：只列没做完的，最多 5 条。 */
export function formatTaskReply(titles: string[]): string {
  if (titles.length === 0) return '今天没有未完成的待办。';
  const head = titles.slice(0, 5).map((title, index) => `${index + 1}. ${title}`);
  const rest = titles.length - head.length;
  return ['【待办】', ...head, rest > 0 ? `还有 ${rest} 条未列出。` : ''].filter(Boolean).join('\n');
}
