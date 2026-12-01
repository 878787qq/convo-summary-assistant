/**
 * 任务中心的持久化桥：桌面软件用 localStorage 快照 v2 作为主存，
 * 同时把同一份任务写到本机共享 tasks.json，供本地 MCP stdio server 读写。
 *
 * 两端约定相同路径（见 Rust commands/tasks.rs 与 mcp/task-store.mjs）：
 * CONVO_INSIGHT_DATA_DIR 或 %LOCALAPPDATA%/Convo Insight/tasks.json。
 * 全程只在本机文件与进程间通信，不发起任何网络请求。
 */
import { invoke } from '@tauri-apps/api/core';
import { TASK_SCHEMA_VERSION, type TaskItem } from '@convo/shared';
import { isDesktopRuntime } from './wechatExport';

export interface TaskStoreFile {
  schemaVersion: number;
  updatedAt: string;
  tasks: TaskItem[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTaskItem(value: unknown): value is TaskItem {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    (value.status === 'open' || value.status === 'done' || value.status === 'void') &&
    typeof value.project === 'string' &&
    typeof value.fingerprint === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

export function createTaskFile(tasks: TaskItem[], updatedAt = new Date().toISOString()): TaskStoreFile {
  return { schemaVersion: TASK_SCHEMA_VERSION, updatedAt, tasks };
}

/** 严格解析共享文件：坏结构一律丢弃，不让外部文件污染界面状态。 */
export function parseTaskFile(text: string): TaskItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return [];
  }
  if (!isObject(parsed) || !Array.isArray(parsed.tasks)) return [];
  return parsed.tasks.filter(isTaskItem);
}

/**
 * 双向状态对齐：按 id 合并，同一条任务取 updatedAt 较新的版本。
 * MCP 里新建/完成的任务会出现在界面；界面里勾完成的任务会回流到 MCP。
 */
export function mergeTasks(local: TaskItem[], remote: TaskItem[]): TaskItem[] {
  const byId = new Map<string, TaskItem>();
  for (const task of local) byId.set(task.id, task);
  for (const task of remote) {
    const previous = byId.get(task.id);
    if (!previous || (task.updatedAt ?? '') > (previous.updatedAt ?? '')) {
      byId.set(task.id, task);
    }
  }
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function sharedTasksPath(): Promise<string | null> {
  if (!isDesktopRuntime()) return null;
  try {
    return await invoke<string>('shared_tasks_path');
  } catch {
    return null;
  }
}

export async function readSharedTasks(): Promise<TaskItem[]> {
  if (!isDesktopRuntime()) return [];
  try {
    return parseTaskFile(await invoke<string>('read_shared_tasks'));
  } catch {
    return [];
  }
}

export async function writeSharedTasks(tasks: TaskItem[]): Promise<void> {
  if (!isDesktopRuntime()) return;
  try {
    await invoke<void>('write_shared_tasks', {
      content: JSON.stringify(createTaskFile(tasks))
    });
  } catch {
    // 共享文件不可写时，界面仍有 localStorage 副本，静默降级不阻断操作。
  }
}

/** 启动时或手动刷新时调用：合并远端改动并把一致的结果写回共享文件。 */
export async function syncSharedTasks(local: TaskItem[]): Promise<TaskItem[]> {
  const remote = await readSharedTasks();
  const merged = mergeTasks(local, remote);
  if (merged.length > 0 || remote.length > 0) {
    await writeSharedTasks(merged);
  }
  return merged;
}
