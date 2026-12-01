# Git 与发布记录操作手册

面向本项目的日常使用，不需要先学完整的 Git。

## 一、一次性准备

1. 安装 **Git for Windows**：<https://git-scm.com/download/win>
   安装时一路默认即可，会自动带上 Git Bash。
2. 打开 Git Bash，设置提交者信息（只对本项目生效）：

```bash
cd "D:/Users/Administrator/Downloads/convo-summary-assistant"
git config user.name "你的名字"
git config user.email "你的邮箱"
```

3. 确认仓库状态：

```bash
git status
```

看到 `nothing to commit, working tree clean` 就表示当前代码都已存档。

## 二、每天改完代码：存档

```bash
git status                 # 看改了哪些文件
git diff                   # 看具体改了什么
git add -A                 # 把改动放进本次存档
git commit -m "fix: 修复保存位置不记忆"
```

提交说明建议只用三种前缀：

- `feat:` 新功能
- `fix:` 修问题
- `docs:` 只改说明文档

一次提交只做一件事，出问题才好回退。

## 三、想试新功能：开分支

```bash
git switch -c feature/xxx   # 新建并切到新分支
# 改代码、提交……
git switch main             # 回到稳定版
git merge feature/xxx       # 确认没问题再合并
```

## 四、发布一次

0.4.0 起有两条发布路线，按需要选：

### 路线 A：正式发版（自动更新，推荐）

完整步骤见 **`docs/RELEASE_GITHUB.md`**，概括为：

1. 升版本号（12 处，脚本在文档里）
2. `npx tauri build --bundles nsis`（带 `TAURI_SIGNING_PRIVATE_KEY`，产出安装包 + `.sig`）
3. `node scripts/make-latest-json.mjs --notes "…"`
4. 在 GitHub 建 Release，上传安装包与 `latest.json`（不要勾 Pre-release）
5. 用旧版软件点「检查更新」验证

### 路线 B：只想更新本机便携版

```bash
# 1. 构建（必须用 tauri CLI，不要只用 cargo build）
cd apps/desktop && npx tauri build --no-bundle && cd ../..
# 为什么要用 CLI：前端 dist 是由 tauri CLI 在构建时嵌入 exe 的。直接 `cargo build --release`
# 会把 exe 编出来，但**不嵌入前端资源**，界面一片空白，而且文件大小只差几百 KB，很难发现。
# 判断方法：exe 里必须能搜到 "/assets/index-" 字样。
node -e "const b=require('fs').readFileSync('apps/desktop/src-tauri/target/release/convo-summary-assistant.exe');console.log('前端已嵌入:',b.includes(Buffer.from('/assets/index-')))"

# 2. 备份旧 exe，再替换
TS=$(date +%Y%m%d_%H%M%S)
cp "F:/Convo Insight/convo-summary-assistant.exe" "F:/Convo Insight/convo-summary-assistant.exe.bak-$TS"
cp "apps/desktop/src-tauri/target/release/convo-summary-assistant.exe" "F:/Convo Insight/convo-summary-assistant.exe"

# 3. 写发布记录（commit、构建时间、SHA256、备份路径）
pnpm release:log -- --backup "F:\\Convo Insight\\convo-summary-assistant.exe.bak-$TS" --note "一句话说明本次变化"

# 4. 提交记录并打标签
git add -A
git commit -m "chore: 记录 0.4.0 发布"
git tag -a "v0.4.0-build-$(date +%Y%m%d-%H%M)" -m "0.4.0 构建"
```

> 注意：便携版跑自动更新时，安装包会装到系统默认位置，**不会替换解压目录里的 exe**。
> 「关于与版本」会明确提示这一点。想继续用便携版，就按路线 B 手动替换。


## 五、出问题怎么回滚

```bash
cp "F:/Convo Insight/convo-summary-assistant.exe.bak-20261201_200412" "F:/Convo Insight/convo-summary-assistant.exe"
```

代码回滚：

```bash
git log --oneline            # 找到要回到的提交
git switch --detach <提交号>  # 临时查看
# 或新建分支从旧提交继续修
```

## 六、传到 GitHub（可选）

仓库已配置远程地址：`https://github.com/878787qq/convo-summary-assistant`

```bash
git push -u origin main
git push origin --tags
```

> ✅ **大文件已用 Git LFS 跟踪**：
> `apps/desktop/src-tauri/resources/wechat-export/core/bin/ffmpeg.exe`（约 105 MB）
> 在仓库里是 LFS 指针，真实文件放在 `.git/lfs/objects/`，随推送一起上传。
>
> **新电脑第一次使用**：
>
> 1. 先装 Git LFS（<https://git-lfs.com/>），执行一次 `git lfs install`；
> 2. 再 `git clone`，否则拿到的是 134 字节的指针文件；
> 3. 如果 clone 后 ffmpeg 很小，执行 `git lfs pull` 还原。
>
> GitHub 免费账号的 LFS 额度为 1 GB 存储、每月 1 GB 流量；
> 这个仓库只用一个约 105 MB 的对象，正常使用足够。

## 七、工具与网址

| 工具 | 用途 | 网址 |
|---|---|---|
| Git for Windows | 本机版本管理 | <https://git-scm.com/download/win> |
| Pro Git 中文版 | 系统学习 Git | <https://git-scm.com/book/zh/v2> |
| GitHub | 远程备份与协作 | <https://github.com/> |
| GitHub Desktop | 不想敲命令时的图形界面 | <https://desktop.github.com/> |
| Git LFS | 管理大文件 | <https://git-lfs.com/> |
| Tauri v2 更新插件 | 未来启用自动更新时看 | <https://v2.tauri.app/plugin/updater/> |
| Tauri v2 Windows 签名 | 未来做代码签名时看 | <https://v2.tauri.app/distribute/sign/windows/> |
| Tauri v2 分发总览 | 打包与分发方式 | <https://v2.tauri.app/distribute/> |

## 八、由 WorkBuddy 代管的约定

用户已确认：日常由 WorkBuddy 管理本仓库，按下面的默认规则执行。

- **每完成一个可验证的功能或修复**：先跑 `pnpm typecheck` 与相关测试，通过后自动提交，提交说明用中文并带 `feat:` / `fix:` / `docs:` 前缀。
- **每次发布**（替换 exe）：自动备份旧文件 → 替换 → 生成 `release-log/` → 提交 → 打 `v0.3.0-build-日期-时间` 标签，并报告 SHA256 与回滚路径。
- **有风险的大改**：先开 `feature/xxx` 分支，验证通过再合并回 `main`。
- **不自动做**：`git push`、强推、重写历史、删分支。这些必须先征得用户同意。
- 版本号继续保持 **0.3.0**，不重打 NSIS。
