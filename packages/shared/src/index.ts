export type SourceType =
  | 'chat-import'
  | 'audio-import'
  | 'authorized-api'
  | 'mobile-capture'
  | 'manual-paste';

export type ProcessingMode = 'local' | 'cloud-approved' | 'queued';

export type SourceFormat = 'plain-text' | 'wechat-json' | 'wechat-txt' | 'audio';

export type SegmentKind =
  | 'text'
  | 'image'
  | 'sticker'
  | 'voice'
  | 'video'
  | 'file'
  | 'link'
  | 'forward'
  | 'system'
  | 'other';

export const SCHEMA_VERSION = 3;
export const SYNC_PROTOCOL_VERSION = 2;
export const SUMMARY_PROMPT_VERSION = 4;

/** 媒体附件的本地状态。只有 available 才会在界面上显示文件内容。 */
export type MediaStatus = 'exported' | 'missing' | 'failed' | 'skipped' | 'unknown';
export type AttachmentKind = 'image' | 'sticker' | 'voice' | 'video' | 'file' | 'other';

/**
 * 附件元数据。文件本体不放在会话记录里（避免撑爆 localStorage / 同步包），
 * 只保存 assetId；前端按 assetId 从本机 IndexedDB 媒体库读取 dataUrl。
 */
export interface MediaAttachment {
  /** 本机媒体库键，形如 `<recordId>/<fileName>`。 */
  id: string;
  fileName: string;
  relativePath?: string;
  kind: AttachmentKind;
  label: string;
  mime: string;
  status: MediaStatus;
  sizeBytes?: number;
  sha256?: string;
  format?: string;
  reason?: string;
  note?: string;
  /** 只导出了本机缓存的缩略图，原图/中图未下载；绝不冒充原图。 */
  thumbnail?: boolean;
  /** 导入时是否真的找到了文件本体（内嵌媒体库或直接指向本机导出文件）。 */
  hasAsset: boolean;
  /** 大文件（通常是视频）不内嵌 base64，只保存本机路径，按需用系统程序打开。 */
  localPath?: string;
  /** 导出时识别到的视频编码 fourcc（如 hvc1 / avc1）；无法识别时留空。 */
  codec?: string;
  /** 微信本机缓存里的视频首帧封面相对路径，避免内置播放器不支持 H.265 时显示空白。 */
  posterPath?: string;
  /** 是否能在界面里直接预览（图片/视频/音频；其它类型显示可打开的文件卡片）。 */
  viewable: boolean;
  /** 所属原文片段，摘要中的媒体引用点击后回到时间轴。 */
  segmentId?: string;
}

export interface MediaSummary {
  total: number;
  exported: number;
  available: number;
  missing: number;
  failed: number;
  byKind: Record<string, number>;
}

/** 摘要中的媒体引用：指向原文片段，点击可回到时间轴。 */
export interface MediaHighlight {
  segmentId: string;
  attachmentId: string;
  fileName: string;
  kind: AttachmentKind;
  label: string;
}

export interface KeyPointPart {
  /** 未匹配到附件时就是要显示的文字；匹配到时是占位符原文（通常不显示）。 */
  text: string;
  /** 媒体占位符标签，例如「表情」。 */
  label?: string;
  /** 匹配到的附件引用。 */
  ref?: MediaHighlight;
}

const KEY_POINT_PLACEHOLDER = /\[(图片|表情|动画表情|语音|视频|文件)\]/g;
const PLACEHOLDER_KIND: Record<string, AttachmentKind> = {
  图片: 'image',
  表情: 'sticker',
  动画表情: 'sticker',
  语音: 'voice',
  视频: 'video',
  文件: 'file'
};

/**
 * 把要点文本按 [图片]/[表情] 等占位符切分，按出现顺序为占位符匹配同类型附件。
 * 表情与图片允许有限互换（导出侧偶尔互相标注），其余必须严格匹配；
 * 找不到对应附件时保留原占位文字，绝不猜测或错位显示。
 */
export function splitKeyPointMedia(text: string, refs: MediaHighlight[]): KeyPointPart[] {
  const parts: KeyPointPart[] = [];
  const used = new Set<number>();
  let cursor = 0;
  for (const match of text.matchAll(KEY_POINT_PLACEHOLDER)) {
    const at = match.index ?? 0;
    if (at > cursor) parts.push({ text: text.slice(cursor, at) });
    const label = match[1];
    const wanted = PLACEHOLDER_KIND[label];
    const index = refs.findIndex((ref, position) => {
      if (used.has(position) || !wanted) return false;
      if (ref.kind === wanted) return true;
      if ((label === '表情' || label === '动画表情') && ref.kind === 'image') return true;
      return label === '图片' && ref.kind === 'sticker';
    });
    if (index >= 0) {
      used.add(index);
      parts.push({ text: match[0], label, ref: refs[index] });
    } else {
      parts.push({ text: match[0] });
    }
    cursor = at + match[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

export interface ConsentInfo {
  granted: boolean;
  source: string;
  notice: string;
  grantedAt: string;
}

export interface MessageReference {
  sender?: string;
  content?: string;
  description?: string;
}

export interface WechatExportMeta {
  chat?: string;
  chatUsername?: string;
  chatType?: string;
  timezone?: string;
  rangeStart?: string;
  rangeEnd?: string;
  messageCount?: number;
  forwardedMessageCount?: number;
  source?: string;
  scopeNote?: string;
  unresolvedSenderCount?: number;
  plaintextDatabaseSaved?: boolean;
  keysSaved?: boolean;
  contactsAvailable?: boolean;
  [key: string]: unknown;
}

export interface ConversationSegment {
  id: string;
  speaker: string;
  text: string;
  startedAt?: string;
  endedAt?: string;
  sourceRef?: string;
  kind?: SegmentKind;
  kindLabel?: string;
  senderId?: string;
  reference?: MessageReference;
  forwardedSegments?: ConversationSegment[];
  originalDisplayTime?: string;
  /** 该条消息的本机媒体附件（图片 / 表情 / 语音 / 视频 / 文件）。 */
  media?: MediaAttachment[];
}

/**
 * 微信聊天对象的资料快照。每次导入/合并都会更新一次，
 * 用来反映用户改过的备注（显示名）、群名与聊天类型。
 * 头像：微信聊天库本身不导出头像文件，这里保留字段；为空时界面显示名称首字。
 */
export interface ChatProfile {
  displayName: string;
  username?: string;
  /** 'group' | 'private'；旧导出可能为空。 */
  chatType?: string;
  /** 微信备注；导出只有显示名时与 displayName 相同。 */
  remark?: string;
  /** 头像（data URL 或本机缓存路径），当前版本留空。 */
  avatar?: string;
  updatedAt: string;
}

/** 最近一次「同一聊天对象再次导入」的合并结果，会话页据此显示新增提示。 */
export interface MergeNotice {
  at: string;
  added: number;
  total: number;
  /** 合并进来的导出目录名（不含完整路径）。 */
  sourceName?: string;
  /** 给人看的变化说明，例如「名称：旧 → 新」「新增 12 条消息」。 */
  changes: string[];
}

export interface ConversationRecord {
  id: string;
  sourceType: SourceType;
  sourceHash: string;
  title: string;
  participants: string[];
  startedAt?: string;
  endedAt?: string;
  deviceId: string;
  processingMode: ProcessingMode;
  segments: ConversationSegment[];
  consent: ConsentInfo;
  createdAt: string;
  schemaVersion: number;
  sourceFormat?: SourceFormat;
  sourceMeta?: WechatExportMeta;
  /** 本会话是从哪个导出目录导入的；agent 删除会话时可据此连文件一起移入回收站。 */
  sourceDirectory?: string;
  warnings?: string[];
  mediaSummary?: MediaSummary;
  /** 微信聊天对象资料（名称/备注/类型），每次导入都会刷新。 */
  chatProfile?: ChatProfile;
  /** 最近一次合并的结果；没有合并过则为空。 */
  mergeNotice?: MergeNotice;
}

export interface TodoItem {
  text: string;
  dueAt?: string;
  owner?: string;
  segmentId?: string;
}

export interface AmountItem {
  value: number;
  currency?: string;
  /** 说明这笔数字的口径，例如「每斤让价」；总额时不填。 */
  note?: string;
  context: string;
  segmentId?: string;
}

export interface CommitmentItem {
  text: string;
  owner?: string;
  dueAt?: string;
  segmentId?: string;
}

export interface Citation {
  segmentId: string;
  quote: string;
}

export interface SummaryResult {
  conversationId: string;
  brief: string;
  keyPoints: string[];
  decisions: string[];
  todos: TodoItem[];
  amounts: AmountItem[];
  commitments: CommitmentItem[];
  citations: Citation[];
  generatedAt: string;
  promptVersion: number;
  /** 摘要中提及的媒体附件（只含引用，不含文件本体）。 */
  mediaHighlights?: MediaHighlight[];
  mediaSummary?: MediaSummary;
  /**
   * 与 keyPoints 同索引的媒体引用。每条要点文本里的 [图片] / [表情] 等占位符，
   * 按出现顺序对应这里同一索引下的附件；只存引用，不存文件本体。
   * 旧摘要没有该字段时，前端按原文片段自行回退关联。
   */
  keyPointMedia?: MediaHighlight[][];
}

export interface SyncEnvelope {
  envelopeId: string;
  deviceId: string;
  payloadType: 'capture' | 'ack' | 'result';
  ciphertext: string;
  createdAt: string;
  signature: string;
  protocolVersion: number;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
  id: string;
  kind: 'import' | 'transcribe' | 'summary' | 'index';
  label: string;
  status: JobStatus;
  progress: number;
  error?: string;
  createdAt: string;
}

export function createId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function simpleHash(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/* ------------------------------------------------------------------ *
 * 本地任务中心
 *
 * 与 SummaryResult.todos（只读快照、每次重算）不同，TaskItem 是可持久化、
 * 状态可回写的实体。五类工具能力全部在本机实现，不依赖任何云端服务。
 * ------------------------------------------------------------------ */

export type TaskStatus = 'open' | 'done' | 'void';

/** 任务来源。原文逐字照抄，便于回到会话核对，不做改写或推断。 */
export interface TaskSource {
  conversationId: string;
  conversationTitle?: string;
  segmentId?: string;
  speaker?: string;
  occurredAt?: string;
  quote: string;
}

export interface TaskItem {
  id: string;
  title: string;
  status: TaskStatus;
  /** 绝对日期 YYYY-MM-DD；没有明确日期时省略，绝不写「今天/明天」。 */
  dueAt?: string;
  owner?: string;
  /** 所属清单：会话 ID 或用户自建清单名，默认 inbox。 */
  project: string;
  source?: TaskSource;
  /** 去重指纹：project + 归一化标题（不含日期，同一事项改期仍是同一条任务）。 */
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  voidReason?: string;
  notes?: string;
}

export interface TaskProject {
  id: string;
  title: string;
  openCount: number;
  doneCount: number;
}

export interface TaskQuery {
  status?: TaskStatus | 'all';
  keyword?: string;
  project?: string;
  dueBefore?: string;
  includeVoid?: boolean;
  limit?: number;
}

export interface CreateTaskInput {
  title: string;
  dueAt?: string;
  owner?: string;
  project?: string;
  source?: TaskSource;
  notes?: string;
}

/** 智能体可调用的工具名。实现见 @convo/agents 的 taskTools.ts，全程本机 stdio/内存，无网络。 */
export const TASK_TOOL_NAMES = [
  'list_task_projects',
  'list_open_tasks',
  'list_completed_tasks',
  'search_tasks',
  'create_task',
  'complete_task',
  'void_task',
  'reschedule_task'
] as const;

export type TaskToolName = (typeof TASK_TOOL_NAMES)[number];

export const TASK_SCHEMA_VERSION = 1;

/** 视频首帧封面在媒体库中的派生键；视频本体仍只保留本机路径。 */
export function posterAssetId(attachmentId: string): string {
  return `${attachmentId}::poster`;
}
