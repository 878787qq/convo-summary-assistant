/**
 * agent 抓取窗口里的「分类」偏好。
 *
 * 软件先按「群聊 / 好友」自动分组，用户可以改名、新建分类、把任意会话移到别的分类；
 * 结果只存本机 localStorage（会话 ID → 分类名），不写进会话正文、不上传。
 */
import type { ChatInfo } from './wechatExport';

const STORAGE_KEY = 'convo-wechat-fetch-categories-v1';

export interface FetchCategoryPrefs {
  /** 分类名，按显示顺序；默认包含「群聊」「好友」。 */
  categories: string[];
  /** 自动归类的两个默认分类名（可被改名）。 */
  defaults: { group: string; private: string };
  /** 会话 ID → 分类名；没有覆盖时按群聊/好友自动归类。 */
  overrides: Record<string, string>;
}

export function defaultPrefs(): FetchCategoryPrefs {
  return { categories: ['群聊', '好友'], defaults: { group: '群聊', private: '好友' }, overrides: {} };
}

function sanitize(raw: unknown): FetchCategoryPrefs {
  if (!raw || typeof raw !== 'object') return defaultPrefs();
  const value = raw as { categories?: unknown; defaults?: unknown; overrides?: unknown };
  const fallback = defaultPrefs();
  const defaultsRaw = (value.defaults ?? {}) as { group?: unknown; private?: unknown };
  const group = typeof defaultsRaw.group === 'string' && defaultsRaw.group.trim() ? defaultsRaw.group.trim() : '群聊';
  const privateName =
    typeof defaultsRaw.private === 'string' && defaultsRaw.private.trim() ? defaultsRaw.private.trim() : '好友';
  const categories = Array.isArray(value.categories)
    ? value.categories
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 24)
    : [...fallback.categories];
  for (const name of [group, privateName]) {
    if (!categories.includes(name)) categories.push(name);
  }
  const overrides: Record<string, string> = {};
  if (value.overrides && typeof value.overrides === 'object') {
    for (const [key, name] of Object.entries(value.overrides as Record<string, unknown>)) {
      if (typeof name === 'string' && name.trim() && categories.includes(name.trim())) {
        overrides[key] = name.trim();
      }
    }
  }
  return { categories: [...new Set(categories)], defaults: { group, private: privateName }, overrides };
}

export function loadFetchCategories(): FetchCategoryPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultPrefs();
    return sanitize(JSON.parse(raw));
  } catch {
    return defaultPrefs();
  }
}

export function saveFetchCategories(prefs: FetchCategoryPrefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* 存储不可用时只影响下次记忆，不影响本次抓取 */
  }
}

/** 一个会话属于哪个分类：用户指定的优先，否则按群聊/好友自动归类。 */
export function categoryOf(chat: Pick<ChatInfo, 'username' | 'type'>, prefs: FetchCategoryPrefs): string {
  const override = prefs.overrides[chat.username];
  if (override && prefs.categories.includes(override)) return override;
  return chat.type === 'group' ? prefs.defaults.group : prefs.defaults.private;
}

/** 按分类分组；空分类也会返回，方便用户先建分类再归类。 */
export function groupChats(
  chats: ChatInfo[],
  prefs: FetchCategoryPrefs
): Array<{ name: string; chats: ChatInfo[] }> {
  const buckets = new Map<string, ChatInfo[]>(prefs.categories.map((name) => [name, []]));
  for (const chat of chats) {
    const name = categoryOf(chat, prefs);
    const bucket = buckets.get(name) ?? [];
    bucket.push(chat);
    buckets.set(name, bucket);
  }
  return [...buckets.entries()].map(([name, items]) => ({ name, chats: items }));
}

/** 新建分类：重名直接返回原对象，避免出现两个同名分类。 */
export function addCategory(prefs: FetchCategoryPrefs, name: string): FetchCategoryPrefs {
  const trimmed = name.trim().slice(0, 12);
  if (!trimmed || prefs.categories.includes(trimmed)) return prefs;
  return { ...prefs, categories: [...prefs.categories, trimmed] };
}

/** 重命名分类：会话的覆盖值与自动归类的默认名一起更新。 */
export function renameCategory(prefs: FetchCategoryPrefs, from: string, to: string): FetchCategoryPrefs {
  const trimmed = to.trim().slice(0, 12);
  if (!trimmed || trimmed === from || prefs.categories.includes(trimmed)) return prefs;
  const categories = prefs.categories.map((name) => (name === from ? trimmed : name));
  const overrides: Record<string, string> = {};
  for (const [key, value] of Object.entries(prefs.overrides)) {
    overrides[key] = value === from ? trimmed : value;
  }
  const defaults = {
    group: prefs.defaults.group === from ? trimmed : prefs.defaults.group,
    private: prefs.defaults.private === from ? trimmed : prefs.defaults.private
  };
  return { categories, defaults, overrides };
}

/** 删除分类：里面的会话回到自动归类；默认分类不允许删除。 */
export function removeCategory(prefs: FetchCategoryPrefs, name: string): FetchCategoryPrefs {
  if (name === prefs.defaults.group || name === prefs.defaults.private) return prefs;
  const categories = prefs.categories.filter((item) => item !== name);
  if (categories.length === 0) return prefs;
  const overrides: Record<string, string> = {};
  for (const [key, value] of Object.entries(prefs.overrides)) {
    if (value !== name) overrides[key] = value;
  }
  return { ...prefs, categories, overrides };
}

/** 把某个会话移到指定分类。 */
export function assignChat(prefs: FetchCategoryPrefs, username: string, category: string): FetchCategoryPrefs {
  if (!prefs.categories.includes(category)) return prefs;
  return { ...prefs, overrides: { ...prefs.overrides, [username]: category } };
}
