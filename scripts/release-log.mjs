#!/usr/bin/env node
/**
 * 生成一条发布记录：commit、构建时间、exe SHA256、备份路径。
 *
 * 用法（在项目根目录）：
 *   pnpm release:log -- --backup "F:\Convo Insight\convo-summary-assistant.exe.bak-20261201_195310" --note "保存位置记忆"
 *
 * 可选参数：
 *   --exe     要记录的 exe，默认 F:\Convo Insight\convo-summary-assistant.exe
 *   --backup  替换前的备份文件路径；没有备份就留空
 *   --note    这次发布的用户可感知变化；留空则提示见 CHANGELOG.md
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const displayPath = (value) =>
  process.platform === 'win32' && /^[A-Za-z]:[\\/]/.test(value)
    ? path.win32.normalize(value)
    : value;
const valueOf = (name, fallback = '') => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const exe = path.resolve(valueOf('exe', 'F:\\Convo Insight\\convo-summary-assistant.exe'));
const backup = displayPath(valueOf('backup', ''));
const note = valueOf('note', '');

if (!existsSync(exe)) {
  console.error(`找不到 exe：${exe}`);
  process.exit(1);
}

const pad = (value) => String(value).padStart(2, '0');
const stampOf = (date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
  `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
const readable = (date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
  `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const hash = createHash('sha256').update(readFileSync(exe)).digest('hex');
const stat = statSync(exe);
const builtAt = stat.mtime;
const logDir = path.resolve('release-log');
mkdirSync(logDir, { recursive: true });

const file = path.join(logDir, `${stampOf(new Date())}.md`);
const body = `# 发布记录 ${readable(new Date())}

- 版本：${version}
- Git 提交：\`${commit}\`
- 构建时间（exe 修改时间）：${readable(builtAt)}
- exe：\`${exe}\`
- 大小：${stat.size} 字节（${(stat.size / 1024 / 1024).toFixed(2)} MiB）
- SHA256：\`${hash}\`
- 备份：${backup ? `\`${backup}\`` : '（未记录）'}
- 本版变化：${note || '见 CHANGELOG.md'}

> 校验命令：\`certutil -hashfile "${exe}" SHA256\`
`;
writeFileSync(file, body, 'utf8');

console.log(`已写入发布记录：${file}`);
console.log(`SHA256 ${hash}`);
