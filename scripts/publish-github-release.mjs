#!/usr/bin/env node
/**
 * 把已构建好的安装包与 latest.json 发到 GitHub Releases。
 *
 * 只做「上传」这一件事：构建、签名、生成 latest.json 分别由
 * `tauri build --bundles nsis` 与 `scripts/make-latest-json.mjs` 负责。
 *
 * 用法：
 *   GITHUB_TOKEN=ghp_xxx node scripts/publish-github-release.mjs
 *   GITHUB_TOKEN=ghp_xxx node scripts/publish-github-release.mjs --tag v0.4.1 --notes "更新说明"
 *   GITHUB_TOKEN=ghp_xxx node scripts/publish-github-release.mjs --dry-run
 *
 * Token 只需要 fine-grained token 的 `Contents: Read and write` 权限，
 * 不要用带 admin 的经典 token，也不要把 token 写进任何会被提交的文件。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = '878787qq/convo-summary-assistant';
const NSIS_DIR = join(ROOT, 'apps/desktop/src-tauri/target/release/bundle/nsis');
const API = 'https://api.github.com';

function arg(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : '';
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
if (token === '' && !process.argv.includes('--dry-run')) {
  fail(
    '缺少 GITHUB_TOKEN。\n' +
      '  去 https://github.com/settings/tokens?type=beta 建一个 fine-grained token，\n' +
      '  只勾本仓库的 Contents: Read and write，然后：\n' +
      '  GITHUB_TOKEN=ghp_xxx node scripts/publish-github-release.mjs'
  );
}

const config = JSON.parse(readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'));
const version = config.version;
const tag = arg('tag', `v${version}`);
const notes = arg('notes', `Convo Insight ${version}`);
const dryRun = process.argv.includes('--dry-run');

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

const installerBytes = readFileSync(installerPath);
const installerSize = statSync(installerPath).size;
console.log(`版本：${version}（tag ${tag}）`);
console.log(`安装包：${installer}（${(installerSize / 1048576).toFixed(1)} MB）`);
console.log(`SHA256：${createHash('sha256').update(installerBytes).digest('hex')}`);

if (dryRun) {
  console.log('\n--dry-run：不发起任何请求。');
  process.exit(0);
}

const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'convo-insight-release'
};

async function api(path, init = {}) {
  const response = await fetch(`${API}${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    fail(`GitHub API ${path} 失败（${response.status}）：${typeof data === 'string' ? data : JSON.stringify(data)}`);
  }
  return data;
}

// 同一个 tag 重复发版（比如签名后重新构建）时，先删掉旧 release，避免出现两个同名。
async function findRelease() {
  const response = await fetch(`${API}/repos/${REPO}/releases/tags/${tag}`, { headers });
  if (response.status === 404) return null;
  if (!response.ok) {
    fail(`查询已有 release 失败（${response.status}）：${(await response.text()).slice(0, 300)}`);
  }
  return response.json();
}

const existing = await findRelease();
if (existing && existing.id) {
  console.log(`已存在 ${tag} 的 release，先删除后重建（id ${existing.id}）`);
  await api(`/repos/${REPO}/releases/${existing.id}`, { method: 'DELETE' });
}

const release = await api(`/repos/${REPO}/releases`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    tag_name: tag,
    name: `Convo Insight ${version}`,
    body: notes,
    draft: false,
    prerelease: false
  })
});
console.log(`✓ Release 已创建：${release.html_url}`);

async function upload(filePath, name, contentType) {
  const bytes = readFileSync(filePath);
  const url = `https://uploads.github.com/repos/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`;
  process.stdout.write(`  上传 ${name}（${(bytes.length / 1048576).toFixed(1)} MB）…`);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': contentType,
      'Content-Length': String(bytes.length)
    },
    body: bytes
  });
  const text = await response.text();
  if (!response.ok) {
    console.log(' 失败');
    fail(`上传 ${name} 失败（${response.status}）：${text.slice(0, 300)}`);
  }
  console.log(' 完成');
  return name;
}

await upload(installerPath, basename(installerPath), 'application/octet-stream');
await upload(latestPath, 'latest.json', 'application/json');

console.log('');
console.log('✓ 发布完成');
console.log(`  Release：${release.html_url}`);
console.log(`  更新清单：https://github.com/${REPO}/releases/latest/download/latest.json`);
console.log('');
console.log('接下来验证：在旧版软件里点「检查更新」，应提示发现新版本。');
