/**
 * 把「微信本机导出」目录或用户多选的文件，转换成工作台可解析的 ImportPayload。
 * 只在本机读取：目录由 Rust 侧命令限定范围，文件由浏览器 File API 读入内存，
 * 之后交给本机 IndexedDB 媒体库，不联网、不上传、不写聊天正文到日志。
 */
import { invoke } from '@tauri-apps/api/core';
import { isDesktopRuntime } from './wechatExport';
import {
  MEDIA_EXT_MIME,
  MEDIA_LIMITS,
  isSafeMediaFile,
  type ImportMediaFile,
  type ImportPayload
} from './importService';

interface BundleMediaFile {
  name: string;
  mime: string;
  size: number;
  dataUrl: string;
  /** media/xxx（图片视频语音）或 files/xxx（docx/pdf/xlsx 等文档）。 */
  relativePath?: string;
  localPath?: string;
}

export interface ExportBundle {
  text: string;
  fileName: string;
  directory: string;
  media: BundleMediaFile[];
}

export interface ExportDirectoryInfo {
  name: string;
  path: string;
  textFile: string;
  mediaCount: number;
  modified: number;
}

/** 本机探测到的、确实存在的可打开媒体的程序。 */
export interface OpenWithApp {
  id: string;
  name: string;
  path: string;
  hint: string;
}

export interface TrashExportResult {
  path: string;
  moved: boolean;
  alreadyMissing: boolean;
  message: string;
}

export interface OpenExportPathResult {
  requested: string;
  opened: string;
  /** 原目录已不存在，退到了上级目录。 */
  fallback: boolean;
  message: string;
}

/** 导出目录的真实内容核验结果：只统计大小/附件数/名字出现次数，不返回正文。 */
export interface ExportDirectoryInspection {
  path: string;
  exists: boolean;
  hasChatLog: boolean;
  textFile: string;
  textBytes: number;
  mediaCount: number;
  modified: number;
  mentions: number;
}

/** 删除前核验目录里是否真有聊天记录；needle 用于统计某个名字在正文里出现几次。 */
export async function inspectExportDirectory(
  path: string,
  needle?: string
): Promise<ExportDirectoryInspection> {
  if (!isDesktopRuntime()) throw new Error('检查导出文件夹只在桌面客户端可用');
  const trimmed = path.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) throw new Error('导出目录路径为空');
  return invoke<ExportDirectoryInspection>('inspect_export_directory', {
    path: trimmed,
    needle: needle?.trim() || null
  });
}

/** 把某个会话的实际导出目录移入系统回收站；Rust 侧会再次校验它确实是导出会话目录。 */
export async function trashExportDirectory(path: string): Promise<TrashExportResult> {
  if (!isDesktopRuntime()) {
    throw new Error('删除导出文件夹只在桌面客户端可用');
  }
  const trimmed = path.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) throw new Error('导出目录路径为空');
  return invoke<TrashExportResult>('trash_export_directory', { path: trimmed });
}

/** 同一聊天对象重复导出时的目录合并结果。 */
export interface MergeExportResult {
  path: string;
  source: string;
  added: number;
  total: number;
  mediaCopied: number;
  removedSource: boolean;
  title: string;
  chatUsername: string;
}

/**
 * 把 source 目录并入 target 目录：JSON 去重排序、TXT 重新生成、媒体按名补齐，
 * 成功后删除 source（用户选择「合并后直接删除」）。任何一步失败都不会删来源。
 */
export async function mergeExportDirectory(target: string, source: string): Promise<MergeExportResult> {
  if (!isDesktopRuntime()) throw new Error('合并导出目录只在桌面客户端可用');
  const clean = (value: string) => value.trim().replace(/^["']|["']$/g, '');
  const left = clean(target);
  const right = clean(source);
  if (!left || !right) throw new Error('合并目录路径为空');
  if (left.toLowerCase() === right.toLowerCase()) throw new Error('目标目录与来源目录相同');
  return invoke<MergeExportResult>('merge_export_directory', { target: left, source: right });
}

/** 列出本机真实存在的播放器；系统默认关联可能指向已卸载的程序，不能只依赖它。 */
export async function listOpenWithApps(): Promise<OpenWithApp[]> {
  if (!isDesktopRuntime()) return [];
  return invoke<OpenWithApp[]>('list_open_with_apps');
}

/** 打开文件的结果；cancelled 表示用户在系统「打开方式」里主动取消，不是失败。 */
export interface OpenFileResult {
  path: string;
  cancelled: boolean;
  message: string;
}

/** 用指定方式打开本机文件（播放器 / 系统选择界面 / 打开所在文件夹 / 系统默认）。 */
export async function openFileWith(
  path: string,
  appId: string,
  outputRoot?: string,
  relativePath?: string
): Promise<OpenFileResult> {
  if (!isDesktopRuntime()) throw new Error('打开本机文件只在桌面客户端可用');
  const trimmed = path.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) throw new Error('路径为空');
  // Tauri 命令参数在 JS 侧统一用 camelCase（Rust 的 app_id -> appId）。
  // 之前传 app_id 会被当作未知字段丢弃，导致所有打开方式都报 missing required key appId。
  // outputRoot / relativePath：旧 localPath 失效时，Rust 侧据此在导出目录下重新定位文件。
  const result = await invoke<OpenFileResult | string>('open_file_with', {
    path: trimmed,
    appId,
    outputRoot: outputRoot?.trim() || null,
    relativePath: relativePath?.trim() || null
  });
  // 兼容旧版本 Rust 只返回路径字符串的情况。
  if (typeof result === 'string') return { path: result, cancelled: false, message: '' };
  return result;
}

/**
 * 打开某次导出的目录。目录被删/移走后 Rust 侧会退到仍存在的上级目录，
 * 并在 message 里说明，而不是直接报「路径不存在」。
 */
export async function openExportDirectory(path: string): Promise<OpenExportPathResult> {
  if (!isDesktopRuntime()) throw new Error('打开导出目录只在桌面客户端可用');
  const trimmed = path.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) throw new Error('路径为空');
  return invoke<OpenExportPathResult>('open_export_directory', { path: trimmed });
}

/** 列出本机已有的微信导出会话目录，不打开系统文件对话框。 */
export async function listExportDirectories(): Promise<ExportDirectoryInfo[]> {
  if (!isDesktopRuntime()) {
    throw new Error('导出目录列表只在桌面客户端可用');
  }
  return invoke<ExportDirectoryInfo[]>('list_export_directories');
}

export async function readExportBundle(directory: string): Promise<ExportBundle> {
  if (!isDesktopRuntime()) {
    throw new Error('目录导入只在桌面客户端可用；请使用「选择文件」同时选中聊天记录与媒体文件。');
  }
  const trimmed = directory.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) throw new Error('请先填写导出目录路径');
  return invoke<ExportBundle>('read_export_bundle', { directory: trimmed });
}

/**
 * 用系统程序打开本机导出目录 / 媒体文件（视频、压缩包、Office 文档等）。
 * 只由用户点击触发；路径由 Rust 侧 canonicalize，不记录日志、不联网。
 */
export async function openLocalPath(path: string): Promise<string> {
  if (!isDesktopRuntime()) throw new Error('打开本机文件夹只在桌面客户端可用');
  const trimmed = path.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) throw new Error('路径为空');
  return invoke<string>('open_local_path', { path: trimmed });
}

export function bundleToImportPayload(bundle: ExportBundle): ImportPayload {
  return {
    title: bundle.fileName.replace(/\.[^.]+$/, '') || '微信导出会话',
    text: bundle.text,
    sourceType: 'chat-import',
    fileName: bundle.fileName,
    sourceDirectory: bundle.directory,
    mediaFiles: bundle.media.map((file) => ({
      name: file.name,
      dataUrl: file.dataUrl,
      mime: file.mime,
      size: file.size,
      relativePath: file.relativePath || `media/${file.name}`,
      localPath: file.localPath
    }))
  };
}

function isTextFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.includes('验证报告')) return false;
  return lower.endsWith('.json') || lower.endsWith('.txt') || lower.endsWith('.md');
}

function textScore(name: string): number {
  const lower = name.toLowerCase();
  if (lower === '聊天记录.json') return 0;
  if (lower === '聊天记录.txt') return 1;
  if (lower.endsWith('.json')) return 2;
  return 3;
}

function allowedMediaFile(file: File): boolean {
  // 不再按白名单静默丢弃视频与其它格式；只拒绝可执行类型和超大内嵌文件。
  return isSafeMediaFile(file.name) && file.size <= MEDIA_LIMITS.maxFileBytes;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`));
    reader.readAsDataURL(file);
  });
}

/** 用户用文件选择器多选「聊天记录.json / .txt + 一堆媒体文件」时使用。 */
export async function filesToImportPayload(files: File[]): Promise<ImportPayload> {
  const list = [...files];
  if (list.length === 0) throw new Error('没有选择任何文件');
  const candidates = list.filter((file) => isTextFile(file.name)).sort((a, b) => textScore(a.name) - textScore(b.name));
  const textFile = candidates[0];
  if (!textFile) {
    throw new Error('请同时选中聊天记录.json 或聊天记录.txt（媒体文件不能单独导入）');
  }
  const mediaCandidates = list
    .filter((file) => file !== textFile && allowedMediaFile(file))
    .slice(0, MEDIA_LIMITS.maxFiles);

  const mediaFiles: ImportMediaFile[] = [];
  let total = 0;
  for (const file of mediaCandidates) {
    if (total + file.size > MEDIA_LIMITS.maxTotalBytes) break;
    const dataUrl = await fileToDataUrl(file);
    total += file.size;
    mediaFiles.push({
      name: file.name,
      dataUrl,
      mime: MEDIA_EXT_MIME[file.name.split('.').pop()!.toLowerCase()],
      size: file.size,
      relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || `media/${file.name}`
    });
  }

  const folder = (textFile as File & { webkitRelativePath?: string }).webkitRelativePath?.split('/')[0];
  return {
    title: folder || textFile.name.replace(/\.[^.]+$/, '') || '微信导出会话',
    text: await textFile.text(),
    sourceType: 'chat-import',
    fileName: textFile.name,
    mediaFiles
  };
}
