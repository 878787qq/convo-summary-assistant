#!/usr/bin/env node
/**
 * 生成 GitHub Releases 用的 latest.json。
 *
 * Tauri 更新器只认这一个文件：它读 version 判断要不要更新，读 platforms 里的
 * url 去下载安装包，读 signature 用内置公钥验签。
 *
 * 用法：
 *   node scripts/make-latest-json.mjs
 *   node scripts/make-latest-json.mjs --notes "本次更新了 xxx"
 *   node scripts/make-latest-json.mjs --tag v0.4.0        # 指定 release 标签，默认 v<version>
 *   node scripts/make-latest-json.mjs --check             # 只校验产物，不写文件
 *
 * 产物：
 *   apps/desktop/src-tauri/target/release/bundle/nsis/latest.json
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = '878787qq/convo-summary-assistant';
const TAURI_DIR = join(ROOT, 'apps/desktop/src-tauri');
const NSIS_DIR = join(TAURI_DIR, 'target/release/bundle/nsis');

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

const config = JSON.parse(readFileSync(join(TAURI_DIR, 'tauri.conf.json'), 'utf8'));
const version = config.version;
if (!/^\d+\.\d+\.\d+/.test(version)) fail(`tauri.conf.json 里的版本号不合法：${version}`);

const tag = arg('tag', `v${version}`);
const notes = arg('notes', `Convo Insight ${version}`);

if (!existsSync(NSIS_DIR)) {
  fail(`找不到 NSIS 产物目录：${NSIS_DIR}\n  先跑：cd apps/desktop && npx tauri build --bundles nsis`);
}

// 只认当前版本号的安装包，避免目录里留着旧版本被误当成本次产物。
const installers = readdirSync(NSIS_DIR).filter(
  (name) => name.endsWith('.exe') && name.includes(version)
);
if (installers.length === 0) {
  fail(`NSIS 目录里没有 ${version} 的安装包（${NSIS_DIR}）`);
}
if (installers.length > 1) {
  console.warn(`⚠ 找到多个 ${version} 安装包，取第一个：${installers.join(', ')}`);
}

const installer = installers.sort()[0];
const installerPath = join(NSIS_DIR, installer);
const sigPath = `${installerPath}.sig`;

if (!existsSync(sigPath)) {
  fail(
    `缺少签名文件：${basename(sigPath)}\n` +
      '  签名需要设置 TAURI_SIGNING_PRIVATE_KEY（私钥路径或内容）后重新构建，\n' +
      '  没有签名的更新包客户端会拒绝安装。'
  );
}

const signature = readFileSync(sigPath, 'utf8').trim();
if (signature === '') fail('签名文件是空的，重新构建一次');

const bytes = readFileSync(installerPath);
const sha256 = createHash('sha256').update(bytes).digest('hex');

// GitHub 会把上传资产名里的空格替换成点号（0.4.0 实测：Convo Insight_… → Convo.Insight_…），
// 所以地址必须用点号版本；写成 %20 反而 404。publish 脚本另有双向兜底。
const assetName = installer.replace(/ /g, '.');
const url = `https://github.com/${REPO}/releases/download/${tag}/${encodeURIComponent(assetName)}`;

const payload = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': { signature, url }
  }
};

const outPath = join(NSIS_DIR, 'latest.json');

if (process.argv.includes('--check')) {
  console.log('✓ 产物齐全');
  console.log(`  安装包：${installer}（${bytes.length.toLocaleString()} 字节）`);
  console.log(`  SHA256：${sha256}`);
  console.log(`  签名：${signature.slice(0, 48)}…（${signature.length} 字符）`);
  console.log(`  下载地址：${url}`);
  process.exit(0);
}

writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

console.log('✓ 已生成 latest.json');
console.log(`  版本：${version}（tag ${tag}）`);
console.log(`  安装包：${installer}`);
console.log(`  大小：${bytes.length.toLocaleString()} 字节`);
console.log(`  SHA256：${sha256}`);
console.log(`  输出：${outPath}`);
console.log('');
console.log('接下来（两种方式二选一）：');
console.log(`  A. 网页上传：https://github.com/${REPO}/releases/new?tag=${tag}`);
console.log(`     资产选：${installer} 和 latest.json`);
console.log('  B. 命令行：设置 GITHUB_TOKEN 后跑 docs/RELEASE_GITHUB.md 里的 gh release 命令');
