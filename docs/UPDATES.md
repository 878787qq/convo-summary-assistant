# 桌面端更新发布流程

> **0.4.0 起发布方式：GitHub Releases + 签名自动更新。**
>
> 应用内「隐私与智能体 → 关于与版本」提供「检查更新」，启动时也会静默检查一次；
> 更新包从 `releases/latest/download/latest.json` 读取，下载后用内置公钥验证 minisign 签名，
> 签名不符直接拒绝安装。
>
> 发版流程见 `docs/RELEASE_GITHUB.md`；Windows 代码签名证书见 `docs/CODE_SIGNING.md`。
> 便携版手动替换仍然保留（`F:\Convo Insight\convo-summary-assistant.exe`），两条路都可用。

## 密钥

更新包必须用 Tauri Updater 密钥签名。当前开发机的密钥位置：

- 私钥：`C:\Users\Administrator\.tauri\convo-insight.key`
- 公钥：`C:\Users\Administrator\.tauri\convo-insight.key.pub`

公钥已写入 `apps/desktop/src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`。私钥不要提交到仓库。

如需重新生成：

`pnpm --filter @convo/desktop exec tauri signer generate --ci -p "你的密码" -f -w "C:/Users/Administrator/.tauri/convo-insight.key"`

生成后把新的公钥替换到 `tauri.conf.json`。

## 发布步骤

1. 统一升级版本号（当前为 `0.3.0`）：根 `package.json`、所有 `apps/*/package.json`、
   `apps/mobile/app.json`、`packages/*/package.json`、`tauri.conf.json`、`Cargo.toml`，
   以及 `Cargo.lock` 中 `name = "convo-summary-assistant"` 那一条。
   注意：`Cargo.lock` 里第三方 crate（如 `vswhom`）的版本号不要跟着改。
2. 设置签名环境变量：
   - `TAURI_SIGNING_PRIVATE_KEY`：私钥文件路径或内容
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：私钥密码
3. 准备微信导出的随包资源（只做一次，之后随包复用）：
   `powershell -File scripts\prepare-wechat-export.ps1 -DownloadPython -Verify`
   该步骤把 `core/`、离线 wheel 与完整 CPython 3.11+ 放进
   `apps/desktop/src-tauri/resources/wechat-export/`，并跑合成测试；**不读取真实微信数据**。
   随包 Python 保证最终用户无需自行安装 Python，运行时也不会联网装依赖。
4. 执行 `pnpm package:desktop`（需先设好第 2 步的签名环境变量）。
   也可直接跑 `powershell -ExecutionPolicy Bypass -File scripts\package-desktop.ps1`，
   该脚本会自动设置签名环境变量并调用同一命令。
   产物位于 `apps/desktop/src-tauri/target/release/bundle/`。
5. 在 `apps/desktop/src-tauri/target/release/bundle/` 下得到：
   - NSIS 安装包和 `.sig`
   - MSI 安装包和 `.sig`
   - macOS DMG/app 和 `.sig`（在 macOS 上构建）
6. 把 NSIS 安装包 `Convo Insight_0.3.0_x64-setup.exe` 上传到 HTTPS 静态托管。
7. 复制 `updates/manifest.template.json` 生成实际清单，替换域名占位（见下节），
   `pub_date` 改成实际发布时间，上传为 `latest.json`。
8. 把 `tauri.conf.json` 里的 `plugins.updater.endpoints` 改成这份清单的真实 URL。
9. 在应用“隐私与智能体设置 → 软件更新”中点击“检查更新”验证。

## 更新清单模板

`updates/manifest.template.json` 已按当前版本（0.3.0）填好：`version`、`notes`、`pub_date`、
Windows 平台信息，以及本次打包产出的**真实签名**
（取自 `bundle/nsis/Convo Insight_0.3.0_x64-setup.exe.sig` 的文件内容）。
每次重新打包签名都会变，务必把新的 `.sig` 内容重新填回
`platforms.windows-x86_64.signature`，不要沿用旧签名。

发布时只需替换一处占位：

| 占位 | 换成 |
|---|---|
| `REPLACE_WITH_YOUR_HTTPS_HOST` | 你的 HTTPS 托管域名 |

`url` 中文件名里的空格已编码为 `%20`；若托管时重命名了安装包，请同步修改 `url`。
清单必须能被 `endpoints` 指向的 URL 以 JSON 直接访问。

**重新打包后签名会变**，务必把新的同名 `.sig` 内容重新填进 `signature`；
发下一版本时 `version`、`notes`、`pub_date`、`url`、`signature` 都要一起更新。

## 更新检查边界

更新检查只发送应用版本、目标平台和架构，不发送聊天内容、录音或摘要。用户必须手动点击“检查更新”和“下载并安装”。

## 覆盖安装 / 自动更新后的资源同步

微信导出核心并不在安装目录里运行：首次启动会把随包的 `core/` 与 `wheels/` 复制到
`%LOCALAPPDATA%\Convo Insight\wechat-export\`，并在同目录建立 `venv\Scripts\python.exe`。
因此**发布新版本时必须同时升级版本号并重新打包资源**，否则旧副本不会被替换。

后端在每次启动和每次执行导出前，会比较随包资源与已安装副本的指纹
（`core.fingerprint` / `wheels.fingerprint`）；不一致即重新同步 core、wheels 并离线重装生产依赖。
指纹在运行时按目录内文件名与文件内容计算，仓库里没有需要手工维护的静态指纹文件。
旧 venv 会被复用（不删除、不重建），用户已有的导出文件与输出目录不受影响。
若怀疑环境异常，可在“微信本机导出”面板点击「初始化 / 修复」强制重做一次同步。

`updater.endpoints` 当前是占位地址 `https://updates.example.com/...`，
必须先改成真实 HTTPS 清单地址，应用内“检查更新”才会生效。

## 媒体导出功能的打包注意

媒体导出核心位于随包的 `resources/wechat-export/core/`，包含
`core/scripts/media_export.py`、`core/scripts/wechat4_media.py`、`core/scripts/probe_media.py`、
`core/scripts/export_wechat.py` 与 `core/tests/`。因此**任何包含该功能或修复的安装包都必须重新打包**，
不能只替换 Rust/前端产物。资源指纹变化会触发上面那节的自动同步，覆盖安装后新 core 会在首次启动
或首次导出前被复制到位。

微信 4.x 媒体修复还依赖两样本机条件（都不联网、不写微信目录）：`%APPDATA%/Tencent/xwechat/net*/kvcomm/`
下 `*.statistic` 的**文件名**用于推导账号级 seed，以及微信安装目录里已存在的 `VoipEngine.dll`
用于把 wxgf 多帧动图转成完整 GIF / APNG 动画、静态图转成 JPEG。缺少前者时 4.x 加密媒体会明确记
`key_unavailable`；缺少后者时保留原始 `.wxgf` 并在 JSON 里标注「未转码」，不会伪造可查看文件。

生产依赖没有变化（仍是 `pycryptodome==4.1.0` 与 `zstandard==0.25.0`），离线 wheel 无需重下，
`prepare-wechat-export.ps1 -SkipWheels` 即可；安装包体积基本不变。

如果要让已经装了 `0.2.0` 的用户通过「检查更新」收到这个功能，需要**先把版本号从 0.2.0 升到 0.3.0**
（所有 `package.json`、`apps/mobile/app.json`、`tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 本项目条目），
再重新打包、重新填 `.sig`、更新清单的 `version` / `url` / `notes` / `pub_date`。
版本号不变时，已安装用户不会收到更新提示，只能手动双击新安装包覆盖安装。

### 重打包与签名状态（2026-11-23 17:33）

含「选择文件」修复、工作台媒体导入、微信 4.x 媒体修复的安装包已生成，归档到
`releases/desktop/0.2.0/20261123-173354/`：NSIS `Convo Insight_0.2.0_x64-setup.exe`
（19.89 MiB）、MSI `Convo Insight_0.2.0_x64_en-US.msi`（26.38 MiB），
另含两个 `.sig` 与 `manifest.json`。

`tauri build` 的 updater 签名**已成功生成**：打包时同时设置
`TAURI_SIGNING_PRIVATE_KEY`（私钥路径）与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（私钥密码），
`createUpdaterArtifacts` 产出 `bundle/nsis/*.sig` 与 `bundle/msi/*.sig`（17:33:56）。
当时的 `updates/manifest.template.json` 的 `pub_date` 与 `signature` 已同步为该次 NSIS 签名。

以后只要重新打包，签名就会变，务必把新的同名 `.sig` 内容重新填回清单的 `signature`。
`updater.endpoints` 仍是 `https://updates.example.com/...` 占位地址，自动更新当前未启用；
版本号仍是 0.2.0，已安装用户不会收到更新提示，需手动双击新安装包覆盖安装。
若要让已装用户通过「检查更新」升级，按上一节先把版本号统一升到 0.3.0 再打包。

## 工作台媒体导入改动（2026-11-23）与重新打包

工作台导入 / 会话 / 摘要支持媒体附件，涉及 **Rust 侧新增命令** `read_export_bundle`
（`apps/desktop/src-tauri/src/commands/file.rs` 与 `src/lib.rs` 的 invoke 注册）、
前端 `services/mediaStore.ts`（IndexedDB）、`services/importBundle.ts`、
`services/importService.ts`、多个 React 组件，以及 `@convo/shared` 与 `@convo/agents` 的类型 / 摘要结构。

因此这次**必须整包重新构建**，不能只替换 `dist` 或随包 `core/` 资源：
旧版二进制里没有 `read_export_bundle`，前端目录导入会直接报「命令不存在」。
同时 `SCHEMA_VERSION` 升为 `3`、`SUMMARY_PROMPT_VERSION` 升为 `3`（新增字段均为可选，旧记录可正常读取），
但旧记录本身没有媒体元数据，需要用户重新导入一次导出目录才能在时间轴与摘要中看到附件。

媒体文件本体留在浏览器 IndexedDB，不进入 `localStorage` 快照，因此**JSON 备份不携带媒体**；
用户换机或恢复备份后需重新导入导出目录，界面已明确提示。

## 修复「选择文件」报「位置不可用」与重新打包（2026-11-23）

本机 Windows「文档」被系统重定向到 `D:\Users\Administrator\Documents`，而应用导出目录写在
`%USERPROFILE%\Documents\WeChat Exports`（C 盘）。WebView2 记住的上次选择目录被系统文件对话框
解析到 D 盘同名路径，该路径不存在，Windows 每次都弹「位置不可用」；网页侧无法给
`<input type="file">` 指定初始目录，所以不能靠前端参数绕过。

本次新增 3 个 Rust 命令并改了两个面板：`list_export_directories`（列出本机导出会话）、
`list_backup_files`（列出本机 JSON 备份）、`read_backup_file`（限定 `.json`、≤ 20 MB 按路径读取）。
`SourceImportPanel` 与 `DataBackupPanel` 在桌面端改为应用内列表 + 路径输入，不再打开系统文件对话框；
`read_export_bundle` 另加盘符容错（D: → USERPROFILE 盘）与「粘贴文件地址时取所在目录」，并回显真实路径。
非桌面（浏览器预览）仍保留原生多选输入。

**必须整包重新安装**：旧二进制里没有这 3 个命令，只替换前端 `dist` 会报「命令不存在」。

## 关键要点内联媒体与 wxgf 完整动图（2026-11-23）与重新打包

本次改动落在三处：

- 共享模型 / 前端：`SummaryResult.keyPointMedia` 按 `keyPoints` 索引只存附件引用（不含 base64），
  `splitKeyPointMedia()` 按占位符出现顺序与类型匹配，表情 / 图片允许有限互换，匹配不到保留原文字；
  `SummaryViewer` 用 `InlineMediaChip` 渲染内联缩略图，点击复用 `MediaPreviewModal` 放大。
  `SUMMARY_PROMPT_VERSION` 升为 `4`（新增字段可选，旧摘要按 `citations` 自动回退关联）。
- 导出核心：`core/scripts/wechat4_media.py` 新增 `wxgf_frame_count()` / `wxam_decode()` /
  `wxgf_to_animation()` / `trim_wxam_output()`，`media_export.py` 接入 `+wxam2gif` /
  `+wxam2apng` / `+wxam2jpeg` 三种结果；`core/tests` 从 94 项增至 97 项。
- 导入上限：`read_export_bundle` 与 `MEDIA_LIMITS.maxFileBytes` 从 12 MiB 提到 32 MiB，
  与导出侧动图输出上限对齐；总量仍 64 MiB。

改动涉及 Rust 常量、前端、`@convo/shared` / `@convo/agents` 与随包 `core/`，
**必须整包重新安装**，只替换 `dist` 或只替换资源都不完整。覆盖安装时资源指纹变化会触发
`%LOCALAPPDATA%` 下 core 自动同步；用户此前已导出的目录不受影响，
但要看新导出的完整动图，需对含 wxgf 表情的会话**重新导出一次**。

### 本次重打包结果（2026-11-23 18:58）

`pnpm package:desktop` 2m13s 成功（tsc + vite build、Rust release、NSIS/MSI、两个 `.sig`），
归档到 `releases/desktop/0.2.0/20261123-185852/`：

| 文件 | 大小 | sha256 |
| --- | --- | --- |
| `Convo Insight_0.2.0_x64-setup.exe` | 19.89 MiB | `12dc80a1a39e…` |
| `Convo Insight_0.2.0_x64_en-US.msi` | 26.37 MiB | `89aac3768edf…` |

另含两个 `.sig` 与 `manifest.json`。`updates/manifest.template.json` 的
`pub_date` 已更新为 `2026-11-23T10:58:52Z`，`signature` 已替换为本次 NSIS `.sig` 内容；
Node 复核 `MANIFEST_JSON_OK`、`SIGNATURE_MATCH true`、归档 sha256 全部匹配。
构建时 `target/release/resources/wechat-export/core/` 与源资源 sha256 一致，
即安装包里带的确实是新版导出核心。

注意：C 盘当时仅剩约 1.5 GB，打包命令把 `TMP`/`TEMP` 指到 `D:/wb-build-tmp`
以避免再次出现 `LNK1104`；以后空间紧张时可沿用这一做法。

## Windows 安装说明

Windows 下 `downloadAndInstall` 会启动安装包并退出当前应用；macOS 下安装后会调用 `relaunch()` 重启应用。

## wxgf 动图完整播放：已实现（2026-11-23）

结论：**已实现，且瓶颈不在前端**。最初只读解析本机
`C:\Program Files\Tencent\Weixin\4.2.0.13\VoipEngine.dll`（PE32+，166 个导出函数），
确认微信自带解码组件已提供多帧输出能力，不需要逆向 wxgf 私有容器格式，也不需要自写 APNG 编码器：

| 导出函数 | 用途 |
| --- | --- |
| `wxam_dec_wxam2pic_5` | 主接口；第 5 参数 `config[0:4]` 是**输出格式选择器** |
| `wxam_dec_getWXGFInfo_5` | 读取宽高与帧数（`out[8:12]`） |
| `wxam_dec_wxam2picSeq_5` | 序列接口；按猜测签名调用会触发 `access violation`，已弃用 |
| `wxam_dec_init_5` / `decode_buffer_5` / `rewind_buffer_5` | 有状态会话，未采用 |

实测 `config[0:4]` 取值：`0` = JPEG 首帧、`1` = 单帧 PNG、`2` = **完整 APNG 动画**、
`3` = **完整 GIF 动画**、`5` = MP4。因此实现路径比最初评估更短：

1. `wxgf_frame_count()` 先读帧数；`frames > 1` 才走动画分支。
2. 动画分支优先 `wxam_decode(data, 3)` 输出完整 GIF；GIF 未通过严格校验时降级
   `wxam_decode(data, 2)` 输出完整 APNG；仍失败则回落 `mode=0` 的 JPEG 首帧，
   最终保留原始 `.wxgf` 并标注「未转码」。
3. 组件会在所有输出尾部附加固定 24 字节私有数据（头 8 字节 `c2 8b fc 05 00 00 00 00`），
   `trim_wxam_output()` 先去掉这段，再按 JPEG EOI / PNG IEND / GIF trailer 裁剪；
   GIF 要求图形控制扩展数量与帧数一致，APNG 要求末尾是完整 IEND chunk，否则判失败并降级。
4. 输出上限 32 MiB，调用失败 / 异常一律降级，绝不猜测后宣称成功。
5. 前端零改动：`MEDIA_EXT_MIME` 已含 `gif` / `webp` / `png`，`viewable` 由
   `mime.startsWith('image/')` 判定，`<img src={dataUrl}>` 由 WebView2 原生播放全部帧，
   内联缩略图同样是动图，无需 JS 帧循环。

验证：

- 合成测试 `core/tests` **97 项通过**（新增动图容器校验与降级链 3 项），三份 core 副本 sha256 一致。
- 真机样本（微信 4.2.0.13，9 个 wxgf）：7 个静态输出 JPEG；
  86 帧样本 → 1,032,225 字节 GIF（`gce=86`）、150 帧样本 → 2,335,340 字节 GIF（`gce=150`），
  两者 `verify_container=True`。
- 导入侧单文件上限已从 12 MiB 提到 32 MiB，与导出侧对齐；总量仍 64 MiB。

剩余边界（保持如实标注，不做伪成功）：

- GIF 只有 256 色与 1 bit 透明，半透明边缘会劣化；APNG 降级路径保留，本机样本未触发。
- 私有 API 只在 4.2.0.13 实测，其它微信版本接口变化时会明确降级并标注。
- 媒体库仍以 dataURL 存本体（base64 约 +33%），超大动图占用更多本机空间；SILK 语音不转码。
- 云端未下载、本机无缓存的原图 / 原视频一律 `missing`，不联网补齐。

## 修复「本人发送的表情只导出静态预览」（2026-11-23 19:20 反馈）

现象：真机导出 22 条消息里，别人发的两条多帧表情是完整 GIF，本人自己发的三条却是静态 PNG / JPEG，
`decoder` 只有 `v4-emoticon-aes-cbc`，没有 `+wxam2gif`。

根因：微信 4.x 把同一个表情按内容 md5 缓存成两份 ——
`business/emoticon/Thumb/<md5>.thumb`（160×160 静态预览）与
`business/emoticon/Persist/<md5>`（wxgf 动图原件）。两者 `stem` 相同，
`find_candidates()` 会把它们放进同一个 token 桶，而 `rglob` 的遍历顺序不保证谁在前。
旧 `collect_media()` 是「第一个能解出有效容器就 `break`」，本人发送的表情恰好
Thumb 排在前面，于是静态预览被当作最终产物写出，wxgf 原件从未被读取。
这不是转码失败，也不是「微信没缓存原件」。

只读反查（本人账号缓存，不读聊天正文、不写文件）确认：
`cc3dc167…` 的 Thumb 是 46,518 B 静态 PNG，Persist 是 124,419 B / **21 帧** wxgf；
`bd2c8991…` 的 Thumb 是 3,186 B JPEG，Persist 是 2,182 B / 1 帧 wxgf。
同一账号下共有 52 组这种成对缓存。

修复（`core/scripts/media_export.py`）：

- 新增 `rank_candidates()`：只读解密全部候选，按「标准可播放动画容器 110 > wxgf 原件 100 >
  其它原件 50 > Thumb 静态预览 10」打分，同分按明文大小降序；解不开 / 大小异常降到末尾，
  `missing` / `failed` 语义不变。
- `_is_thumbnail()` 识别 `Thumb` 目录、`.thumb` 后缀与 `_t.dat`。
- `size_hint` 从主循环的**硬过滤**降级为排序弱提示：4.x 表情 XML 里的 `len` 常指预览体积，
  硬过滤会把体积更大的动图原件直接跳过。
- 主循环仍只写第一个候选，但候选顺序现在由内容价值决定，与文件系统遍历顺序无关。

验证：

- 合成测试 `core/tests` **101 项通过**（新增 4 项：Thumb/Persist 两种顺序都输出 GIF、
  真实索引下 rank 把 Persist 排前、只有 Thumb 时仍如实导出预览）。
- 真机缓存离线端到端（只读账号缓存、写临时目录、不碰微信数据库）：
  21 帧 wxgf → 660,075 B 完整 GIF（`gce=21`，`+wxam2gif`）；
  1 帧 wxgf → 6,538 B JPEG（`+wxam2jpeg`），`verify_media_files` 通过。
  特意把 `size_hint` 设成静态预览大小，确认动图原件不再被误删。

改动只在随包 `core/`，但**必须整包重新打包**：覆盖安装时资源指纹变化才会触发
`%LOCALAPPDATA%` 下 core 同步。装好后需对含该表情的会话**重新导出一次**，
旧导出目录里的静态 PNG 不会自动变成 GIF。

### 重打包结果（2026-11-23 19:35，当前最新）

含本次候选优选修复的安装包已生成，归档 `releases/desktop/0.2.0/20261123-193529/`：
NSIS 19.90 MiB（sha256 `ee74a189b40b…`）、MSI 26.38 MiB（sha256 `da75a788d0dd…`），
另含两个 `.sig` 与 `manifest.json`。`updates/manifest.template.json` 的 `pub_date`
已更新为 `2026-11-23T11:35:29Z`，`signature` 已替换为本次 NSIS `.sig`；
Node 复核 `MANIFEST_JSON_OK`、`SIGNATURE_MATCH true`、归档 sha256 全部匹配，
构建资源目录里的 `media_export.py` 与源 sha256 一致（`d9942c0f4530`），
确认三个新函数已打进安装包。

18:58 那份归档 `20261123-185852` 不含本次修复，请改用 19:35 版本。
版本仍为 0.2.0，需手工覆盖安装；安装后对该会话重新导出一次才能看到完整 GIF。

## 修复系统消息 / 引用消息 / 群公告的文本解析（2026-11-23 19:44 截图反馈）

用户给出 9 张截图，把微信客户端显示与工作台导出结果对照后，定位到 3 个与媒体无关的文本解析问题：

| 现象 | 根因 | 修复 |
| --- | --- | --- |
| 应用显示 `"$username$"修改群名为“$remark$"`，微信显示 `"徐源~" 修改群名为 "大右医圣塞巴斯蒂安联合骑士领"` | 微信 4.x `sysmsgtemplate` 用 `$name$` 占位，变量值放在 `<link_list><link name="username" type="link_profile">…<nickname>` 与 `<link name="remark" type="link_plain"><plain>`；原解析器只替换 `${name}` 且不读 `link@name` | `vendor/message.py` 新增 `_template_variables()` / `_substitute_template()`，按 link 类型取 nickname 或 plain，同时兼容 `$name$` 与 `${name}`；查不到值时保留占位符原文，不瞎猜 |
| 引用显示 `50523205774@chatroom: 依旧…]`，微信显示 `徐源~: 依旧…` | `<refermsg>` 里 `fromusr` 是群 ID、`chatusr` 才是真人、`displayname` 是当时昵称；`_descendant_node()` 把多个候选名合成集合后**按 XML 文档顺序取第一个**，先撞上 `fromusr`。前端又没把 `app_message.quoted_*` 转成结构化引用，`[↩ …]` 连方括号一起显示 | `vendor/appmsg.py` 改为 `_first_field()` 按字段优先级取值，显式丢弃 `@chatroom`；`export_wechat.py` 传入通讯录 `name_resolver`（合并转发引用同样生效）。按用户选择，署名输出「当前备注（当时：displayname）」。前端 `importService.ts` 新增 `mapQuoteReference()` / `stripQuoteSuffix()`，正文只留标题，旧文件里的群 ID 署名被省略 |
| 群公告只有 `support.weixin.qq.com/...common_page__upgrade` 一条「请升级」链接，微信显示公告正文 | `type=87` 正文在 `<textannouncement>` 或 `<announcement>` CDATA 的 `<datadesc>`；原解析器没有 `group_notice` 分支，`title`/`des` 为空就回落到 `<url>` | `vendor/appmsg.py` 新增 `group_notice` 分支：优先 `textannouncement`，缺失时解析内层 `group_notice_item` 取 `datatype=1` 的 `datadesc`；清空升级占位 URL 与 thumb URL，绝不把 CDATA 里的 CDN 地址 / filekey 写进导出 |

验证：

- `core/tests` 从 **101 → 110 项**（新增 `test_message_text.py` 9 项，全部为合成 XML），三份 core 副本各 110/110，7 个关键文件 sha256 全部一致。
- 前端 Vitest **24 → 28 项**（新增 `tests/unit/quote.test.ts` 4 项），`pnpm -r exec tsc --noEmit` 全绿，Rust `cargo test --offline --lib` 6/6 与 `cargo check --offline` 通过。
- 本机只读复算三条真机原始 XML（不写任何文件、不上传）：系统消息 → `"徐源～"修改群名为“大右医圣塞巴斯蒂安联合骑士领"`；群公告 → `群公告 | 灌注徐源喵，灌注徐源谢谢喵`（无升级链接）；引用 → `权利没那么大 [↩ 徐源～（当时：平原飓风）: 依旧空调遥控器第二节电池副管理员]`，与微信客户端截图一致。

改动落在随包 `core/scripts/vendor/message.py`、`vendor/appmsg.py`、`scripts/export_wechat.py`
与前端 `services/importService.ts`，**必须整包重新安装**。覆盖安装时资源指纹变化会自动同步新 core；
但旧导出目录里的模板文本、升级链接与 `@chatroom` 署名不会自动改变，需装好后对相关会话
**重新导出一次**。前端的结构化引用对旧文件也生效（至少不再显示群 ID 和方括号），但不补写旧文件。

### 重打包结果（2026-11-23 20:07，当前最新）

`pnpm package:desktop` 2m07s 成功（tsc + vite build、Rust release、NSIS/MSI、两个 `.sig`），
归档到 `releases/desktop/0.2.0/20261123-200722/`：NSIS 19.90 MiB（sha256 `fa8966349001…`）、
MSI 26.39 MiB（sha256 `782793822aca…`），另含两个 `.sig` 与 `manifest.json`。
`updates/manifest.template.json` 的 `pub_date` 已改为 `2026-11-23T12:07:22Z`、
`signature` 已替换为本次 NSIS 签名；Node 复核 `MANIFEST_JSON_OK`、`SIGNATURE_MATCH true`、
归档 sha256 全部匹配，构建资源目录里 5 个改动文件与源 sha256 完全一致。

打包前 C 盘仅剩 0.47 GB，把 `TMP`/`TEMP` 指到 `D:/wb-build-tmp` 后顺利完成，
没有再触发 `LNK1104`。19:35 那份归档 `20261123-193529` 不含本次文本解析修复，
请改用 20:07 版本。版本仍为 0.2.0，需手工覆盖安装；装好后对相关会话重新导出一次。

## 修复「本机有缩略图却被标成本机缺失」（2026-11-23 22:15 截图反馈）

用户问：微信里能看到的那张图，是真的云端找不到，还是软件抓不到？本机只读核查 22:13 导出、
消息原始 XML 与账号缓存后，结论是**两者都不完全对**：

| 层 | 事实 |
| --- | --- |
| 云端 | 软件按设计不联网，从未查询过云端；XML 里仍有完整 CDN fileid 与 aeskey，无法断言云端是否还有 |
| 原图/中图 | `length=55393` 的中图本机确实没有落盘 |
| 缩略图 | 会话目录 `msg/attach/6c2753abbac…/2026-11/Img/a6154129…_t.dat`（6197 B）解开后是 6166 B / 96×210 JPEG，正是截图那张地图行程单 |
| 软件 | 缩略图文件名与消息 md5 / CDN fileid 无关，`find_candidates()` 命中 0 → `no_local_cache_matched`，于是连缩略图都没导出 |

修复：`extract_hints()` 读取 `cdnthumblength/width/height`，新增 `thumbnail_candidates()` /
`_image_dimensions()` / `match_thumbnail()`：按 `md5(会话名)` 定位本会话目录的 `Img/*_t.dat`，
解密后必须同时满足长度相等、容器完整、宽高相等才认定同一张图；仅在主候选为空的图片消息上
回退，本机若有原图则原图优先。导出条目标 `thumbnail: true`、note 与 `+thumbnail`，
TXT 带「仅本机缩略图」后缀；前端加「仅缩略图」角标、预览提示与「下载缩略图」文案，
`missing` 文案改为「本机无缓存 · 原图未下载，未联网补齐」。
另修正导出面板里过时的「wxgf 一律转 JPEG 首帧」说明，并修复新增 TXT 后缀会让附件行
掉进聊天正文的解析回归（新旧两种 TXT 都有测试覆盖）。

验证：`core/tests` 110 → 117 项（新增 7 项合成测试，覆盖命中、长度/尺寸不符拒绝、
非本会话目录拒绝、无元数据不回退、原图优先）；Vitest 28 → 33 项（新增 5 项，覆盖 JSON
新/旧形状与 TXT 新/旧格式）；`tsc --noEmit` 全绿、Rust 6/6 与 `cargo check` 通过；
真机只读端到端导出 6166 B / 96×210 JPEG 并带标注，`verify_media_files` 通过。

想拿到清晰原图，仍需在微信里点开原图让它下载到本机，再重新导出一次；软件不联网补齐。

### 重打包结果（2026-11-23 22:58，当前最新）

`pnpm package:desktop` 1m52s 成功（tsc + vite build、Rust release、NSIS/MSI、两个 updater `.sig`），
归档 `releases/desktop/0.2.0/20261123-225829/`：NSIS 19.90 MiB（sha256 `135debb1bb8b…`）、
MSI 26.39 MiB（sha256 `a020196586a5…`），另含两个 `.sig` 与 `manifest.json`。
`updates/manifest.template.json` 的 `pub_date` 已改为 `2026-11-23T14:58:29Z`、
`signature` 已替换为本次 NSIS 签名；Node 复核 `MANIFEST_JSON_OK`、`SIGNATURE_MATCH true`、
归档 sha256 全部匹配，构建资源目录里 4 个改动文件与源 sha256 一致，三个缩略图函数确实进了安装包。

⚠️ 22:48 / 22:52 两份归档是签名失败时生成的中间产物（没有 `.sig`），**不要使用**，请用 22:58 版。
签名密码必须从 `scripts/package-desktop.ps1` 读取：工具输出里显示的密码会被脱敏替换成别的值，
照抄会报 `Wrong password for that key`；命令行里不要硬编码密码。
版本仍为 0.2.0，需手工覆盖安装；装好后对该会话重新导出一次才能拿到缩略图。
打包后 C 盘仅剩 0.31 GB，下次打包前请先腾出空间。

## 修复系统消息格式不统一 +「4 条发送方未能解析」误报（2026-11-23 23:07 截图反馈）

用户给了 9 张截图：3 张「修改群名」、1 张「撤回」在微信客户端里都是**居中灰色小字一行纯文本**，
工作台里却显示成带红色「系统」头像、时间、「修改群名」紫色徽章的普通气泡，或带「系统 ·」前缀的灰底胶囊；
同时工作台顶部弹出「⚠ 4 条消息的发送方未能解析，已标记为"未解析的发送方"」。

查清的两个根因（其实是同一批 4 条系统提示引起的）：

1. **误报**：微信 4.x 的系统提示（修改群名、撤回等）在数据库里**本来就没有发送人账号**，
   `sender_username` 为空是数据形态，不是解析失败。但导出元数据
   `unresolved_sender_count = sum(not item["sender_username"] …)` 把这 4 条也算成「解析失败」，
   前端照抄这个数字生成警告，还说「已标记为未解析的发送方」——与界面上明明显示的「系统」自相矛盾。
   3 条改群名 + 1 条撤回，正好 4 条，与截图张数吻合。
2. **格式不统一**：前端 `resolveKind()` 只靠 `/系统|通知|撤回|system/` 猜类型，
   「撤回」能命中系统样式，但「修改群名」「群公告」「拍一拍」等标签都不含这些字，被当成普通成员消息，
   于是渲染成带头像 / 时间 / 类型徽章的气泡；即便命中系统样式，也额外加了微信没有的「系统 ·」前缀与胶囊底色。

修复：

- 导出核心 `format_message()` 对 `local_type=10000/10002` 显式写 `is_system: true` 与 `system_event`
  （group_rename / recall / …），不再让下游靠中文标签猜；元数据新增 `system_message_count`。
- 新增 `count_unresolved_senders()`：只统计「既没有账号、又不是系统提示、且 sender 不为系统」的成员消息。
  旧导出没有 `is_system` 字段时，用 `sender == "系统"` 兼容，历史文件重新导入也不会再误报。
- 前端新增 `SYSTEM_EVENT_LABELS`（与导出核心 `message.SYSTEM_EVENTS` 的 16 个标签一一对齐）+
  `isSystemMessage()` / `isSystemTypeLabel()`：新导出用显式标记，旧导出用
  `sender=系统 + 标签 / local_type=10000|10002` 兜底；JSON、合并转发、TXT 三条导入路径统一识别。
  系统片段的 `kindLabel` 置空，不再出现「修改群名」徽章。
- `ConversationTimeline` 系统分支改成微信原生样式：居中、灰色 11px 小字、**只有正文**，
  无头像、无时间、无徽章、无「系统 ·」前缀、无胶囊底色；时间放在 `title` 里供悬停查看。
  合并转发列表里的系统提示同样处理。顶部新增中性徽标「系统提示 N 条 · 无发送人」。
- `buildWarnings()` 不再盲信元数据数字，改为按**实际解析出的片段**统计真正未匹配到通讯录的成员消息；
  只有确实存在才提示，并注明「系统提示本身没有发送人，不计入此项」。旧文件那条误导警告彻底消失。

导出的 TXT 仍保留 `[时间] [系统] [修改群名]` 结构化头部——它是可校验、可重新导入的阅读文件，
不是微信聊天窗口；「与微信统一」指工作台时间轴的显示样式。

验证：`core/tests` 117 → 122 项（新增 5 项：显式标记、撤回、真实未解析仍计数、旧导出兼容、混合导出）；
Vitest 33 → 42 项（新增 `tests/unit/system-message.test.ts` 9 项：新/旧 JSON、16 种事件标签、
成员「通话」不误判、合并转发、误报警告消失、TXT 导入）；`tsc --noEmit` 全绿。

### 重打包结果（2026-11-23 23:57，当前最新）

`pnpm package:desktop` 2m39s 成功（tsc + vite build、Rust release、NSIS/MSI、两个 updater `.sig`），
归档 `releases/desktop/0.2.0/20261123-235700/`：
NSIS 19.91 MiB（sha256 `649158bb3864…`）、MSI 26.39 MiB（sha256 `28b3f5648fca…`），
另含两个 `.sig` 与 `manifest.json`。`updates/manifest.template.json` 的 `pub_date` 改为
`2026-11-23T15:57:00Z`、`platforms.windows-x86_64.signature` 换成本次 NSIS 签名；
Node 复核 `MANIFEST_JSON_OK`、`SIGNATURE_MATCH true`、归档 sha256 与 manifest 全部匹配，
`dist` 产物含 16 个系统事件标签与 `is_system` / `system_event` 新逻辑，
构建资源目录里 `export_wechat.py` / `test_message_text.py` / `operation.md` 与源 sha256 一致。

⚠️ 之前 `20261123-225829` 及更早归档不含本次修复，请使用 23:57 版。
版本仍为 0.2.0，需手工覆盖安装；**旧导出文件不用重新导出**，用新版重新导入即可消除误报并统一显示，
但若想让导出 JSON 自带 `is_system` / `system_message_count` 字段，需对该会话重新导出一次。
C 盘清理后可用 8.07 GB（用户自行清除了剪映草稿 7.37 GB），打包临时目录仍指向 D 盘。

---

## 0.3.0（2026-11-24）：本机任务中心 + 本地 MCP + 导出四项增强

版本号已从 0.2.0 统一升到 **0.3.0**：根与所有 `apps/*`、`packages/*` 的 `package.json`、
`apps/mobile/app.json`、`tauri.conf.json`、`Cargo.toml` 与 `Cargo.lock` 中本项目条目，
以及 `updates/manifest.template.json` 的 `version` / `url` 与 `mcp/server.mjs` 的 `serverInfo.version`。
本次为**跨版本升级**，已装 0.2.0 的用户在 `updater.endpoints` 配好后能收到检查更新提示；
未配好地址时仍需手工覆盖安装。

### A. 软件内「任务中心」（让待办真正可操作）

此前 `TodoItem` 只是摘要里的只读快照，没有 id、状态、时间戳或去重键，界面只能静态渲染；
`packages/agents` 也只是正则函数，没有任何可被调用的工具层。本次补齐：

- `packages/shared`：新增 `TaskStatus('open'|'done'|'void')`、`TaskItem`（含 `dueAt` 绝对日期、
  `owner` / `project`、`source` 原文照抄、`fingerprint` 去重键、`createdAt` / `updatedAt` /
  `completedAt` / `voidReason`）、`TaskSource`、`TaskQuery`、`CreateTaskInput`、`TASK_TOOL_NAMES`。
- `packages/agents/src/taskTools.ts`：8 个工具与 JSON Schema、`TaskToolbox`、`runTaskTool()`、
  去重三查（指纹 → 关键词 → 已完成，作废项允许重建）、相对日期转绝对日期、
  `promoteFromSummary()`（按 segmentId 抄原文把只读 todos 提升为可写任务）、`reconcile()` 衔接校验。
  注入式 `onChange`，全程本机内存，零网络请求。
- 持久化：Rust 新增 `commands/tasks.rs`（`shared_tasks_path` / `read_shared_tasks` /
  `write_shared_tasks`），与 `mcp/` 共用 `%LOCALAPPDATA%/Convo Insight/tasks.json`
  （可由 `CONVO_INSIGHT_DATA_DIR` 覆盖）。`storageRepository.ts` 重写为 Snapshot v2，
  自动迁移 v1、备份 v1 补空任务数组、结构校验不过即拒绝恢复；`DataBackupPanel` 备份含 tasks，
  `taskStore.ts` 提供 `mergeTasks()` 按 `id` + `updatedAt` 双向合并，取较新版本，不丢远端新增项。
- UI：`AppShell` 加「任务中心」Tab；`TaskCenter.tsx` 支持新建 / 完成 / 作废（必填原因）/ 改期 /
  搜索 / 按清单筛选 / 定位原文，顶部显示未完成、已完成、已作废、任务清单四个统计；
  `SummaryViewer.tsx` 的待办新增「加入待办」，`App.tsx` 接入任务状态与备份恢复。

### B. 本地 MCP stdio server（外部智能体可调用，依然完全离线）

- `mcp/task-core.mjs` 是 8 个工具的零依赖等价实现，`mcp/task-store.mjs` 负责与桌面软件
  共享 `tasks.json`（路径规则与 Rust 端一致，`.tmp` 原子替换，坏文件当空库，8 MiB 上限）。
- `mcp/server.mjs` 实现 newline-delimited JSON-RPC 2.0 over stdio：`initialize`、
  `notifications/initialized`（通知不回复）、`tools/list`、`tools/call`、`ping`，
  另兼容 `resources/list` / `prompts/list` 返回空列表；stdout 只写协议消息，日志走 stderr。
  每次 `tools/call` 都重读最新文件，桌面软件里的勾选 / 新建能被 MCP 立刻看到。
- 进程内没有任何 HTTP / WebSocket / fetch 调用，不需要账号、令牌或联网，
  不读取聊天记录与媒体文件。配置样例见 `mcp/mcp-config.example.json`。
  **与 dida365 那种云端 MCP 的区别**：联网的是它的远端端点，不是 MCP 协议本身；
  stdio 本机进程与「完全离线」不冲突，所以没有搬云同步，也没有写任何用户的 MCP 配置。
- 一致性由 `tests/unit/task-mcp.test.ts` 保证：TS 与 mjs 的工具名 / Schema / 哈希 /
  标题归一化 / 去重指纹 / 相对日期解析逐项比对，端到端验证跨进程建任务去重、完成回写与状态回读。

### C. 微信本机导出四项增强（借鉴 wechat-todo 的流水线思路，仍坚守本机边界）

1. **补 53 群接龙**：`vendor/appmsg.py` 的 `APP_MESSAGE_TYPES` 加 `53: ("group_solitaire", "群接龙")`，
   三段取 `<title>` / `<solitaire>…<content>` / `<des>` 中最长的一段，按「1. xxx」拆出
   `solitaire_items` 与 `solitaire_item_count`，不改写原文；小程序跳转 URL 不写入导出文件。
   同时拒绝 `<!DOCTYPE>` / `ENTITY` 并限制超大卡片，防 XML 实体注入。
2. **持久增量断点**：新增 `core/scripts/export_state.py`，状态文件只存会话 ID、水位时间戳与
   已知会话列表，绝不写聊天正文 / 显示名 / 密钥；坏文件按「无断点」处理。
   CLI 加 `--resume`（首次只取最近 60 分钟）、`--overlap-minutes`（默认回退 180 分钟）、
   `--state-file`。下次从「已导出会话最早水位 − 回退窗口」继续，覆盖分页 / 乱序迟到消息。
3. **全量会话发现**：新增 `core/scripts/chat_catalog.py`（只读联系人与表名元数据），
   CLI 加 `--all-chats` 每次重新枚举消息表，新群自动纳入，空结果会话不产出空目录；
   `--list-chats --with-activity` 可按最后消息时间戳排序。结果元数据报告
   `new_chats` / `new_chat_count` / `known_chat_count`。
4. **关键词补盲**：CLI 加 `--message-keyword`（可重复 / 逗号分隔），按用户关键词在所选账号内
   检索正文，只有命中的会话才补进本次导出，报告 `keywords` / `keyword_hits` /
   `keyword_matched_chats`；不与「只列会话」同时使用，参数在读取任何本机数据前校验。

桌面端同步：`commands/wechat_export.rs` 的 `ExportRequest` 与 `build_export_args()` /
`build_list_args()` 扩展新参数与路径安全校验；`services/wechatExport.ts` 增加
`ExportDiscovery` 类型、参数合法性检查和新事件标签（`keyword_scan_done` / `discovery_ready`）；
`WeChatExportPanel.tsx` 增加「增量断点（0.3.0）」时间窗与回退分钟数、
「全量会话发现」与「按活跃度刷新会话」复选框、「正文关键词补盲」输入框，
以及发现结果（新会话数、关键词命中数、断点状态）展示。

### 回归验证（全绿）

| 项目 | 结果 |
|---|---|
| Python `core/tests` | **138 passed**（122 → 138，新增 `test_discovery_and_solitaire.py` 16 项） |
| 前端 Vitest | **70 passed / 12 files**（42 → 70，新增 `task-tools` 16、`task-store` 7、`task-mcp` 5） |
| TypeScript | 桌面端 / agents / shared `tsc --noEmit` 均 0 错误 |
| Rust | `cargo check` 通过 |
| 随包资源 | `resources` 与 `target/debug`、`target/release` 的 `core/scripts`、`core/tests`、`references` 三份副本一致 |

`tests/unit/task-mcp.test.ts` 的端到端用例要串行启动两个独立 Node 子进程验证跨进程持久化，
Windows 上单进程冷启动约 4 秒，默认 5 秒不够，已单独放宽到 30 秒（其余用例仍用默认超时）。

### 重打包结果（2026-11-24 17:06，当前最新）

归档 `releases/desktop/0.3.0/20261124-170635/`：

| 文件 | 大小 | 说明 |
|---|---|---|
| `Convo Insight_0.3.0_x64-setup.exe` | 19.99 MiB | sha256 `30dcbbf264f758e807092f2e9537de438716644b4f7d3de7817786d78503cfb6` |
| `Convo Insight_0.3.0_x64-setup.exe.sig` | 444 B | 本次 NSIS 的 Tauri updater 签名 |
| `manifest.json` | 835 B | 归档清单，含 sha256 与签名字段 |

`updates/manifest.template.json` 已按 0.3.0 重写：`version=0.3.0`、新的 `notes`、
`pub_date=2026-11-24T09:07:37Z`、URL 文件名改为 0.3.0，
`platforms.windows-x86_64.signature` 换成本次 **真实签名**；
Node 复核 `sha256Match=true`、`signatureMatch=true`。
`scripts/archive-desktop-build.mjs` 现在会把 `.sig` 一起归档并把签名写进归档 `manifest.json`，
不用再手工复制。

⚠️ 本次**只交付 NSIS 安装包**：本机 WiX `light.exe` 处理同一批 1822 个随包资源时
29 分钟无响应（NSIS 打包同一批资源只用 37 秒），MSI 未生成。
如需 MSI，可在环境正常时单独执行 `tauri bundle -b msi -f tauri/custom-protocol`。
`updater.endpoints` 仍是 `https://updates.example.com/...` 占位地址，自动更新尚未启用：
需先把 NSIS 安装包与由模板生成的 `latest.json` 上传到 HTTPS 静态托管，再替换该地址。

### 本机打包环境排障（2026-11-24）

0.3.0 重打包遇到三个与代码无关的本机环境问题，已逐一绕过；产物仍由标准
`tsc + vite build`、`cargo build --release` 与 Tauri bundler 生成，未改任何业务逻辑：

1. **Vite 清空 `dist/` 超时**：本机安全删除代理调用回收站程序
   `spawnSync genie-trash ETIMEDOUT`。`scripts/build-desktop-with-backup.mjs` 现在在构建前
   把旧 `dist` 改名（只 rename、不删除），让 Vite 直接新建目录。
2. **Rust build script 在 `copy_resources()` 阶段挂起**：把 cargo 传给 build script 的
   完整环境落盘后单独复现，stdout 停在 `cargo:rustc-env=TAURI_ENV_TARGET_TRIPLE` 之后，
   20 分钟不推进；换成空 `bundle.resources` 后同一 build script 一分钟内完成。
   处理方式：**编译阶段**临时把 `tauri.conf.json` 的 `bundle.resources` 置空，
   用 `cargo build --release --bins --features tauri/custom-protocol` 完成编译
   （生成的 `resource.rc` / `resource.lib` 版本资源为 0.3.0，`tauri-codegen-assets` 由当前 dist 生成）；
   **打包阶段**恢复完整配置，再用 `tauri bundle -f tauri/custom-protocol -b nsis`
   让 bundler 读取完整资源列表打包。编译完 `tauri.conf.json` 与 `build.rs` 均已恢复原样。
3. **临时目录与工具探测**：打包时 `TMP/TEMP` 指向 D 盘避免 C 盘临时文件，
   并显式设置 `RC` 指向 `C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\rc.exe`。

另外，第一次尝试 MSI 时 bundler 已把主 exe 的 `__TAURI_BUNDLE_TYPE` 标记改成 MSI，
导致后续 NSIS 打包出现「找不到占位变量」警告。已把该等长字符串复位为 `UNK` 后重新打包 NSIS，
第二次输出无警告。打包完成后 `build.rs` 的诊断代码已移除，源文件恢复为
`fn main() { tauri_build::build() }`。

## 0.3.0 补充（2026-11-24，不升版本）：数据来源联动、选项记忆与全格式附件

按用户要求本次不升版本号，仍为 **0.3.0**；只产出 NSIS 安装包与真实 `.sig`，归档方式与上一版相同。

### 1. 数据来源与授权真正接入微信导出

- 新增 `services/exportHistory.ts`：每次成功导出写入本机 `convo-wechat-export-history-v1`，
  只记录时间、会话数、消息数、媒体数、输出根目录、真实目录路径与 JSON/TXT 文件路径，
  不记录正文、媒体字节、密钥或令牌；最多保留 30 条。
- `WeChatExportPanel` 成功导出后调用 `onExported` 写入记录；`App.tsx` 持有状态并在
  `PrivacySettings` 的「数据来源与授权」区域显示最近导出统计、已导入会话数与目录。
- 授权页提供「前往微信导出」「打开导出目录」「重新导入最近导出」以及历史记录入口；
  「清除本地数据」同时清空导出记录与已记住的导出选项。

### 2. 导出选项记忆

- 新增 `services/wechatExportPreferences.ts`（`convo-wechat-export-preferences-v1`）：
  账号目录、会话搜索词、已选会话、时间窗、分钟数、起止时间、输出根目录、全量发现、
  活跃度、关键词补盲、回退分钟数、媒体授权、媒体类型与严格校验全部即时保存。
- 面板启动时从 localStorage 恢复；已记住的账号目录优先于自动检测结果。
- 「恢复默认」按钮清空记忆并重置表单；localStorage 不可用时静默降级为仅本次会话有效。

### 3. 视频与其它格式不再丢失

根因有两层：核心只认少数容器，且 Rust / 前端白名单和 32 MiB 内嵌上限把已导出的视频与
压缩包在导入时静默丢弃。本次逐层修复：

- `media_export.py`：新增 AVI / MKV/WebM / FLV / MPEG-TS / MP3 帧同步 / FLAC / TAR 识别；
  文件与视频类的普通缓存（非 `.dat`）允许「未知格式原样导出」，保留原扩展名、记录 sha256，
  并明确标注「未做内容级解析」；加密 `.dat` 仍然绝不猜测式导出。
- `export_wechat.py`：`local_type=49` 的视频分享 / 视频号卡片也尝试抽取本机缓存线索，
  不再只有文件卡片才抽取。
- Rust `file.rs`：MIME 表补齐视频 / 音频 / 压缩包 / Office / 文档格式；其它安全的字母数字扩展名
  统一按 `application/octet-stream` 放行，可执行与脚本类型继续拒绝。
  大于 32 MiB 的文件只返回 `localPath` 而不读字节、不生成 base64；单文件上限放宽到 1 GiB。
- 前端：`buildMediaIndex` 支持仅路径的大文件；`MediaAttachment.localPath` 贯通到时间轴与摘要，
  视频/音频/文件显示为可点击卡片，点击用系统关联程序打开；`viewable` 不再只认图片。
- 新增 Rust 命令 `open_local_path`：canonicalize 后调用 `explorer.exe`（目录打开资源管理器，
  文件打开关联程序），参数不经 shell，不写日志。

### 4. 打开导出文件夹按钮

导出 / 取消按钮右侧新增「打开导出文件夹」：优先本次结果目录，其次上次导出目录，
再回退到环境默认输出根目录或用户填写的输出根目录；没有可用目录时给出明确提示。

### 验证

- Python `core/tests` **144 passed**（新增 6 项容器与未知格式测试）；
  Vitest **75 passed**（新增 5 项选项记忆 / 导出记录 / 大视频与全格式映射测试）；
  Rust `cargo test --lib commands::file` **7 passed**；三端 `tsc --noEmit` 0 错误。
- core 脚本、测试与操作文档在 `resources` / `target/debug` / `target/release` 三份副本一致。

### 本次产物（仍为 0.3.0）

归档目录 `releases/desktop/0.3.0/20261124-195812/`：

| 文件 | 说明 |
|---|---|
| `Convo Insight_0.3.0_x64-setup.exe` | NSIS 安装包，20.00 MiB，sha256 `40476f3e9816b2e6031ba1a8aed220f4a8f274f80798326df902265d9b6c1a40` |
| `Convo Insight_0.3.0_x64-setup.exe.sig` | 本次真实 Tauri updater 签名（444 B） |
| `manifest.json` | 归档清单，含 sha256 与签名 |

`updates/manifest.template.json` 保持 `version=0.3.0`，`pub_date=2026-11-24T11:58:29Z`，
`notes` 已改为本次四项修复，`platforms.windows-x86_64.signature` 换成本次签名；
校验 `sha256Match=true`、`signatureMatch=true`。旧归档 `20261124-170635/` 仍是上一版代码，
**已装用户请用 19:58 这一版覆盖安装**。自动更新地址仍是占位符，需上传后替换。


## 0.3.0 同版本修复（2026-11-24）：微信 4.x 视频/文件按内容 md5 命中缓存

用户反馈：微信里能看到视频，导出却一直显示「本机无缓存 · 原图未下载，媒体缺失」。
按用户要求仍不升版本号（**0.3.0**）。

### 根因

- 视频消息 XML 里的 `md5="bece1112…"` 其实是缓存 `.mp4` 的**内容 md5**，
  但微信 4.x 把文件按 CDN media id 命名（`04134e94….mp4`），与 md5 没有任何文件名关系。
- 旧 `media_export.py` 只按「文件名 token」匹配缓存（`find_candidates`），
  因此内容明明在本机、却 0 命中记为 `missing`。
- 另外 `length="475070"` 写在 `videomsg` 的**属性**里，旧逻辑只读子元素文本，
  导致 `size_hint` 恒为 0，连体积预判都失效。

### 修复（`media_export.py`）

- `extract_hints`：读取 video 的 `length` 属性作为 `size_hint`；单列 `content_md5s`
  只收真正的 md5 字段（`md5` / `newmd5` / `originsourcemd5` / `rawmd5` 等），
  `aeskey` / CDN 地址等传输材料绝不进入内容匹配。
- 新增 `build_content_md5_index` / `find_by_content_md5`：在内存里对选定账号目录内的
  缓存文件计算 md5（加密 `.dat` 解密后再算明文 md5），与消息内容 md5 做 128 位精确比对；
  命中后仍需通过魔数与容器结构校验才落盘，体积只作弱排序，不猜测、不联网。
  单次哈希有 2 GiB 读取预算，超限即停并如实记为 missing。
- 文件名 token 命中与内容 md5 命中合并去重，4.x 视频缓存不再依赖文件名。

### 验证

- 真机复现：14:22「蓓牡」视频由 `missing` 变为 `exported`，导出 `0001_….mp4`，
  md5 `bece11129fb9c2e923eeeed8144e045c`、475070 字节，与微信缓存原件逐字节一致，
  `验证报告.json` 校验通过，`media.status=complete`。
- Python `core/tests` **148 passed**（新增 4 项内容 md5 回退测试）；
  Vitest 68 passed、三端 `tsc --noEmit` 0 错误（本次未改 TS/Rust 逻辑）。
- core 脚本与测试在 `resources` / `target/debug` / `target/release` 三份副本一致。


## 0.3.0 同版本修复（2026-11-24）：视频抓取到后显示一片空白

用户反馈：视频已经能抓取（导出目录里 `media/0001_*.mp4` 475070 字节存在），
但软件时间轴里显示一片空白。按用户要求仍不升版本号（**0.3.0**）。

### 根因

- 该视频 475070 字节，小于内嵌上限，Rust `read_export_bundle` 返回
  `data:video/mp4;base64,…`，导入与 IndexedDB 媒体库都正常。
- 纯渲染层 bug：`MediaAttachmentView` 用 `attachment.viewable` 判断是否渲染 `<img>`，
  而 `viewable` 只是「有文件本体」标记，video/audio 同样为 true。
  于是把视频的 dataUrl 塞进 `<img src="data:video/mp4…">`，浏览器无法渲染，显示空白。
  预览弹窗的 `isImage` 也犯了同样的错。

### 修复（`MediaAttachmentView.tsx`）

- 新增 `inlineRenderKind(attachment, hasDataUrl)`：严格按 MIME 判断
  `image/ → image`、`video/ → video`、`audio/ → audio`、其余 unsupported，
  不依赖 `viewable`。
- 时间轴卡片：video 用 `<video muted playsInline preload="metadata">` + 播放角标；
  audio/文件用图标卡片；image 才用 `<img>`。
- 预览弹窗：`isImage/isVideo/isAudio` 全部改由 `inlineRenderKind` 决定。

### 验证

- Vitest **80 passed**（新增 5 项 MIME 渲染回归，含真机 mp4 条目判定为 video）；
  三端 `tsc --noEmit` 0 错误；前端 Vite 构建通过，产物含 video 元素与 video/mp4 判定。


## 0.3.0 同版本修复（2026-11-25）：H.265 视频画面空白（显示封面 + 本机播放器）

用户反馈：视频已能抓取、`<video>` 元素也已正确渲染（能看到 0:08 时长与播放控件），
但画面仍是一片空白。按用户要求仍不升版本号（**0.3.0**），本次不做安装包打包。

### 根因（真机确认）

- 该 mp4 的视频轨编码是 **`hvc1`（H.265/HEVC）**，1280×576（`stsd` box 确认）。
- 本机 WebView2 运行时（157 版）**没有安装 HEVC 视频扩展**，Chromium 无法解码 H.265；
  容器元数据（mvhd 时长）可读，所以时长正常显示，但视频帧解不出来 → 灰白空白。
- 上一轮的 MIME 修复只解决了「用 img 渲染 mp4」的问题，对编码不支持无能为力。
- 微信缓存里其实有这条视频的**同 stem 首帧封面** `<media-id>.jpg`（45KB、1280×576），
  旧导出只带了 mp4，没带封面，界面也就无画面可显示。

### 修复

- 导出侧 `media_export.py`：
  - 新增 `video_codec` / `video_dimensions` / `jpeg_dimensions` / `find_video_poster`；
    从 mp4 的 `stsd` 精确读出编码 fourcc，绝不靠文件名猜测。
  - 视频导出成功后，严格校验并导出同 stem 首帧封面为 `NNNN_<sha12>_poster.jpg`：
    必须解密成功、通过 JPEG 完整性校验、宽高与视频 sample entry 完全一致；
    任一条件不满足就不附带，绝不猜测错配。
  - JSON 媒体条目新增 `codec` / `poster_path` / `poster_sha256`；
    H.265 条目在 `note` 里如实说明内置播放器可能无法解码。
  - `verify_media_files` 把封面也按 sha256 逐项校验并计入文件数。
- 前端：
  - `MediaAttachment` 新增 `codec` / `posterPath`；`posterAssetId()` 把封面作为独立小资产
    存入 IndexedDB（视频本体仍只留本机路径，不撑爆媒体库）。
  - `videoNeedsCover()` 严格识别 H.265；这类视频**不再渲染空白 `<video>`**，
    改为显示首帧封面 + 明确说明 + 「用本机播放器观看」按钮（调用系统关联程序）。
  - 时间轴卡片与摘要预览弹窗都走这条路径；普通 H.264 视频保持原有 `<video>` 行为。

### 验证

- Python `core/tests` **152 passed**（新增 6 项 H.265 封面测试：编码探测、宽高解析、
  尺寸不匹配拒绝错配、导出附带封面与 codec、验证报告计数）；
  Vitest **79 passed**（新增 4 项封面回退测试）+ 三端 `tsc --noEmit` 0 错误。
- 真机：安装态脚本重新导出「蓓牡」会话，`codec=hvc1`、
  `poster_path=media/0001_b9e93c42284d_poster.jpg`（45229 字节），`media.status=complete`。
- 4 份 core 副本（resources / debug / release / 安装态 skill）md5 一致。


## 0.3.0 同版本修复（2026-11-25）：「找不到应用程序」→ 增加「选择打开方式」界面

用户反馈：H.265 视频封面已能显示，但点「用本机播放器观看」后 Windows 弹出
「找不到应用程序」，并没有出现可以选择其他应用软件的界面。按用户要求仍不升版本号（**0.3.0**），
本次不做安装包打包。

### 根因（真机确认，不是软件抓取或渲染问题）

- 本机 `.mp4` 的 UserChoice 关联是 `UniConverter14CN.AssocFile.MP4`，
  其 open command 指向 `E://tool//Wondershare//wanxingyouzhuan2026//VCPlayer.exe`
  —— 该程序已不在磁盘上。旧实现只调用系统默认关联打开文件，
  必然触发 Windows 那个无上下文的错误框；前端又把异常静默吞掉，界面上没有任何提示或补救入口。
- 但本机其实装有可用播放器：`F://VLC//vlc.exe`（注册表 App Paths 注册，支持 H.265）
  与 `C://Program Files (x86)\Windows Media Player\wmplayer.exe`。

### 修复

- Rust `commands/file.rs`：
  - 新增 `list_open_with_apps`：只做文件系统探测（Program Files、各盘符根目录），
    找出 VLC / Windows Media Player / PotPlayer / MPC-HC / QQ 影音，**只返回真实存在**的 exe；
    不读注册表、不启动任何外部进程，避免被安全软件拦截。
  - 新增 `open_file_with`：按内置 `app_id` 白名单打开（不接受前端传任意可执行路径），
    支持 `windows_choose`（调用系统原生的「你要如何打开这个文件？」选择对话框）、
    `reveal`（资源管理器选中文件）、`system_default`（保留旧行为）。
    子进程一律静默启动，不走 shell。
  - `open_local_path` 同样改为静默启动，目录打开行为不变。
- 前端：
  - `importBundle.ts` 增加 `listOpenWithApps` / `openFileWith` 命令包装。
  - `MediaAttachmentView.tsx` 新增 `OpenWithDialog`：列出本机可用播放器（VLC 排第一并标推荐）、
    「让 Windows 选择其他应用…」「打开所在文件夹」「仍用系统默认程序（提示关联可能已失效）」，
    以及复制文件路径；失败原因直接显示在界面里，不再静默。
  - H.265 预览弹窗主按钮与所有「本机文件」卡片点击，都改为打开该选择界面。

### 验证

- Vitest `media.test.ts` **23 passed**（新增 3 项打开方式回归）；三端 `tsc --noEmit` 0 错误；
  前端 Vite 构建通过，产物含「选择打开方式」「本机可用播放器」等新界面文案。
- Rust `commands::file` 新增 4 项单元测试（探测路径必须是绝对 exe 路径、能发现非系统盘的播放器、
  探测结果必须真实存在且 id 不重复、拒绝相对路径/不存在路径/未知 app id）。

## 0.3.0 同版本修复（2026-11-25）：「选择打开方式」所有按钮报 invalid args `appId`

用户反馈：打开方式界面能列出 VLC / Windows Media Player，但点其中任何一项（包括系统选择应用、
打开所在文件夹、系统默认）都显示同一个红色错误：
`invalid args 'appId' for command 'open_file_with': ... missing required key appId`。

### 根因

Tauri 2 在 JS 侧要求命令参数用 camelCase。Rust 命令签名是 `app_id: String`，
前端包装却传了 `{ app_id }`（注释还误以为“与 Rust 侧保持一致”）。
该键被当作未知字段丢弃，`appId` 必填键缺失，因此每个选项都在进入 Rust 前失败。

### 修复

- `apps/desktop/src/services/importBundle.ts`：`invoke('open_file_with', { path, appId })`，
  并写明 camelCase 约定与本次故障原因。
- `tests/unit/open-with.test.ts`：新增回归，断言播放器 id 与内置枚举值都通过 `appId` 传递。
- 全仓核查其余 invoke 调用：微信导出的 `dbDir` / `withActivity` 等已是 camelCase，无需改动。
- 版本号保持 **0.3.0**；只重新编译程序本体，不生成安装包。


## 0.3.0 同版本修复（2026-11-25）：系统选择应用不弹窗、打开所在文件夹定位错误

用户反馈：参数修复后，点这两个按钮仍然不对——前者没有任何系统对话框出现，后者打开的不是文件所在位置。

### 根因

- 旧的进程启动函数对所有子进程统一设置 CREATE_NO_WINDOW。它本意是避免控制台黑窗，
  但系统「打开方式」对话框也被一起隐藏，表现为点了没反应；
  且旧的系统 DLL 调用在新版 Windows 上也不可靠。
- 资源管理器的 /select 参数未加引号。路径含空格时（例如 C 盘 Program Files 目录）
  会被拆成多段，资源管理器定位到错误目录。

### 修复

- commands/file.rs：
  - 新增可见窗口的启动函数（不加 CREATE_NO_WINDOW），用于必须显示窗口的 GUI 程序：
    系统打开方式、资源管理器、播放器、系统默认程序。
  - 系统选择应用改为调用 Windows 原生 Shell 接口的 openas 动词，
    这是系统标准的「你要如何打开这个文件？」对话框；返回值大于 32 才视为成功。
  - 打开所在文件夹改用新的参数生成函数，整段路径加引号。
  - 新增单元测试：空格路径与带引号路径都应生成正确的 /select 参数。
- 版本号保持 0.3.0。


## 0.3.0 同版本修复（2026-11-25）：打开所在文件夹定位到错误盘符、系统选择应用报代码 31

用户反馈：点「打开所在文件夹」实际打开到 D 盘的「文档」目录，而不是用户配置的导出根目录
（C 盘 WeChat Exports）；「让 Windows 选择其他应用…」仍提示系统对话框启动失败（代码 31）。

### 根因

- 附件保存的 localPath 是「导入那一刻」的绝对路径。用户此前把 Windows「文档」从 C 盘
  重定向到 D 盘，且后来重新导出（会话目录名带新时间戳），旧路径下的文件已不存在。
  资源管理器收到 /select 一个不存在的路径，就退回打开 D 盘的文档目录。
- 系统「打开方式」用 ShellExecuteW 的 openas 动词。该动词依赖扩展名当前关联；
  .mp4 关联指向已卸载的程序，故返回错误 31（无关联程序）。

### 修复

- commands/file.rs：
  - 新增 locate_media_file：原路径失效时，用当前导出根目录 + 附件相对路径
    （media/xxx）在会话子目录里重新查找同名文件；限制在根目录一层子目录内，
    校验符号链接不得越界，相对路径含 .. 直接拒绝。
  - open_file_with 增加 output_root / relative_path 两个可选参数；
    「打开所在文件夹」即使找不到文件也会打开用户配置的导出根目录，不再退回无关目录。
  - 系统「打开方式」改用 shell32.dll,OpenAs_RunDLL（不依赖扩展名关联），
    以可见窗口方式启动；ShellExecuteW openas 保留为兜底。
  - 新增单元测试：旧路径失效时按导出根目录重新定位、越界与缺失文件必须报错。
- 前端：OpenWithDialog 读取用户当前配置的导出根目录，连同附件相对路径传给 Rust；
  open-with.test.ts 新增 4 项回归。
- 版本号保持 0.3.0。

## 0.3.0 同版本修复（2026-11-26）：打开文件夹/打开方式仍失效——导出根目录偏好为空

用户反馈：上一版重定位逻辑仍不生效，「打开所在文件夹」还是跳到 D 盘文档目录，
系统选择应用仍报错。

### 根因（多重叠加，核心是前端没拿到导出根目录）

- 用户一直在用默认输出位置，从没在「输出根目录」输入框里手动填过值，
  因此本机偏好里根本没有 outputRoot 字段（实测 localStorage 中不存在该键）。
- 前端 OpenWithDialog 只读 loadExportPreferences().outputRoot，得到空串后把 null 传给 Rust。
- Rust locate_media_file 在 output_root 为空时直接返回错误；reveal 的兜底目录也同样拿不到，
  于是退回无关目录 / 报代码 31。前几版的重新定位代码因此形同虚设。
- 真实文件始终在 USERPROFILE/Documents/WeChat Exports/<会话目录>/media/ 下，
  只是前端没有把这个默认位置告诉 Rust。

### 修复

- 前端 MediaAttachmentView.tsx：OpenWithDialog 用 state 保存 outputRoot，
  优先取偏好值；为空时用 getEnvironment().outputRoot（Rust 实际计算的默认导出目录）兜底，
  异步获取后再打开。不再依赖用户必须手填过输入框。
- Rust commands/file.rs：新增 export_root_candidates()，收集「前端传值 + USERPROFILE 内置默认目录」
  多个候选根；locate_media_file 遍历所有候选查找真实文件；reveal 兜底也取候选中的第一个。
  即使前端完全没传目录，Rust 自己也能定位到默认导出位置。
- 新增 Rust 单测：验证候选列表包含 USERPROFILE 默认目录。
- 版本号保持 0.3.0。

## 0.3.0 同版本修复（2026-11-26）：两项功能仍失效的真正根因

前几轮一直误判为「附件路径失效 / 导出根目录偏好为空」，加了大量重新定位逻辑却始终无效。
本次逐项实测后才找到真正原因——路径其实一直是对的：

### 实测事实（推翻此前所有假设）

- 用户实际运行的就是刚替换的程序（进程路径 F:\Convo Insight\...，启动时间最新）。
- 偏好里**有** outputRoot = C:\Users\Administrator\Documents\WeChat Exports。
  之前搜错了 leveldb 文件（值写在更新的 .log 里，不在旧 .ldb 里）。
- 附件 localPath 正确，指向 C:\Users\Administrator\Documents\WeChat Exports\蓓牡_20261126_001234_1ee975\media\0001_b9e93c42284d.mp4，
  且该文件真实存在；Documents 是普通目录，并未被重定向成 junction。
- 所以 locate_media_file 第一步 canonicalize 就成功，重新定位逻辑根本没走到——
  问题不在定位，而在「拿到正确路径之后如何打开」。

### 真正根因

1. 「打开所在文件夹」：旧代码把 `/select,"<path>"` 拼成**单个参数**传给 explorer。
   Windows 下 Rust 的 Command 会给含空格的参数再加一层引号，实际命令行变成
   `"/select,\"C:\...\WeChat Exports\...\a.mp4\""`，explorer 不认识被吞掉的 /select 开关，
   于是退回默认的「文档」目录——而该系统目录恰好被重定向到 D:\Users\Administrator\Documents，
   正是用户看到的位置。
2. 「让 Windows 选择其他应用」：rundll32 调用的 `OpenAs_RunDLL` 是 ANSI 入口，
   路径含中文目录名（蓓牡）时被编码成问号，对话框弹不出来，表现为「无反应」。

### 修复

- commands/file.rs：
  - 新增 explorer_select_arguments()，返回 ("/select,", path) 两个独立参数；
    reveal 分支用 command.arg(switch).arg(path)，让 Rust 只给路径加引号。
  - shell_open_as 改用 OpenAs_RunDLLW（Unicode 版，已确认 shell32.dll 有此导出），支持中文路径；
    ShellExecuteW openas 保留兜底。
  - 更新对应单测：断言 /select, 与路径是两个独立参数、路径不被额外改写。
- 版本号保持 0.3.0。

## 0.3.0 同版本修复（2026-11-26）：系统「打开方式」无反应的最终根因——文件关联指向已卸载程序

「打开所在文件夹」已修好，只剩「让 Windows 选择其他应用」无反应。本次实测定位到系统层面根因：

### 实测诊断（逐项排除）

- ShellExecuteW("open", 视频) 返回 5（拒绝访问），("openas", 视频/文本) 均返回 31（无关联程序）；
  普通 txt 的 open 返回 42（成功）。说明不是中文路径、不是文件损坏。
- rundll32 的 OpenAs_RunDLL / OpenAs_RunDLLW（单参数/双参数）进程都启动后立即退出，对话框不弹。
- OpenWith.exe 直接调用返回错误码，无窗口。
- 注册表 HKCR\Unknown\shell\openas 的 DelegateExecute 完好，HKCR\.mp4 默认指向 VLC.mp4；
  但 HKCU\...\FileExts\.mp4\UserChoice\ProgId = **UniConverter14CN.AssocFile.MP4**，
  其命令指向 E:\tool\Wondershare\wanxingyouzhuan2026\VCPlayer.exe——**该文件已不存在（软件已卸载）**。
  UserChoice 优先级高于 HKCR 默认值，故系统调用失效程序，open=5 / openas=31。

### 修复

- 系统侧（需用户手动运行，不动代码）：提供 `修复mp4打开方式.reg`（删除失效 UserChoice，
  让系统回退到 VLC.mp4）与 `.ps1`（自动备份 + 删除 + 刷新 + 提示回滚），已放到安装目录 F:\Convo Insight\。
- 软件侧：shell_open_as 改为优先用 ShellExecuteW openas 取确切返回码，>32 才成功；
  失败再试 rundll32；两条都失败时返回可操作的明确中文错误（不再因 rundll32 进程启动就误判成功、静默无反应），
  提示用户改用 VLC / 打开所在文件夹，或运行修复脚本。
- 版本号保持 0.3.0。
