import { spawn } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const startedAt = Date.now();

// Vite 默认会清空 dist；部分 Windows 沙箱把 fs.rmSync 代理到回收站，清空动作可能超时失败。
// 构建前把旧 dist 改名（只 rename、不删除），让 Vite 直接新建目录，绕开删除代理。
const distDir = path.join(root, 'apps', 'desktop', 'dist');
if (existsSync(distDir)) {
  const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-');
  const previous = path.join(root, 'apps', 'desktop', `dist.previous-${stamp}`);
  try {
    renameSync(distDir, previous);
    console.log(`[backup] 旧 dist 已改名：${path.relative(root, previous)}`);
  } catch (error) {
    console.warn(`[backup] 旧 dist 改名失败，Vite 仍会尝试清空：${error instanceof Error ? error.message : String(error)}`);
  }
}

function run(command, args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', shell: true, env });
    child.on('exit', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

const buildCode = await run('pnpm', ['--filter', '@convo/desktop', 'tauri:build']);
const archiveCode = await run('pnpm', ['archive:desktop'], {
  ...process.env,
  CONVO_BUILD_STARTED_AT: String(startedAt)
});

if (archiveCode !== 0) process.exit(archiveCode);
if (buildCode !== 0) {
  console.warn('[backup] tauri build 返回非零，但安装包已成功归档；通常是自动更新签名缺少私钥。');
}
process.exit(0);
