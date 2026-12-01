/**
 * 让 agent 能真正驱动「批量导入」，而不是只会说“请到工作台操作”。
 *
 * 和删除命令同一套原则：先判句式 → 读真实导出目录 → 算出「哪些还没导入」→
 * 给出可点的确认项；确认后由 App 把同一批目录放进执行队列。
 * 状态查询只读最近一次批量导入的真实结果，不编造。
 */
import type { ConversationRecord } from '@convo/shared';
import { isDirectoryImported, type BatchSummary } from './importBatch';
import type { ExportDirectoryInfo } from './importBundle';

export interface BatchImportIntent {
  kind: 'ask' | 'confirm' | 'status';
  /** 要导入的目录（ask 里是待导入清单，confirm 里是本次执行范围）。 */
  paths: string[];
  answer: string;
  clarificationOptions?: Array<{ label: string; value: string }>;
}

/** 用户在对话里点「取消，不导入」时走这里，避免被当成普通问题。 */
export function isCancelBatchImport(question: string): boolean {
  return /^取消批量导入\s*[。.!！]?$/.test(question.trim());
}

/** 廉价预判：不是批量导入相关的话，不去读本机导出目录列表。 */
export function looksLikeBatchImportCommand(question: string): boolean {
  const trimmed = question.trim();
  if (!trimmed) return false;
  return (
    isCancelBatchImport(trimmed) ||
    STATUS_RE.test(trimmed) ||
    CONFIRM_RE.test(trimmed) ||
    ASK_RES.some((pattern) => pattern.test(trimmed))
  );
}

const STATUS_RE =
  /(?:批量)?导入(?:队列|进度|状态|结果|情况)|导入了(?:几条|多少|哪些)|刚才.{0,8}导入|导入(?:成功|完了?)(?:吗|么|没)/;
const CONFIRM_RE = /^确认批量导入(?:\s*\d+\s*项)?\s*[。.!！]?$/;
const ASK_RES = [
  /^(?:请|帮我|麻烦|帮忙)?\s*(?:批量|一次性|全部|一键)\s*(?:导入|读入)/,
  /^(?:把|将)?\s*(?:本机|本地)?\s*(?:全部|所有|剩下的|还没导入的|未导入的)\s*(?:导出(?:记录|目录|文件夹|内容|会话)?)?\s*(?:都|全部|全)?\s*(?:导入|读入)(?:进来|到工作台|到知识库)?\s*[。.!！]?$/,
  /^(?:导入|读入)\s*(?:本机|本地)?\s*(?:全部|所有|剩下的|还没导入的|未导入的)?\s*导出(?:记录|目录|文件夹|内容|会话)\s*(?:到|进)?\s*(?:工作台|知识库|软件)?\s*[。.!！]?$/,
  /^(?:把|将)\s*(?:全部|所有|本机|本地)?\s*导出(?:记录|目录|文件夹|内容|会话)?\s*(?:都|全部|全)\s*(?:导入|读入)\s*(?:进来)?\s*[。.!！]?$/
];

function pendingDirectories(
  directories: ExportDirectoryInfo[],
  records: ConversationRecord[]
): ExportDirectoryInfo[] {
  const seen = new Set<string>();
  return directories.filter((directory) => {
    if (seen.has(directory.path)) return false;
    seen.add(directory.path);
    return !isDirectoryImported(directory, records);
  });
}

function describePending(pending: ExportDirectoryInfo[]): string[] {
  const lines = pending.slice(0, 6).map((directory) => {
    const media = directory.mediaCount ? `，附件 ${directory.mediaCount} 个` : '';
    return `· ${directory.name}（${directory.textFile || '无正文文件'}${media}）`;
  });
  if (pending.length > 6) lines.push(`· 另有 ${pending.length - 6} 个目录…`);
  return lines;
}

function statusIntent(
  directories: ExportDirectoryInfo[],
  records: ConversationRecord[],
  last: BatchSummary | null
): BatchImportIntent {
  const pending = pendingDirectories(directories, records);
  const lines: string[] = [];
  if (last) {
    const time = new Date(last.at).toLocaleString('zh-CN');
    lines.push(
      `上一次批量导入（${time}）：成功 ${last.done} 项、失败 ${last.failed} 项、跳过 ${last.skipped} 项，共生成 ${last.records} 条会话。`
    );
  } else {
    lines.push('还没有跑过批量导入。');
  }
  lines.push(
    pending.length > 0
      ? `本机还有 ${pending.length} 个导出目录没导入。回复「批量导入」可以一次处理完，导入后会自动生成摘要并同步到本机知识库。`
      : `本机 ${directories.length} 个导出目录都已导入过，没有待处理的目录。`
  );
  return { kind: 'status', paths: pending.map((directory) => directory.path), answer: lines.join('\n') };
}

/**
 * 解析一条问答输入里的批量导入意图；不相关返回 null，交给后续 RAG。
 */
export function parseBatchImportQuestion(
  question: string,
  directories: ExportDirectoryInfo[],
  records: ConversationRecord[],
  last: BatchSummary | null = null
): BatchImportIntent | null {
  const trimmed = question.trim();
  if (!trimmed) return null;

  if (STATUS_RE.test(trimmed)) return statusIntent(directories, records, last);

  if (CONFIRM_RE.test(trimmed)) {
    const pending = pendingDirectories(directories, records);
    if (pending.length === 0) {
      return {
        kind: 'status',
        paths: [],
        answer: '待导入队列是空的：本机导出目录都已经在应用内，或目录列表为空。没有开始新的导入。'
      };
    }
    return { kind: 'confirm', paths: pending.map((directory) => directory.path), answer: '' };
  }

  if (!ASK_RES.some((pattern) => pattern.test(trimmed))) return null;

  const pending = pendingDirectories(directories, records);
  if (pending.length === 0) {
    return {
      kind: 'status',
      paths: [],
      answer:
        directories.length === 0
          ? '本机还没有导出目录。请先在「微信本机导出」里导出一次，或在工作台手动选择目录。'
          : `本机 ${directories.length} 个导出目录都已经在应用内，不需要重复导入。如需重新导入，可在工作台的多选清单里勾选对应目录。`
    };
  }

  return {
    kind: 'ask',
    paths: pending.map((directory) => directory.path),
    answer: [
      `本机还有 ${pending.length} 个导出目录没导入，会按顺序逐个读取正文与附件，每导入一条就自动生成摘要并同步到本机知识库：`,
      ...describePending(pending),
      '',
      `要现在批量导入这 ${pending.length} 项吗？导入过程中可以在工作台的「处理队列」看到实时进度。`
    ].join('\n'),
    clarificationOptions: [
      { label: `确认批量导入 ${pending.length} 项`, value: `确认批量导入 ${pending.length} 项` },
      { label: '取消，不导入', value: '取消批量导入' }
    ]
  };
}
