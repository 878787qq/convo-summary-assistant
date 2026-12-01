import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(root, 'apps/desktop/src-tauri/tauri.conf.json');
const config = JSON.parse(await readFile(configPath, 'utf8'));
const version = config.version;
const productName = config.productName || 'Desktop';
const bundleRoot = path.join(root, 'apps/desktop/src-tauri/target/release/bundle');

const targets = [
  { dir: path.join(bundleRoot, 'nsis'), name: `${productName}_${version}_x64-setup.exe` },
  { dir: path.join(bundleRoot, 'msi'), name: `${productName}_${version}_x64_en-US.msi` }
];

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

function formatStamp(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

async function findIdenticalArchive(versionRoot, hashes) {
  let entries;
  try {
    entries = await readdir(versionRoot, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(versionRoot, entry.name, 'manifest.json');
    if (!(await exists(manifestPath))) continue;
    try {
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      const archived = (manifest.files || []).map((file) => file.sha256).sort().join(',');
      if (archived === hashes) return path.join(versionRoot, entry.name);
    } catch {
      // 忽略损坏的旧清单，继续查找。
    }
  }
  return undefined;
}

const sources = [];
for (const target of targets) {
  const full = path.join(target.dir, target.name);
  try {
    const info = await stat(full);
    sources.push({ name: target.name, full, info });
  } catch {
    // 某个安装包类型不存在时跳过，不影响另一种格式归档。
  }
}

if (sources.length === 0) {
  console.error(`[archive] 未找到 ${productName} ${version} 的安装包，请先执行 pnpm package:desktop`);
  process.exit(1);
}

const startedAt = Number(process.env.CONVO_BUILD_STARTED_AT || 0);
if (startedAt > 0 && sources.every((source) => source.info.mtimeMs < startedAt - 60_000)) {
  console.error('[archive] 安装包不是本次构建产生，已拒绝归档旧文件');
  process.exit(1);
}

const files = [];
for (const source of sources) {
  const content = await readFile(source.full);
  files.push({
    name: source.name,
    size: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
    builtAt: source.info.mtime.toISOString()
  });
}

const versionRoot = path.join(root, 'releases', 'desktop', version);
const hashKey = files.map((file) => file.sha256).sort().join(',');
const identical = await findIdenticalArchive(versionRoot, hashKey);
if (identical) {
  console.log(`[archive] 与此前归档内容一致，已跳过：${path.relative(root, identical)}`);
  process.exit(0);
}

const latest = new Date(Math.max(...sources.map((source) => source.info.mtimeMs)));
const baseStamp = formatStamp(latest);
let archiveDir = path.join(versionRoot, baseStamp);
let suffix = 2;
while (await exists(archiveDir)) archiveDir = path.join(versionRoot, `${baseStamp}-${suffix++}`);

await mkdir(archiveDir, { recursive: true });
for (let index = 0; index < sources.length; index += 1) {
  await copyFile(sources[index].full, path.join(archiveDir, files[index].name));
  // updater 签名与安装包必须同批归档，否则以后无法核对自动更新清单里的 signature。
  const signature = `${sources[index].full}.sig`;
  if (await exists(signature)) {
    await copyFile(signature, path.join(archiveDir, `${files[index].name}.sig`));
    files[index].signature = (await readFile(signature, 'utf8')).trim();
  }
}

const manifest = {
  app: config.identifier || 'convo-summary-assistant',
  productName,
  version,
  archivedAt: new Date().toISOString(),
  files
};
await writeFile(path.join(archiveDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log(`[archive] 已归档到 ${path.relative(root, archiveDir)}`);
for (const file of files) {
  console.log(`  - ${file.name} (${(file.size / 1048576).toFixed(2)} MB, sha256 ${file.sha256.slice(0, 12)}…)`);
}
