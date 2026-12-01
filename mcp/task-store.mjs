/**
 * 与 Tauri 桌面软件共享的任务文件读写（零依赖，Node 18+）。
 *
 * 路径规则必须与 apps/desktop/src-tauri/src/commands/tasks.rs 完全一致：
 *   1. 环境变量 CONVO_INSIGHT_DATA_DIR
 *   2. %LOCALAPPDATA%/Convo Insight
 *   3. %USERPROFILE%/AppData/Local/Convo Insight
 *   4. ~/.convo-insight（非 Windows 兜底）
 * 文件名固定 tasks.json。只在本机读写，不发起任何网络请求。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SCHEMA_VERSION = 1;
const APP_FOLDER = 'Convo Insight';
const TASKS_FILE = 'tasks.json';
const MAX_TASKS_BYTES = 8 * 1024 * 1024;

export function dataDir() {
  const custom = (process.env.CONVO_INSIGHT_DATA_DIR ?? '').trim();
  if (custom) return custom;
  if (process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, APP_FOLDER);
  if (process.env.USERPROFILE) {
    return path.join(process.env.USERPROFILE, 'AppData', 'Local', APP_FOLDER);
  }
  return path.join(os.homedir(), '.convo-insight');
}

export function tasksPath() {
  return path.join(dataDir(), TASKS_FILE);
}

export function emptyStore() {
  return { schemaVersion: SCHEMA_VERSION, updatedAt: '', tasks: [] };
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTaskItem(value) {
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

/** 坏文件一律当空库，避免一个损坏文件让整个 MCP server 起不来。 */
export function readStore(file = tasksPath()) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_TASKS_BYTES) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isObject(parsed) || !Array.isArray(parsed.tasks)) return emptyStore();
    return {
      schemaVersion: SCHEMA_VERSION,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      tasks: parsed.tasks.filter(isTaskItem)
    };
  } catch {
    return emptyStore();
  }
}

/** 写相邻 .tmp 后原子替换；Windows 上 rename 不可覆盖时删除目标再试。 */
export function writeStore(store, file = tasksPath()) {
  const payload = JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    updatedAt: typeof store.updatedAt === 'string' ? store.updatedAt : '',
    tasks: (store.tasks ?? []).filter(isTaskItem)
  });
  if (Buffer.byteLength(payload, 'utf8') > MAX_TASKS_BYTES) {
    throw new Error('任务数据超过 8 MB 上限');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, payload, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      fs.renameSync(tmp, file);
    } else {
      throw error;
    }
  }
}

/** 桌面软件与 MCP 的双向状态对齐：按 id 合并，取 updatedAt 较新的版本。 */
export function mergeTasks(local, remote) {
  const byId = new Map();
  for (const task of local) byId.set(task.id, task);
  for (const task of remote) {
    const previous = byId.get(task.id);
    if (!previous || (task.updatedAt ?? '') > (previous.updatedAt ?? '')) {
      byId.set(task.id, task);
    }
  }
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
