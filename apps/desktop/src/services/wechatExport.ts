/**
 * Windows 微信 4.x 本机聊天记录导出：前端只传参数，不直接读微信数据库。
 * 所有实际读取都由 Rust 侧以隐藏窗口的子进程调用 core/scripts/export_wechat.py 完成。
 */
import { invoke } from '@tauri-apps/api/core';

export function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export interface WeChatEnvironment {
  skillDir: string;
  venvPython: string;
  wheelsDir: string;
  outputRoot: string;
  outputRootNote: string;
  ready: boolean;
  runtimeOk: boolean;
  pythonSource: string;
}

export interface ChatInfo {
  name: string;
  username: string;
  type: 'group' | 'private';
  /** 仅当列会话时开启「按活跃度排序」才有：本机该会话最后一条消息的时间戳（秒）。 */
  last_message_time?: number;
}

export interface ListResult {
  status: 'listed';
  chat_count: number;
  chats: ChatInfo[];
  contacts_available: boolean;
  unmapped_table_count: number;
  activity_included?: boolean;
  message_bodies_read: false;
  files_written: false;
}

export interface MediaSummary {
  requested: boolean;
  /** disabled | complete | partial | incomplete */
  status: string;
  total: number;
  exported: number;
  missing: number;
  failed: number;
  skipped: number;
  by_kind: Record<string, { exported: number; missing: number; failed: number }>;
  failure_reasons: Record<string, number>;
  directory: string | null;
  note: string;
}

/** 0.3.0 全量发现 / 增量断点 / 关键词补盲的汇总（仅启用相关开关时出现）。 */
export interface ExportDiscovery {
  all_chats: boolean;
  resume: boolean;
  first_run: boolean;
  overlap_minutes: number;
  new_chats: string[];
  new_chat_count: number;
  known_chat_count: number;
  keywords: string[];
  keyword_hits: number;
  keyword_matched_chats: number;
  state_file: string;
}

export interface SingleExport {
  status: 'complete';
  chat: string;
  chat_username: string;
  messages: number;
  expanded_messages: number;
  range_start: string;
  range_end_exclusive: string;
  text_file: string;
  json_file: string;
  validation_file: string;
  forwarded_type_counts: Record<string, number>;
  media?: MediaSummary;
  discovery?: ExportDiscovery;
}

export interface MultiExport {
  status: 'complete';
  chat_count: number;
  messages: number;
  exports: SingleExport[];
  discovery?: ExportDiscovery;
}

export type ExportResult = SingleExport | MultiExport;

export interface NeedsSelection {
  status: 'needs_selection';
  reason: string;
  query?: string;
  candidates: ChatInfo[];
}

export interface Failure {
  status: 'failed';
  reason: string;
}

export interface Cancelled {
  status: 'cancelled';
  reason: string;
}

export interface AccountInfo {
  name: string;
  dbDir: string;
}

export interface AccountsResult {
  accounts: AccountInfo[];
  multiple: boolean;
  error?: string;
}

export interface CoreEvent {
  event: string;
  [key: string]: unknown;
}

export interface CoreOutcome<T> {
  exitCode: number;
  status: 'complete' | 'listed' | 'failed' | 'needs_selection' | 'cancelled';
  payload: T;
  events: CoreEvent[];
  hint: string;
}

/** needs_selection 是可恢复状态，不是崩溃。 */
export class WeChatExportError extends Error {
  readonly payload: NeedsSelection | Failure;
  readonly hint: string;
  readonly events: CoreEvent[];

  constructor(payload: NeedsSelection | Failure, hint = '', events: CoreEvent[] = []) {
    super(payload.reason);
    this.name = 'WeChatExportError';
    this.payload = payload;
    this.hint = hint;
    this.events = events;
  }

  get needsSelection(): boolean {
    return this.payload.status === 'needs_selection';
  }

  get candidates(): ChatInfo[] {
    return this.needsSelection ? (this.payload as NeedsSelection).candidates : [];
  }
}

export class WeChatExportCancelled extends Error {
  constructor() {
    super('用户已取消导出');
    this.name = 'WeChatExportCancelled';
  }
}

export const MEDIA_KINDS = [
  { key: 'image', label: '图片' },
  { key: 'sticker', label: '表情包' },
  { key: 'voice', label: '语音' },
  { key: 'video', label: '视频' },
  { key: 'file', label: '文件附件' }
] as const;

export type MediaKind = (typeof MEDIA_KINDS)[number]['key'];

export interface ExportRequest {
  /** 必须是 --list-chats 返回的 username，不能用显示名。 */
  chats: string[];
  minutes?: number;
  start?: string;
  end?: string;
  allHistory?: boolean;
  outputRoot?: string;
  dbDir?: string;
  /** 默认 false：必须经界面上的专用授权勾选后才能开启。 */
  includeMedia?: boolean;
  /** 任一媒体提取失败即整体失败；建议与 includeMedia 一起开启。 */
  strictMedia?: boolean;
  /** 只导出指定类型；留空表示全部。 */
  mediaKinds?: MediaKind[];
  /** 0.3.0 全量会话发现：导出本机全部会话，新群自动纳入。开启时 chats 必须为空。 */
  allChats?: boolean;
  /** 0.3.0 增量断点：从上次导出水位继续；不能与其它时间窗参数同时用。 */
  resume?: boolean;
  /** 断点回退窗口（分钟），默认 180。 */
  overlapMinutes?: number;
  /** 断点文件路径；留空用输出根目录下的默认状态文件。 */
  stateFile?: string;
  /** 正文关键词补盲：命中这些关键词的会话自动纳入导出。 */
  messageKeywords?: string[];
}

function ensureDesktop(): void {
  if (!isDesktopRuntime()) {
    throw new Error('微信本机导出仅在桌面客户端可用，请在打包后的桌面应用中打开此页面。');
  }
}

function normalizeRequest(request: ExportRequest): Record<string, unknown> {
  const allChats = request.allChats === true;
  if (allChats && request.chats.length > 0) {
    throw new Error('「全量会话发现」不需要再勾选具体会话，请先清空选择');
  }
  if ((!allChats && !request.chats.length) || request.chats.some((chat) => !chat.trim())) {
    throw new Error('请至少选择一个会话，或开启「全量会话发现」');
  }
  const modes = [
    request.allHistory === true,
    request.start !== undefined,
    request.minutes !== undefined,
    request.resume === true
  ].filter(Boolean).length;
  if (modes > 1) throw new Error('时间窗只能选择一种方式（增量断点也是一种时间窗）');
  if (request.end !== undefined && request.start === undefined) {
    throw new Error('结束时间必须和开始时间一起使用');
  }
  if (request.minutes !== undefined && (!Number.isInteger(request.minutes) || request.minutes <= 0)) {
    throw new Error('分钟数必须是正整数');
  }
  if (request.overlapMinutes !== undefined && (!Number.isInteger(request.overlapMinutes) || request.overlapMinutes <= 0)) {
    throw new Error('断点回退窗口必须是正整数分钟');
  }
  const keywords = (request.messageKeywords ?? []).map((item) => item.trim()).filter(Boolean);
  if (keywords.some((item) => item.startsWith('-') || /[\r\n\0]/.test(item))) {
    throw new Error('补盲关键词不能包含控制字符或以 - 开头');
  }
  const includeMedia = request.includeMedia === true;
  const allowed = new Set<string>(MEDIA_KINDS.map((item) => item.key));
  const mediaKinds = request.mediaKinds ?? [];
  if (mediaKinds.some((kind) => !allowed.has(kind))) {
    throw new Error('媒体类型不在允许范围内');
  }
  if (!includeMedia && (request.strictMedia === true || mediaKinds.length > 0)) {
    throw new Error('媒体参数必须先勾选媒体导出授权');
  }
  return {
    chats: request.chats,
    minutes: request.minutes ?? null,
    start: request.start ?? null,
    end: request.end ?? null,
    allHistory: request.allHistory ?? false,
    outputRoot: request.outputRoot ?? null,
    dbDir: request.dbDir ?? null,
    includeMedia,
    strictMedia: includeMedia && request.strictMedia === true,
    mediaKinds: includeMedia && mediaKinds.length > 0 ? mediaKinds.join(',') : null,
    allChats,
    resume: request.resume === true,
    overlapMinutes: request.overlapMinutes ?? null,
    stateFile: request.stateFile?.trim() || null,
    messageKeyword: keywords.length > 0 ? keywords.join(',') : null
  };
}

export async function getEnvironment(): Promise<WeChatEnvironment> {
  ensureDesktop();
  return invoke<WeChatEnvironment>('wechat_export_environment');
}

export async function prepareEnvironment(): Promise<WeChatEnvironment> {
  ensureDesktop();
  return invoke<WeChatEnvironment>('wechat_export_prepare');
}

export async function listAccounts(): Promise<AccountsResult> {
  ensureDesktop();
  return invoke<AccountsResult>('wechat_export_accounts');
}

/** 只列会话元数据；核心保证 message_bodies_read=false、files_written=false。 */
export async function listChats(keyword = '', dbDir?: string, withActivity = false): Promise<ListResult> {
  ensureDesktop();
  const outcome = await invoke<CoreOutcome<ListResult>>('wechat_export_list_chats', {
    keyword,
    dbDir: dbDir ?? null,
    withActivity
  });
  if (outcome.status === 'needs_selection' || outcome.status === 'failed') {
    throw new WeChatExportError(
      outcome.payload as unknown as NeedsSelection | Failure,
      outcome.hint,
      outcome.events
    );
  }
  if (outcome.status === 'cancelled') throw new WeChatExportCancelled();
  return outcome.payload;
}

export async function runExport(request: ExportRequest): Promise<ExportResult> {
  ensureDesktop();
  const outcome = await invoke<CoreOutcome<ExportResult>>('wechat_export_run', {
    request: normalizeRequest(request)
  });
  if (outcome.status === 'needs_selection' || outcome.status === 'failed') {
    throw new WeChatExportError(
      outcome.payload as unknown as NeedsSelection | Failure,
      outcome.hint,
      outcome.events
    );
  }
  if (outcome.status === 'cancelled') throw new WeChatExportCancelled();
  if (outcome.payload.status !== 'complete') {
    throw new WeChatExportError({ status: 'failed', reason: '导出未返回 status=complete，不视为成功' });
  }
  return outcome.payload;
}

export async function cancelExport(): Promise<void> {
  ensureDesktop();
  await invoke<void>('wechat_export_cancel');
}

export function exportItems(result: ExportResult): SingleExport[] {
  return 'exports' in result ? result.exports : [result];
}

export const EVENT_LABELS: Record<string, string> = {
  args_validated: '参数校验完成',
  scanning_keys: '正在只读检查本机微信数据库材料',
  catalog_ready: '会话目录就绪',
  shard_start: '开始检查消息分片',
  shard_done: '分片检查完成',
  writing: '正在写出会话文件',
  validated: '回读校验通过',
  media_index_ready: '本机媒体缓存索引就绪',
  media_keys_ready: '本机媒体密钥校验完成',
  media_start: '开始提取本机媒体',
  media_progress: '媒体提取中',
  media_done: '媒体提取完成',
  resume_ready: '增量断点已定位',
  keyword_scan_done: '跨会话关键词补盲完成',
  discovery_ready: '会话发现结果已汇总'
};
