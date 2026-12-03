/**
 * 智能体界面右侧功能栏：按钮 → 提示词 → 用户确认 → 执行。
 *
 * 这里只放「提示词」「可用性」「确定性回答」三件纯逻辑，不碰 React 与 Tauri：
 * 点按钮的真实动作（打开面板、拉目录）留在 App 里，方便单测也能覆盖文案。
 *
 * 注意：按钮本身**不执行**，只把 prompt 注入输入框；副作用由用户点「执行」触发，
 * 避免「还没确认就把窗口弹出来」这种不符合直觉的行为。
 */
import type { TabKey } from '../components/AppShell';

export type AgentActionId =
  | 'import-file'
  | 'batch-dir'
  | 'fetch-wechat'
  | 'summary'
  | 'goods'
  | 'print'
  | 'tasks'
  | 'speaker'
  | 'bridge'
  | 'backup';

export type AgentGroup = '导入' | '整理' | '查询' | '设置';

/** 按钮点击后在本机立刻做的事；没有就是纯对话。 */
export type AgentRunKind = 'fetch' | 'goods' | 'print' | 'batch';

export interface AgentAction {
  id: AgentActionId;
  group: AgentGroup;
  label: string;
  hint: string;
  /** 注入对话框的那句话。 */
  prompt: string;
  run?: AgentRunKind;
  /** 回复里「打开 X」按钮要去的页签。 */
  tab?: TabKey;
  tabLabel?: string;
  /** 前置条件不满足时，右侧栏那个小黄标显示什么。 */
  blockedLabel?: string;
}

export const AGENT_GROUPS: AgentGroup[] = ['导入', '整理', '查询', '设置'];

export const AGENT_ACTIONS: AgentAction[] = [
  {
    id: 'import-file',
    group: '导入',
    label: '导入聊天记录',
    hint: '文件 / 音频 / 粘贴',
    prompt: '帮我导入聊天记录。',
    tab: 'workbench',
    tabLabel: '工作台'
  },
  {
    id: 'batch-dir',
    group: '导入',
    label: '批量导入目录',
    hint: '一次读多个导出目录',
    prompt: '批量导入导出目录里的聊天记录。',
    run: 'batch',
    tab: 'workbench',
    tabLabel: '工作台'
  },
  {
    id: 'fetch-wechat',
    group: '导入',
    label: '抓取本机微信',
    hint: '按会话勾选后导入',
    prompt: '抓取本机微信的聊天记录。',
    run: 'fetch'
  },
  {
    id: 'summary',
    group: '整理',
    label: '会话摘要',
    hint: '共识 / 分歧 / 待办',
    prompt: '帮我看下已有会话的摘要。',
    tab: 'conversations',
    tabLabel: '会话与摘要'
  },
  {
    id: 'goods',
    group: '整理',
    label: '货品清单',
    hint: '抽货品并合并',
    prompt: '帮我整理货品清单。',
    run: 'goods'
  },
  {
    id: 'print',
    group: '整理',
    label: '生成打印文件',
    hint: 'Word / PDF / 图片',
    prompt: '把货品清单生成可打印文件。',
    run: 'print',
    blockedLabel: '暂无清单'
  },
  {
    id: 'tasks',
    group: '查询',
    label: '今日待办',
    hint: '未完成与截止日',
    prompt: '今天有哪些待办？',
    tab: 'tasks',
    tabLabel: '任务中心'
  },
  {
    id: 'speaker',
    group: '查询',
    label: '按人查发言',
    hint: '某人说过的原话',
    prompt: '帮我按人查发言。',
    tab: 'speaker',
    tabLabel: '按人查发言'
  },
  {
    id: 'bridge',
    group: '设置',
    label: '微信通道',
    hint: '扫码 / 剩余额度',
    prompt: '微信通道现在什么状态？',
    tab: 'settings',
    tabLabel: '隐私与智能体'
  },
  {
    id: 'backup',
    group: '设置',
    label: '隐私与备份',
    hint: '备份 / 脱敏 / 清空',
    prompt: '数据备份和脱敏设置在哪调？',
    tab: 'settings',
    tabLabel: '隐私与智能体'
  }
];

export function findAgentAction(id: AgentActionId): AgentAction | undefined {
  return AGENT_ACTIONS.find((action) => action.id === id);
}

/** 去掉句末标点与多余空白，用来比对「这句话是不是某个固定指令」。 */
function normalizeIntent(text: string): string {
  return text.trim().replace(/[。！？!?，,；;：:\s]+$/g, '').toLowerCase();
}

/**
 * 把用户输入识别成功能动作。
 *
 * 只认「整句就是那条指令」或很明确的短指令，避免普通提问里出现「摘要」两个字
 * 就被强行跳页。优先精确匹配按钮提示词，其次才是少量口语别名。
 */
export function resolveAgentIntent(text: string): AgentAction | undefined {
  const normalized = normalizeIntent(text);
  if (!normalized) return undefined;

  for (const action of AGENT_ACTIONS) {
    if (normalizeIntent(action.prompt) === normalized) return action;
  }

  // 只认短指令，不做「包含关键词就跳」：避免「帮我分析一下这个摘要」被误判成看摘要。
  const shortcuts: Array<{ id: AgentActionId; phrases: string[] }> = [
    { id: 'summary', phrases: ['会话摘要', '看摘要', '看下摘要', '帮我看下摘要', '查看摘要'] },
    { id: 'tasks', phrases: ['今日待办', '今天待办', '待办'] },
    { id: 'speaker', phrases: ['按人查发言'] },
    { id: 'goods', phrases: ['货品清单', '整理货品清单'] },
    { id: 'print', phrases: ['生成打印文件', '打印'] },
    { id: 'fetch-wechat', phrases: ['抓取本机微信', '扫描本机微信', '抓取微信'] },
    { id: 'bridge', phrases: ['微信通道'] },
    { id: 'backup', phrases: ['隐私与备份', '数据备份'] },
    { id: 'batch-dir', phrases: ['批量导入目录', '批量导入'] },
    { id: 'import-file', phrases: ['导入聊天记录'] }
  ];
  for (const shortcut of shortcuts) {
    if (shortcut.phrases.some((phrase) => normalizeIntent(phrase) === normalized)) {
      return findAgentAction(shortcut.id);
    }
  }
  return undefined;
}

/**
 * 动作的前置条件：返回 `undefined` 表示可以执行，返回字符串表示禁用原因。
 *
 * 「生成打印文件」必须排在「货品清单」之后：没有清单就打印，等于让用户
 * 点开后看到一个空面板，还会以为功能坏了。这类判断放在这里，界面只负责按结果置灰。
 */
export function actionUnavailableReason(action: AgentAction, ctx: AgentContext): string | undefined {
  if (action.id === 'print' && ctx.goodsSessionCount === 0) {
    return '还没有货品清单。先在「货品清单」里勾选会话生成一次，再来打印。';
  }
  return undefined;
}

/** 整栏的可用性映射，界面按 id 查；没进 map 的就是可用。 */
export function actionAvailability(ctx: AgentContext): Partial<Record<AgentActionId, string>> {
  const map: Partial<Record<AgentActionId, string>> = {};
  for (const action of AGENT_ACTIONS) {
    const reason = actionUnavailableReason(action, ctx);
    if (reason) map[action.id] = reason;
  }
  return map;
}

/** 执行时要读的现状；由 App 从真实数据里现算，不从模型猜。 */
export interface AgentContext {
  conversationCount: number;
  recentTitles: string[];
  openTasks: Array<{ title: string; dueAt?: string }>;
  goodsSessionCount: number;
  goodsItemCount: number;
  /** 用户已在清单面板确认过的份数与货品项数；0 表示还没选过，打印前需要先勾选。 */
  selectedGoodsCount: number;
  selectedGoodsItemCount: number;
  bridge: { loggedIn: boolean; remaining: number } | null;
  /** 本机导出目录数量（批量导入用）。 */
  batchCandidateCount: number;
}

export interface AgentInstantAnswer {
  text: string;
  action?: { label: string; tab: TabKey };
}

function listOrNone(items: string[], empty: string, limit = 5): string {
  const shown = items.slice(0, limit);
  if (shown.length === 0) return empty;
  return shown.map((item, index) => `${index + 1}. ${item}`).join('\n');
}

function withAction(action: AgentAction, text: string): AgentInstantAnswer {
  return action.tab
    ? { text, action: { label: `打开${action.tabLabel ?? '页面'}`, tab: action.tab } }
    : { text };
}

/**
 * 确定性回答：不经过模型，点完立刻出结果——这正是「看起来是 agent 在调用、
 * 但比等模型快」的来源。
 */
export function buildInstantAnswer(action: AgentAction, ctx: AgentContext): AgentInstantAnswer {
  switch (action.id) {
    case 'import-file':
      return withAction(
        action,
        [
          '工作台的导入区支持三种入口：选择文件（.txt / .json / .md / 音频）、多选导出目录、直接粘贴文本。',
          '导入后会自动生成结构化摘要并建索引，整个过程不联网。'
        ].join('\n')
      );

    case 'batch-dir':
      if (ctx.batchCandidateCount === 0) {
        return withAction(
          action,
          '本机没有扫到可批量导入的导出目录。先用「微信本机导出」生成一份，再回来批量导入。'
        );
      }
      return withAction(
        action,
        [
          `本机找到 ${ctx.batchCandidateCount} 个导出目录，已打开导入清单。`,
          '清单里默认全选，勾掉不要的再点「开始导入」我才真正读盘——不会不经确认就动。'
        ].join('\n')
      );

    case 'fetch-wechat':
      return {
        text: [
          '已打开「抓取微信聊天记录」窗口。',
          '① 扫描本机会话 → ② 按分类勾选要保留的聊天对象 → ③ 选时间范围 → ④ 一键抓取并导入。',
          '已经导入过的会话会按时间去重合并，不会出现两条同名会话。'
        ].join('\n')
      };

    case 'summary':
      return withAction(
        action,
        [
          `已导入 ${ctx.conversationCount} 条会话。`,
          listOrNone(ctx.recentTitles, '还没有导入任何会话，先导入聊天记录。'),
          '',
          '打开后能看到每条会话的共识、分歧、待办与可回跳的引用片段。'
        ].join('\n')
      );

    case 'goods':
      if (ctx.goodsSessionCount === 0) {
        return {
          text: '当前已导入的会话里还没有识别到「货品 + 数量」。导入带订货数量的聊天记录后再试。'
        };
      }
      return {
        text: [
          `${ctx.goodsSessionCount} 条会话里识别到 ${ctx.goodsItemCount} 项货品，已打开清单面板。`,
          '勾选要合并的会话，可调纸张、字号、单双面与分栏，最后生成 Word / PDF / 图片。'
        ].join('\n')
      };

    case 'print':
      if (!ctx.goodsSessionCount) {
        return withAction(action, '现在还没有可打印的清单。先点「货品清单」勾选会话生成一次，再回来打印。');
      }
      // 没有确认过的选择时不硬塞全量：打印只认面板里勾的那几条，先让用户去勾。
      if (!ctx.selectedGoodsCount) {
        return {
          text: [
            '已打开货品清单面板：打印只会用你勾选的那几条，不会把全部会话都打进去。',
            '勾选后点「进入预览」，再生成 Word / PDF / 图片。'
          ].join('\n')
        };
      }
      return {
        text: [
          `已按你选的 ${ctx.selectedGoodsCount} 份清单（${ctx.selectedGoodsItemCount} 项货品）打开打印预览。`,
          '想换选择就点右侧「货品清单」重新勾选；预览里可改单双面与分栏。'
        ].join('\n')
      };

    case 'tasks':
      if (ctx.openTasks.length === 0) {
        return withAction(action, '待办清空了，当前没有未完成任务。');
      }
      return withAction(
        action,
        [
          `还有 ${ctx.openTasks.length} 件没完成：`,
          listOrNone(
            ctx.openTasks.map((task) =>
              task.dueAt ? `${task.title}（截止 ${task.dueAt.slice(0, 10)}）` : task.title
            ),
            '没有明细',
            5
          ),
          '',
          '打开任务中心可以改期、标记完成或作废。'
        ].join('\n')
      );

    case 'speaker':
      return withAction(
        action,
        [
          '「按人查发言」是一个独立页面：左边选人，右边按时间列原话。',
          '可以按会话、时间范围、关键词再筛一遍，每条都能跳回它所在的会话。',
          '不确定说的是谁时，页面里会先按发言条数列出候选人让你挑。'
        ].join('\n')
      );

    case 'bridge':
      return withAction(
        action,
        ctx.bridge?.loggedIn
          ? [
              '微信通道已连接，这台电脑上的文件可以直接推到你手机。',
              `本窗口还能发 ${ctx.bridge.remaining} 条（微信规定一个窗口最多 10 条，发完你在微信里回我一句就能续上）。`
            ].join('\n')
          : '微信通道还没登录。打开设置里的「微信通道」，用手机微信扫码即可，登录态会记住。'
      );

    case 'backup':
      return withAction(
        action,
        [
          '备份、脱敏与清空都在「隐私与智能体」：',
          '· 备份导出成本地文件，恢复时按会话覆盖；',
          '· 脱敏把手机号、身份证等打码，只影响显示；',
          '· 清空不可撤销，建议先备份。'
        ].join('\n')
      );

    default:
      return { text: '这个功能还没有接上。' };
  }
}
