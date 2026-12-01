/**
 * 货品清单「保存位置」的本机记忆：只存用户改过的文件夹路径，不含聊天内容或密钥。
 * 留空表示恢复默认目录，此时清除记忆，下次打开会重新读取系统默认位置。
 */
const STORAGE_KEY = 'convo-goods-print-preferences-v1';

interface GoodsPrintPreferences {
  outputDir?: string;
  /** 生成后是否顺手推送到自己的微信；只存开关，不存任何账号信息。 */
  pushToWechat?: boolean;
}

function read(): GoodsPrintPreferences {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as GoodsPrintPreferences;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function write(preferences: GoodsPrintPreferences): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // 隐私模式或空间不足时静默降级：本次会话仍可用，只是不跨启动记忆。
  }
}

/** 读取用户上次改过的保存位置；没改过返回空字符串。 */
export function loadGoodsOutputDir(): string {
  const value = read().outputDir;
  return typeof value === 'string' ? value : '';
}

/** 记住用户改过的保存位置。 */
export function saveGoodsOutputDir(dir: string): void {
  write({ ...read(), outputDir: dir });
}

/** 清空记忆，恢复使用系统默认目录。 */
export function clearGoodsOutputDir(): void {
  const preferences = read();
  delete preferences.outputDir;
  write(preferences);
}

/** 生成后是否推送到微信；默认关闭，避免用户没扫码时每次导出都弹一次失败。 */
export function loadGoodsPushToWechat(): boolean {
  return read().pushToWechat === true;
}

export function saveGoodsPushToWechat(value: boolean): void {
  write({ ...read(), pushToWechat: value });
}
