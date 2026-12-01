/**
 * 本机媒体库：会话记录只保存附件元数据，文件本体以 dataUrl 存在 IndexedDB。
 *
 * 为什么不放进 ConversationRecord / localStorage：
 *  - localStorage 通常只有 5~10 MB，一张图片就会把整个工作台数据写满；
 *  - 会话记录会进入备份、同步包与 RAG 索引，媒体二进制不应混进这些文本通道。
 * IndexedDB 不可用（例如单元测试 / 受限 WebView）时降级为进程内内存存储，
 * 此时刷新页面后媒体不可用，界面会如实标注而不是显示坏图。
 */
import { posterAssetId, type MediaAttachment } from '@convo/shared';

const DB_NAME = 'convo-insight-media';
const DB_VERSION = 1;
const STORE = 'assets';

export interface MediaAsset {
  id: string;
  dataUrl: string;
  mime: string;
  size: number;
  createdAt: string;
}

const memoryFallback = new Map<string, MediaAsset>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function indexedDbAvailable(): boolean {
  return typeof globalThis !== 'undefined' && typeof globalThis.indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase | null> {
  if (!indexedDbAvailable()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function tx<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, finish: (value: T) => void, fail: (error: unknown) => void) => void
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        if (!db) {
          reject(new Error('media-store-unavailable'));
          return;
        }
        const transaction = db.transaction(STORE, mode);
        const store = transaction.objectStore(STORE);
        let settled = false;
        const finish = (value: T) => {
          if (!settled) {
            settled = true;
            resolve(value);
          }
        };
        const fail = (error: unknown) => {
          if (!settled) {
            settled = true;
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
        transaction.oncomplete = () => finish(undefined as T);
        transaction.onerror = () => fail(transaction.error);
        transaction.onabort = () => fail(transaction.error);
        run(store, finish, fail);
      })
  );
}

export function mediaStoreAvailable(): boolean {
  return indexedDbAvailable();
}

export async function putMediaAssets(assets: MediaAsset[]): Promise<void> {
  if (assets.length === 0) return;
  assets.forEach((asset) => memoryFallback.set(asset.id, asset));
  if (!indexedDbAvailable()) return;
  await tx<void>('readwrite', (store) => {
    assets.forEach((asset) => store.put(asset));
  });
}

export async function getMediaAsset(id: string): Promise<string | undefined> {
  if (!indexedDbAvailable()) return memoryFallback.get(id)?.dataUrl;
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      openDb().then((db) => {
        if (!db) return resolve(memoryFallback.get(id)?.dataUrl);
        const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
        request.onsuccess = () => {
          const asset = request.result as MediaAsset | undefined;
          resolve(asset?.dataUrl ?? memoryFallback.get(id)?.dataUrl);
        };
        request.onerror = () => reject(request.error);
      }, reject);
    });
  } catch {
    return memoryFallback.get(id)?.dataUrl;
  }
}

/** 批量读取，返回 id → dataUrl；失败时返回已成功读取的部分，不抛错中断界面。 */
export async function getMediaAssets(ids: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids)];
  const result: Record<string, string> = {};
  await Promise.all(
    unique.map(async (id) => {
      const dataUrl = await getMediaAsset(id);
      if (dataUrl) result[id] = dataUrl;
    })
  );
  return result;
}

export async function deleteMediaAssets(ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  unique.forEach((id) => memoryFallback.delete(id));
  if (!indexedDbAvailable() || unique.length === 0) return;
  await tx<void>('readwrite', (store) => unique.forEach((id) => store.delete(id)));
}

/** 删除某条会话的所有附件（assetId 以 `<recordId>/` 开头）。 */
export async function deleteRecordMedia(recordId: string): Promise<void> {
  const prefix = `${recordId}/`;
  const ids = [...memoryFallback.keys()].filter((id) => id.startsWith(prefix));
  memoryFallback.forEach((_, id) => {
    if (id.startsWith(prefix)) memoryFallback.delete(id);
  });
  if (!indexedDbAvailable()) return;
  try {
    const all = await new Promise<string[]>((resolve, reject) => {
      openDb().then((db) => {
        if (!db) return resolve([]);
        const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys();
        request.onsuccess = () => resolve(request.result.map(String));
        request.onerror = () => reject(request.error);
      }, reject);
    });
    await deleteMediaAssets([...new Set([...ids, ...all.filter((id) => id.startsWith(prefix))])]);
  } catch {
    // 清理失败只影响磁盘占用，不影响会话删除；下一次启动仍可再次清理。
  }
}

export async function clearMediaAssets(): Promise<void> {
  memoryFallback.clear();
  if (!indexedDbAvailable()) return;
  await tx<void>('readwrite', (store) => store.clear());
}

export function attachmentAssetId(recordId: string, fileName: string): string {
  return `${recordId}/${fileName}`;
}

/** 从记录里抽出需要在界面上读取的附件 id（含视频首帧封面的派生 id）。 */
export function collectAssetIds(recordId: string, attachments: MediaAttachment[]): string[] {
  void recordId;
  const ids: string[] = [];
  for (const item of attachments) {
    if (item.posterPath && item.id) ids.push(posterAssetId(item.id));
    if (item.hasAsset && item.id) ids.push(item.id);
  }
  return ids;
}
