/**
 * agent 删除命令的编排层：先解析目标，再回磁盘核验“这个导出目录里到底有没有聊天记录”，
 * 最后带着真实依据重新生成确认文案。
 *
 * 只有核验过才敢说“找到了导出目录”；读不到目录列表或核验失败时，退回纯会话删除，
 * 不会凭目录名猜着删文件。
 */
import type { ConversationRecord } from '@convo/shared';
import {
  looksLikeDeleteCommand,
  parseDeleteRecordIntent,
  pathKey,
  type DeleteRecordIntent,
  type ExportDirectoryEntry
} from './deleteRecordAction';
import {
  inspectExportDirectory,
  listExportDirectories,
  type ExportDirectoryInspection
} from './importBundle';

export interface DeleteIntentDependencies {
  listDirectories?: () => Promise<ExportDirectoryEntry[]>;
  inspectDirectory?: (path: string, needle?: string) => Promise<ExportDirectoryInspection>;
}

/**
 * 解析一条问答输入是否要删除，并把磁盘核验结果合进确认文案。
 * 非删除命令返回 null，交由后续 RAG / 本地模型处理。
 */
export async function resolveDeleteRecordIntent(
  question: string,
  records: ConversationRecord[],
  dependencies: DeleteIntentDependencies = {}
): Promise<DeleteRecordIntent | null> {
  const listDirectories = dependencies.listDirectories ?? listExportDirectories;
  const inspectDirectory = dependencies.inspectDirectory ?? inspectExportDirectory;

  // 先看句式：普通问答直接返回 null，不扫描磁盘目录。
  if (!looksLikeDeleteCommand(question)) return null;

  let directories: ExportDirectoryEntry[] = [];
  try {
    directories = await listDirectories();
  } catch {
    // 列表读不到（非桌面端 / 目录不可访问）时仍允许只删应用内会话。
    directories = [];
  }

  const first = parseDeleteRecordIntent(question, records, { directories });
  if (!first) return null;
  // 取消、以及确认执行都不需要再核验：确认文案在上一轮已经核验过。
  if (first.kind !== 'ask') return first;

  const paths = new Set<string>();
  if (first.sourceDirectory) paths.add(first.sourceDirectory);
  for (const target of first.directoryTargets ?? []) paths.add(target.path);
  if (paths.size === 0) return first;

  const needle = first.target ?? first.title ?? '';
  const inspections: Record<string, ExportDirectoryInspection> = {};
  for (const path of [...paths].slice(0, 4)) {
    try {
      inspections[pathKey(path)] = await inspectDirectory(path, needle);
    } catch {
      // 单个目录核验失败就跳过，文案会退回“目录存在但未读取正文”。
    }
  }
  if (Object.keys(inspections).length === 0) return first;

  return (
    parseDeleteRecordIntent(question, records, { directories, inspections }) ?? first
  );
}
