# 发布记录

每次替换 `F:\Convo Insight\convo-summary-assistant.exe` 后，在这里留一条记录，用来回答：

- 现在这个 exe 是哪次提交、什么时候构建的？
- 它的 SHA256 是多少？
- 替换前的旧文件备份在哪里？
- 这次用户能感知到什么变化？

## 一条记录包含

| 字段 | 用途 |
|---|---|
| 版本 | 当前固定为 0.3.0 |
| Git 提交 | 对应哪份源码，可 `git show <commit>` 复查 |
| 构建时间 | 取 exe 的修改时间 |
| exe | 实际运行的文件路径 |
| 大小 / SHA256 | 校验文件是否被替换或损坏 |
| 备份 | 替换前的旧 exe 路径，出问题可回滚 |
| 本版变化 | 一句话说明，详细内容见根目录 `CHANGELOG.md` |

## 生成方法

在项目根目录执行：

```bash
pnpm release:log -- --backup "F:\Convo Insight\convo-summary-assistant.exe.bak-20261201_195310" --note "保存位置记忆"
```

也可以直接调用脚本：

```bash
node scripts/release-log.mjs --exe "F:\Convo Insight\convo-summary-assistant.exe" --backup "..." --note "..."
```

文件名按生成时间自动命名，不会覆盖旧记录。

## 校验方法

```powershell
certutil -hashfile "F:\Convo Insight\convo-summary-assistant.exe" SHA256
```

输出应与最新一条记录里的 `SHA256` 完全一致。
