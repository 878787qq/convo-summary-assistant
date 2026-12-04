#!/usr/bin/env node
/**
 * 备份运行版 exe，并在文件名里带上「这份产物出自哪次提交」的短 SHA。
 *
 * 用法（在项目根目录）：
 *   pnpm backup:live
 *   pnpm backup:live -- --dry-run
 *   pnpm backup:live -- --exe "F:\Convo Insight\convo-summary-assistant.exe"
 *
 * 提交是怎么确定的（按可信度从高到低）：
 *   1. 反查 release-log/*.md —— 用 exe 的 SHA256 精确匹配历史发布记录，得到当时的 commit。
 *      这是唯一「确凿」的来源，因为它记的就是这个文件的指纹。
 *   2. 回退到 HEAD —— 仅当 exe 的修改时间落在 HEAD 提交时间之后 10 分钟内，
 *      才认为它是这次提交构建出来的产物，否则不猜。
 *   3. 都失败 —— 文件名用 -unknown，并在输出里说明原因。
 *      宁可承认不知道，也不要写一个错的 SHA 进去。
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2).filter((a) => a !== '--');
const valueOf = (name, fallback = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const exePath = path.resolve(valueOf('exe', 'F:\\Convo Insight\\convo-summary-assistant.exe'));
const dryRun = has('dry-run');

if (!existsSync(exePath)) {
  console.error(`找不到 exe：${exePath}`);
  process.exit(1);
}

const pad = (v) => String(v).padStart(2, '0');
const stampOf = (d) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
  `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

const exeStat = statSync(exePath);
const exeHash = createHash('sha256').update(readFileSync(exePath)).digest('hex');

function git(argsArray) {
  try {
    return execFileSync('git', argsArray, { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

/** 在 release-log 里按 exe 的 SHA256 反查当时的 commit。 */
function commitFromReleaseLog(hash) {
  const logDir = path.join(repoRoot, 'release-log');
  if (!existsSync(logDir)) return '';
  let entries;
  try {
    entries = readdirSync(logDir).filter((n) => n.endsWith('.md'));
  } catch {
    return '';
  }
  for (const name of entries) {
    const body = readFileSync(path.join(logDir, name), 'utf8');
    const shaMatch = body.match(/SHA256[：:]\s*`([0-9a-f]{64})`/i);
    if (!shaMatch || shaMatch[1].toLowerCase() !== hash) continue;
    const commitMatch = body.match(/Git 提交[：:]\s*`([0-9a-f]{7,40})`/i);
    if (commitMatch) return commitMatch[1];
  }
  return '';
}

/** exe 的 mtime 与 HEAD 提交时间足够接近时，才认 HEAD。 */
function commitFromHeadMtime(mtimeMs) {
  const head = git(['rev-parse', 'HEAD']);
  if (!head) return { commit: '', reason: '仓库读不到 HEAD' };
  const headTime = Date.parse(git(['log', '-1', '--format=%cI']));
  if (!Number.isFinite(headTime)) return { commit: '', reason: '读不到 HEAD 提交时间' };
  const TEN_MINUTES = 10 * 60 * 1000;
  if (mtimeMs < headTime - TEN_MINUTES) {
    return { commit: '', reason: `exe 比 HEAD 早 ${Math.round((headTime - mtimeMs) / 60000)} 分钟，不是这次提交的产物` };
  }
  if (mtimeMs > Date.now() + 60_000) return { commit: '', reason: 'exe 修改时间在未来，不可信' };
  return { commit: head, reason: 'exe 构建时间紧跟 HEAD，按 HEAD 归档' };
}

let commit = commitFromReleaseLog(exeHash);
let source = commit ? 'release-log 反查命中' : '';

if (!commit) {
  const guess = commitFromHeadMtime(exeStat.mtimeMs);
  if (guess.commit) {
    commit = guess.commit;
    source = guess.reason;
  } else {
    source = guess.reason;
  }
}

const shortSha = commit ? commit.slice(0, 7) : 'unknown';
const dir = path.dirname(exePath);
const baseName = path.basename(exePath);
const backupName = `${baseName}.bak-${stampOf(new Date(exeStat.mtimeMs))}-${shortSha}`;
const backupPath = path.join(dir, backupName);

console.log(`exe        ${exePath}`);
console.log(`大小       ${(exeStat.size / 1048576).toFixed(2)} MiB`);
console.log(`SHA256     ${exeHash}`);
console.log(`提交       ${commit || '(未知)'}`);
console.log(`依据       ${source}`);

// 同一份内容已经备份过就不重复堆文件
function alreadyBackedUp() {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return '';
  }
  const suffix = `-${shortSha}`;
  return names.find((n) => n.startsWith(`${baseName}.bak-`) && n.endsWith(suffix) && n !== backupName) || '';
}

const existing = alreadyBackedUp();
if (existing) {
  console.log(`跳过       已有同提交的备份：${existing}`);
  process.exit(0);
}

if (existsSync(backupPath)) {
  console.log(`跳过       目标文件已存在：${backupName}`);
  process.exit(0);
}

if (dryRun) {
  console.log(`[试运行] 将创建 ${backupPath}`);
  process.exit(0);
}

copyFileSync(exePath, backupPath);
console.log(`已备份     ${backupPath}`);
