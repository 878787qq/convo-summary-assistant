#!/usr/bin/env node
/**
 * 一键发布：建 Release → 传安装包与 latest.json → 自动校验能否下载。
 *
 * 只做「上传 + 校验」，构建/签名/latest.json 生成分别由
 * `tauri build --bundles nsis` 与 `scripts/make-latest-json.mjs` 负责。
 *
 * 用法（三种取 token 的方式，任选）：
 *   node scripts/publish-github-release.mjs                        # 读 %USERPROFILE%\.tauri\github-token
 *   GITHUB_TOKEN=github_pat_xxx node scripts/publish-github-release.mjs
 *   node scripts/publish-github-release.mjs --token github_pat_xxx
 *
 * 常用参数：
 *   --tag v0.4.0      指定 tag（默认取 tauri.conf.json 的版本，加 v 前缀）
 *   --notes "..."     更新说明
 *   --dry-run         只校验产物，不发请求
 *   --skip-verify     跳过上传后的下载校验
 *
 * 本机注意：GitHub 必须走代理，而 Node 24 的 fetch 默认不读 HTTP_PROXY，
 * 脚本会自动带 NODE_USE_ENV_PROXY=1 重新拉起自己，无需手动设置。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// 0. 代理自举：Node 的 fetch 不自动读 HTTP_PROXY，带开关重启一次
// ---------------------------------------------------------------------------
const SELF = fileURLToPath(import.meta.url);
const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '';
if (proxyUrl && !process.env.NODE_USE_ENV_PROXY && !process.env.CONVO_PROXY_BOOTSTRAPPED) {
  const child = spawnSync(process.execPath, ['--no-warnings', SELF, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, NODE_USE_ENV_PROXY: '1', CONVO_PROXY_BOOTSTRAPPED: '1' }
  });
  process.exit(child.status ?? 1);
}

const ROOT = resolve(dirname(SELF), '..');
const REPO = '878787qq/convo-summary-assistant';
const NSIS_DIR = join(ROOT, 'apps/desktop/src-tauri/target/release/bundle/nsis');
const API = 'https://api.github.com';
const SITE = `https://github.com/${REPO}`;

const TOKEN_FILE = process.env.GITHUB_TOKEN_FILE || join(homedir(), '.tauri', 'github-token');

// ---------------------------------------------------------------------------
// 1. 参数与 token
// ---------------------------------------------------------------------------
function arg(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : '';
}

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

function step(n, text) {
  console.log(`\n[${n}] ${text}`);
}

const dryRun = process.argv.includes('--dry-run');
const skipVerify = process.argv.includes('--skip-verify');

function readToken() {
  const fromArg = arg('token');
  if (fromArg) return fromArg.trim();
  const fromEnv = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  if (existsSync(TOKEN_FILE)) {
    const fromFile = readFileSync(TOKEN_FILE, 'utf8').trim();
    if (fromFile) return fromFile;
  }
  return '';
}

const token = readToken();

// ---------------------------------------------------------------------------
// 2. 本地产物自检
// ---------------------------------------------------------------------------
step(1, '检查本地产物');
const config = JSON.parse(readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'));
const version = config.version;
const tag = arg('tag', `v${version}`);
const notes = arg('notes', `Convo Insight ${version}`);

if (!existsSync(NSIS_DIR)) fail(`找不到产物目录：${NSIS_DIR}`);

const installers = readdirSync(NSIS_DIR).filter(
  (name) => name.endsWith('.exe') && name.includes(version)
);
if (installers.length === 0) fail(`没有 ${version} 的安装包，先跑 tauri build --bundles nsis`);
const installer = installers.sort()[0];
const installerPath = join(NSIS_DIR, installer);

const latestPath = join(NSIS_DIR, 'latest.json');
if (!existsSync(latestPath)) fail('缺少 latest.json，先跑 node scripts/make-latest-json.mjs');

const payload = JSON.parse(readFileSync(latestPath, 'utf8'));
if (payload.version !== version) {
  fail(`latest.json 里的版本（${payload.version}）与 tauri.conf.json（${version}）不一致`);
}
if (!existsSync(`${installerPath}.sig`)) {
  fail('安装包没有 .sig 签名，客户端会拒绝安装。带 TAURI_SIGNING_PRIVATE_KEY 重新构建。');
}
const signature = (payload.platforms?.['windows-x86_64']?.signature || '').trim();
if (signature === '') fail('latest.json 里没有 windows-x86_64.signature 字段');

const installerBytes = readFileSync(installerPath);
const installerSize = statSync(installerPath).size;
const sha256 = createHash('sha256').update(installerBytes).digest('hex');
console.log(`    版本：${version}（tag ${tag}）`);
console.log(`    安装包：${installer}（${(installerSize / 1048576).toFixed(1)} MB）`);
console.log(`    SHA256：${sha256}`);
console.log(`    签名：${signature.slice(0, 24)}…（${signature.length} 字符）`);
if (proxyUrl) console.log(`    代理：${proxyUrl}`);

if (dryRun) {
  console.log('\n--dry-run：只做自检，没有发起任何请求。');
  console.log(`    若正式运行，token 来源：${token ? '已找到' : `未配置（会提示放到 ${TOKEN_FILE}）`}`);
  process.exit(0);
}

if (!token) {
  fail(
    '找不到 GitHub token。三种给法，任选一种：\n' +
      `  1) 把 token 存进 ${TOKEN_FILE}（只写一行，别放仓库里）\n` +
      '  2) 命令行前缀：GITHUB_TOKEN=github_pat_xxx node scripts/publish-github-release.mjs\n' +
      '  3) 参数：node scripts/publish-github-release.mjs --token github_pat_xxx\n\n' +
      '建 token：https://github.com/settings/tokens?type=beta\n' +
      '  仅选本仓库 + Permissions → Contents: Read and write'
  );
}

// ---------------------------------------------------------------------------
// 3. 创建/重建 Release
// ---------------------------------------------------------------------------
const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'convo-insight-release'
};

async function api(path, init = {}) {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers || {}) }
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    const detail = typeof data === 'string' ? data : JSON.stringify(data);
    if (response.status === 401) fail(`token 无效或已过期（401）：${detail.slice(0, 200)}`);
    if (response.status === 403) {
      fail(`权限不足（403）：token 需要本仓库的 Contents: Read and write\n${detail.slice(0, 200)}`);
    }
    if (response.status === 404) fail(`仓库不可见或 token 无权限（404）：${path}`);
    fail(`GitHub API ${path} 失败（${response.status}）：${detail.slice(0, 300)}`);
  }
  return data;
}

step(2, '查询已有 Release');
{
  const response = await fetch(`${API}/repos/${REPO}/releases/tags/${tag}`, { headers });
  if (response.status === 404) {
    console.log(`    ${tag} 尚无 Release，将新建`);
  } else if (!response.ok) {
    if (response.status === 401) fail('token 无效或已过期（401），去 GitHub 重新生成一个');
    if (response.status === 403) fail('token 权限不足（403），需要本仓库的 Contents: Read and write');
    fail(`查询失败（${response.status}）：${(await response.text()).slice(0, 300)}`);
  } else {
    const existing = await response.json();
    console.log(`    已有 Release（id ${existing.id}），删除后重建，保证资产唯一`);
    await api(`/repos/${REPO}/releases/${existing.id}`, { method: 'DELETE' });
  }
}

step(3, '创建 Release');
const release = await api(`/repos/${REPO}/releases`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    tag_name: tag,
    name: `Convo Insight ${version}`,
    body: notes,
    draft: false,
    prerelease: false,
    make_latest: 'true'
  })
});
console.log(`    ✓ ${release.html_url}`);

// ---------------------------------------------------------------------------
// 4. 上传资产
// ---------------------------------------------------------------------------
step(4, '上传资产');

async function listAssets() {
  return api(`/repos/${REPO}/releases/${release.id}/assets`);
}

async function upload(filePath, name, contentType) {
  const bytes = readFileSync(filePath);
  const url = `https://uploads.github.com/repos/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`;
  process.stdout.write(`    ${name}（${(bytes.length / 1048576).toFixed(1)} MB）…`);
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': contentType, 'Content-Length': String(bytes.length) },
    body: bytes
  });
  const text = await response.text();
  if (!response.ok) {
    console.log(' 失败');
    fail(`上传 ${name} 失败（${response.status}）：${text.slice(0, 300)}`);
  }
  console.log(' 完成');
  return JSON.parse(text);
}

async function removeAsset(name) {
  const assets = await listAssets();
  const hit = assets.find((item) => item.name === name);
  if (!hit) return false;
  await api(`/repos/${REPO}/releases/assets/${hit.id}`, { method: 'DELETE' });
  return true;
}

await upload(installerPath, basename(installerPath), 'application/octet-stream');
await upload(latestPath, 'latest.json', 'application/json');

console.log('');
console.log(`✓ 发布完成：${release.html_url}`);
console.log(`  更新清单：${SITE}/releases/latest/download/latest.json`);

if (skipVerify) process.exit(0);

// ---------------------------------------------------------------------------
// 5. 上传后校验：清单可达 + 安装包可下（含空格→点号的自动修复）
// ---------------------------------------------------------------------------
step(5, '校验能否匿名下载');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function fetchLatestJson() {
  const url = `${SITE}/releases/latest/download/latest.json?cb=${Date.now()}`;
  const response = await fetch(url, { headers: { 'User-Agent': 'convo-insight-release' } });
  if (!response.ok) return { ok: false, status: `HTTP ${response.status}` };
  const text = await response.text();
  try {
    return { ok: true, json: JSON.parse(text) };
  } catch {
    return { ok: false, status: `不是合法 JSON：${text.slice(0, 120)}` };
  }
}

// releases/latest 指向有延迟，最多等 30 秒
let latest = { ok: false, status: '未就绪' };
for (let attempt = 0; attempt < 6; attempt += 1) {
  latest = await fetchLatestJson();
  if (latest.ok && latest.json.version === version) break;
  if (attempt < 5) await sleep(5000);
}

if (!latest.ok) {
  fail(
    `拉不到 latest.json（${latest.status}）。\n` +
      '  常见原因：Release 被标成 pre-release 或 draft（releases/latest 会跳过），\n' +
      `  或 CDN 还没刷新，稍等 1~2 分钟后重跑本脚本。\n  地址：${SITE}/releases/latest`
  );
}
if (latest.json.version !== version) {
  fail(`latest.json 的版本是 ${latest.json.version}，不是 ${version}，检查资产是否传对`);
}
console.log(`    ✓ latest.json 可匿名下载，version = ${latest.json.version}`);

// 用 Range 请求探真实体积，避免把 69MB 拉下来
async function probe(url) {
  const response = await fetch(url, {
    headers: { Range: 'bytes=0-0', 'User-Agent': 'convo-insight-release' },
    redirect: 'follow'
  });
  const range = response.headers.get('content-range') || '';
  const size = Number(range.split('/')[1] || response.headers.get('content-length') || 0);
  return { status: response.status, size };
}

const declared = latest.json.platforms['windows-x86_64'].url;
let probed = await probe(declared);

if (!(probed.status === 206 || probed.status === 200) || probed.size !== installerSize) {
  // GitHub 会把资产名里的空格换成点号，导致 latest.json 的 %20 地址 404
  const dotted = declared.replace(/%20/g, '.');
  if (dotted !== declared) {
    const retry = await probe(dotted);
    if ((retry.status === 206 || retry.status === 200) && retry.size === installerSize) {
      console.log('    ! 安装包地址里的空格被 GitHub 换成了点号，自动修正 latest.json 并重传');
      latest.json.platforms['windows-x86_64'].url = dotted;
      writeFileSync(latestPath, `${JSON.stringify(latest.json, null, 2)}\n`);
      await removeAsset('latest.json');
      await upload(latestPath, 'latest.json', 'application/json');
      probed = retry;
    }
  }
}

if (!(probed.status === 206 || probed.status === 200)) {
  fail(
    `安装包地址打不开（HTTP ${probed.status}）：\n  ${latest.json.platforms['windows-x86_64'].url}\n` +
      '  检查 Release 里是否有该 .exe，资产名必须与 latest.json 的 url 完全对应。'
  );
}
if (probed.size !== installerSize) {
  fail(
    `安装包体积不符：远端 ${probed.size} 字节，本地 ${installerSize} 字节。\n` +
      '  说明传上去的是别的包，删掉该资产后重跑本脚本。'
  );
}
console.log(`    ✓ 安装包可下载，${(probed.size / 1048576).toFixed(1)} MB 与本地一致`);

// ---------------------------------------------------------------------------
// 6. 收尾
// ---------------------------------------------------------------------------
console.log('');
console.log('✓ 全部完成，自动更新链路可用');
console.log(`  SHA256：${sha256}`);
console.log('  下一步：在装过旧版的机器上点「检查更新」');
console.log('        应依次出现：发现新版本 → 下载 → 验签 → 重启');
console.log('        （0.3.0 用户需先手动装一次 0.4.0，0.3.0 没有更新器）');
process.exit(0);
