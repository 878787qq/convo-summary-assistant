/**
 * 文件信箱：微信消息与外部执行器之间的落盘中转。
 *
 * 为什么用文件而不是管道：外部执行器（WorkBuddy 的定时任务）没有常驻进程，
 * 每次被唤醒都是一个全新的会话，拿不到桥接层的 stdin。文件是唯一两边都能碰的介质，
 * 而且断电、重启、执行器崩溃都不会把消息弄丢。
 *
 * 目录结构（默认 <stateDir>/../mailbox）：
 *
 *   config.json            { enabled, ownerPeerId }
 *   inbox/*.json           桥接层写入，等执行器认领
 *   inbox/processed/       执行器处理完移到这里（文件名即幂等键）
 *   outbox/*.json          执行器写入，等桥接层发出
 *   outbox/files/          长回答正文（.txt），由 outbox 条目的 file 字段引用
 *   files/inbound/         用户发来的图片、文件，落盘后的真身（inbox 条目用 files 引用）
 *   outbox/sent/           发送成功后的归档
 *   outbox/failed/         发送失败后的归档，附带 error 字段
 */

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const pad2 = (value) => String(value).padStart(2, '0');

/** 本地时间戳 `YYYYMMDDTHHMMSS`：按文件名排序即按时间排序。 */
export function stampOf(date = new Date()) {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  );
}

/**
 * 文件名里只留安全字符。
 *
 * 微信的 messageId 可能带 `/`、`:`、空格，直接拼进路径会写出子目录，
 * 或者在某些字符上直接抛 EINVAL。
 */
export function safeSegment(value, fallback = 'msg') {
  const cleaned = String(value ?? '')
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return (cleaned === '' ? fallback : cleaned).slice(0, 48);
}

/** 收件文件名：时间在前保证按名排序就是按到达顺序。 */
export function inboxFileName({ receivedAt, messageId }) {
  const time = Number.isFinite(receivedAt) && receivedAt > 0 ? new Date(receivedAt) : new Date();
  return `${stampOf(time)}-${safeSegment(messageId)}.json`;
}

/**
 * 校验执行器写回来的条目。
 *
 * 格式不对宁可丢弃也不发：一条坏数据发到微信里，用户看到的是乱码，
 * 而且会白白吃掉一个回复窗口的额度。
 */
export function normalizeOutboxEntry(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  const file = typeof raw.file === 'string' ? raw.file.trim() : '';
  if (text === '' && file === '') return null;
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    peerId: typeof raw.peerId === 'string' ? raw.peerId.trim() : '',
    text,
    file,
    caption: typeof raw.caption === 'string' ? raw.caption.trim() : ''
  };
}

/**
 * 配额用完、窗口过期、还没登录，这类错误用户回一句或扫一次码就能继续。
 *
 * 归档成 failed 就再也发不出去了，所以必须和「文件不存在」「格式错误」区分开。
 * 「还没有登录」尤其不能当终态：桥接进程启动时可能还没读回账号，或者用户正要扫码，
 * 归档掉等于把这条通知直接丢了。
 */
export function isRetryableSendError(error) {
  const text = error instanceof Error ? error.message : String(error ?? '');
  return /回复窗口|已经用完|会话已过期|stale|token|还没有登录|未登录|请先扫码/i.test(text);
}

const exists = async (path) => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

export class Mailbox {
  constructor({ dir, log = () => {} }) {
    this.dir = dir;
    this.log = log;
    this.configPath = join(dir, 'config.json');
    this.inboxDir = join(dir, 'inbox');
    this.processedDir = join(this.inboxDir, 'processed');
    this.outboxDir = join(dir, 'outbox');
    this.filesDir = join(this.outboxDir, 'files');
    // 入站附件单独放：出站的是执行器写的，入站的是桥接层从微信下载的，
    // 混在一起归档时容易把用户发来的图当成本次要发出去的东西。
    this.inboundFilesDir = join(dir, 'files', 'inbound');
    this.sentDir = join(this.outboxDir, 'sent');
    this.failedDir = join(this.outboxDir, 'failed');
  }

  async ensure() {
    for (const dir of [
      this.inboxDir,
      this.processedDir,
      this.outboxDir,
      this.filesDir,
      this.inboundFilesDir,
      this.sentDir,
      this.failedDir
    ]) {
      await mkdir(dir, { recursive: true });
    }
    return this.readConfig();
  }

  async readConfig() {
    try {
      const raw = JSON.parse(await readFile(this.configPath, 'utf8'));
      return {
        enabled: raw?.enabled === true,
        ownerPeerId: typeof raw?.ownerPeerId === 'string' ? raw.ownerPeerId : ''
      };
    } catch {
      return { enabled: false, ownerPeerId: '' };
    }
  }

  async writeConfig(patch) {
    const next = { ...(await this.readConfig()), ...patch };
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.configPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    return next;
  }

  /**
   * 落一封信。
   *
   * 先写 `.tmp` 再改名：执行器可能正好在列表里扫到这个文件，读到半截 JSON
   * 会被判成坏数据。改名是原子的，扫到的永远是完整文件。
   */
  async saveInbound(entry, fileName) {
    const path = join(this.inboxDir, fileName);
    // 同名已存在说明这条消息投递过（微信长轮询可能重复给），直接当已处理。
    if (await exists(path)) return { written: false, path };
    const temp = `${path}.tmp`;
    await mkdir(this.inboxDir, { recursive: true });
    await writeFile(temp, `${JSON.stringify(entry, null, 2)}\n`, 'utf8');
    await rename(temp, path);
    return { written: true, path };
  }

  /** 待处理条数：只数 outbox 顶层的 .json，子目录不算。 */
  async countPending() {
    try {
      const names = await readdir(this.outboxDir);
      return names.filter((name) => name.toLowerCase().endsWith('.json')).length;
    } catch {
      return 0;
    }
  }

  /** 移到 sent/ 或 failed/；同名已存在时加时间戳，避免覆盖上一次的记录。 */
  async archive(path, dir) {
    await mkdir(dir, { recursive: true });
    const name = basename(path);
    let target = join(dir, name);
    if (await exists(target)) {
      target = join(dir, `${name.replace(/\.json$/i, '')}-${Date.now()}.json`);
    }
    await rename(path, target);
    return target;
  }

  /** 失败归档要把原因留在文件里，否则过两天没人知道当时为什么没发出去。 */
  async archiveFailed(path, reason) {
    let payload = {};
    try {
      payload = JSON.parse(await readFile(path, 'utf8'));
    } catch {
      payload = { unreadable: true };
    }
    const target = await this.archive(path, this.failedDir);
    await writeFile(`${target}.error.txt`, `${reason}\n`, 'utf8');
    return target;
  }
}

/**
 * 轮询回件目录并逐条发出。
 *
 * 单飞 + 串行：两条并发发送会抢同一个回复窗口的额度，账就记乱了。
 * 一条失败不影响后面的，但配额类失败要整体停一会儿——继续试只会连吃十个拒绝。
 */
export function startOutboxWatcher({
  mailbox,
  send,
  log = () => {},
  intervalMs = 2000,
  batch = 5,
  retryDelayMs = 30000
}) {
  let busy = false;
  let pausedUntil = 0;

  const tick = async () => {
    if (busy || Date.now() < pausedUntil) return;
    busy = true;
    try {
      const names = (await readdir(mailbox.outboxDir))
        .filter((name) => name.toLowerCase().endsWith('.json'))
        .sort();
      for (const name of names.slice(0, batch)) {
        const path = join(mailbox.outboxDir, name);
        let raw;
        try {
          raw = JSON.parse(await readFile(path, 'utf8'));
        } catch {
          // 多半是执行器还在写，下一轮再看；连续读不动会一直留在这儿，不会误发。
          continue;
        }
        const entry = normalizeOutboxEntry(raw);
        if (entry === null) {
          await mailbox.archiveFailed(path, '回件格式不对：text 与 file 都是空的');
          log(`丢弃格式不对的回件：${name}`);
          continue;
        }
        try {
          await send(entry);
          await mailbox.archive(path, mailbox.sentDir);
          log(`已发出：${name}`);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          if (isRetryableSendError(error)) {
            pausedUntil = Date.now() + retryDelayMs;
            log(`发件暂缓（等回复窗口重开）：${reason}`);
            break;
          }
          await mailbox.archiveFailed(path, reason);
          log(`发件失败：${name} — ${reason}`);
        }
      }
    } catch (error) {
      log(`扫描回件出错：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  void tick();

  return {
    tick,
    stop() {
      clearInterval(timer);
    }
  };
}
