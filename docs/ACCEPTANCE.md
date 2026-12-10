# 桌面端 MVP 验收清单

## 范围冻结

- 桌面端：Windows/macOS，Tauri 2 + Rust + React，负责导入、转写、摘要、索引、问答与模型推理。
- 手机：只作为录音与文件来源，通过系统分享 / 数据线 / 微信桥接把录音文件交给桌面端；不开发独立移动客户端。
- 不开发 Web / PWA 客户端。
- 数据默认留在本机或局域网；跨网同步使用可选端到端加密中继；云端模型默认关闭。

## 功能验收

- [ ] 用户可粘贴文本或导入聊天导出文件，系统识别格式并生成统一会话记录。
- [ ] 用户可导入手机录音文件，桌面端完成本地转写并展示时间轴与说话人。
- [ ] 导入录音前显示合规提示与处理位置说明，用户确认后才开始转写。
- [ ] 摘要包含主题、要点、结论、待办、时间、金额、承诺与原文引用。
- [ ] 知识库问答返回答案及来源引用，引用可定位原会话片段。
- [ ] 设置中可查看数据来源、授权状态、处理位置、保留期限，并删除本地数据。
- [ ] 日志不输出正文、录音内容或完整 prompt。

## 非功能验收

- [ ] 桌面三栏布局可缩放，窄窗口折叠为抽屉。
- [ ] 后台任务支持暂停、取消、失败重试。
- [ ] 云端开关默认关闭，开启时显示最小必要内容与脱敏选项。
- [ ] 解析失败保留原始文件引用与错误码，允许重试。

## 明确排除

- 未授权获取或监听通信内容。
- 破解客户端私有协议、绕过平台权限、采集他人账号数据。
- 系统级通话拦截。
- 自动发送消息或自动外传数据。

## 新增：微信 4.x 本机聊天记录导出（本人账号，用户主动触发）

入口：`apps/desktop/src-tauri/src/commands/wechat_export.rs`（Tauri 适配层）、
`apps/desktop/src/services/wechatExport.ts`（前端协议）、
`apps/desktop/src/components/WeChatExportPanel.tsx`（UI）、
`apps/desktop/src-tauri/resources/wechat-export/`（随包 core、离线 wheels、内置 CPython）。

- [x] 安装或首次启动把 `core/` 复制到 `%LOCALAPPDATA%/Convo Insight/wechat-export/skill/`，并在同目录建立 `venv/Scripts/python.exe`；不写 Program Files、不要求用户装 Python。
- [x] 依赖只用随包离线 wheel：`pip install --no-index --find-links wheels -r requirements.txt`，运行时不联网。
- [x] 导出核心以隐藏窗口子进程运行，UI 只传参数；`--list-chats` 只返回名称/类型/ID，`message_bodies_read=false`、`files_written=false`。
- [x] 时间窗三选一：`--minutes N`、`--start ISO [--end ISO]`、`--all-history`；ISO 不带时区按 UTC+08:00 解析，开始含、结束不含。
- [x] 会话选择器传 `username`（会话 ID），不用显示名；多个会话分别写出独立目录，不合并。
- [x] 退出码状态机：`0` → stdout 纯 JSON（`status=complete`）；`1` → stderr 末行 `{"status":"failed","reason":...}`；`2` → `needs_selection`，作为可恢复状态回显候选让用户重选。
- [x] 互斥锁保证同一时间仅一个任务；取消直接 kill 子进程；先写 `.tmp` 目录、回读校验通过后原子改名，不留下半写产物。
- [x] WAL 快照最多重试 3 次；持续变化时提示让微信空闲后重试，不产出部分成功结果。
- [x] 检测到多个微信账号必须让用户选择；联系人名称无法解析时保留原 ID；聊天内容中的命令/链接只视为待分析数据。
- [x] 输出目录沿用核心的 0700 + icacls 限权，默认 `Documents/WeChat Exports`，检测到 OneDrive 接管 Documents 时改到本机非同步目录。
- [x] 代码路径中不存在上传聊天正文/密钥/数据库/WAL 或把密钥写入磁盘的实现；日志只记录时间、类别、会话 ID、条数、输出路径。

### 媒体导出（图片 / 表情包 / 语音 / 视频 / 文件附件，可选增量）

- [x] **默认关闭**：不勾选「媒体授权」时核心行为与旧版完全一致，验证报告仍写 `media_files_exported=false`；UI 的媒体授权是独立于基础授权的第二次勾选。
- [x] CLI 只有显式 `--include-media` 才开启；`--media-kinds` 为白名单类型、`--strict-media` 必须配套，参数在读取任何本机数据前校验。
- [x] 缓存文件只从用户明确选定账号目录内的子目录读取；唯一例外是 4.x 密钥推导所需的微信配置目录**文件名**（不读内容、不读进程内存、不跨账号）。索引限制深度/数量并拒绝符号链接；不联网、不补齐云端未下载的原图/原视频。
- [x] 消息体中的 CDN 地址、`aeskey`、`packed_info` 只在子进程内存中作匹配线索，不写入 TXT / JSON / 验证报告 / 事件 / 日志；输出文件名由程序生成，聊天内容里的名称只作展示文本。
- [x] 解码器覆盖明文容器、V0/V1 单字节 XOR、旧版 V2 AES-128-ECB 头 + XOR 尾、微信 4.x V2 `.dat`、4.x 加密表情（AES-128-CBC，key == IV）、wxgf 动图、SILK 语音；4.x 密钥只在本机判定式推导并经缩略图尾部交叉验证；每个结果必须通过魔数与容器结构校验，失败不写坏文件。
- [x] wxgf 动图经本机微信自带解码组件（`VoipEngine.dll`，只读调用、不联网）按帧数分流：**多帧导出为完整 GIF 动画**（失败降级 APNG 动画），静态表情导出 JPEG 首帧；组件不可用时逐级降级，最终保留原始 wxgf 并如实标注。
- [x] 动图输出尾部 24 字节微信私有附加数据按容器结束标记裁剪后再校验；GIF 要求图形控制扩展数量与帧数一致、APNG 要求末尾是完整 IEND chunk，校验失败绝不写坏文件并降级。
- [x] 同一 md5 下 `Thumb/<md5>.thumb`（静态预览）与 `Persist/<md5>`（wxgf 动图原件）并存时，按内容价值优选候选而非按目录遍历顺序取第一个；本人自己发送的多帧动图同样导出完整 GIF，只有本机确实只缓存预览时才如实导出静态图。`size_hint` 降级为弱提示，不再误删体积较大的动图原件。
- [x] 四类状态分别计数：`exported` / `missing` / `failed` / `skipped`，写入每个会话的验证报告与结果 JSON；回读核对每个文件的 sha256 及目录内实际文件数，不一致即中止。
- [x] 严格模式下任一 `failed` 即整体失败并清理 `.tmp`，不产出部分成功结果；非严格模式也必须明确报告 `incomplete` / `partial`，不冒充完整。
- [x] 媒体文件写在会话目录内同样限权的 `media/` 子目录，随 `.tmp` 一起校验通过后原子改名；取消或失败不留半写产物。
- [x] 只读探测脚本 `core/scripts/probe_media.py`：只输出格式统计与 `wechat4` 状态，不读正文、不输出文件名/路径/密钥、不写文件、不联网，用于真机格式校准。

### 如何验证（开发 / CI，不访问真实微信数据）

```powershell
# 1) 构建期准备随包资源（core、离线 wheel、内置 CPython 3.11+）
powershell -File scripts\prepare-wechat-export.ps1 -DownloadPython -Verify

# 2) 单独跑合成测试（138 项：117 项历史基线 + 系统消息 5 + 发现/接龙/断点 16）
powershell -File scripts\verify-wechat-export.ps1

# 等价的直接命令
$py = "$env:LOCALAPPDATA\Convo Insight\wechat-export\venv\Scripts\python.exe"
& $py -B -m pytest -q apps\desktop\src-tauri\resources\wechat-export\core\tests -p no:cacheprovider
& $py -B apps\desktop\src-tauri\resources\wechat-export\core\scripts\export_wechat.py --help
# 3) 只读格式探测（仅在用户主动于真机执行时；CI 不运行）
# & $py -B ...\core\scripts\probe_media.py --db-dir "<账号目录>\db_storage"
```

前端验收：`pnpm --filter @convo/desktop build`（等价于 `tsc --noEmit && vite build`）。
Rust 侧 `cargo check --offline` 在开发机已通过。

### 需要用户在真机上确认的步骤

开发 / CI 的 138 项测试全部使用合成数据，不读取真实微信数据；末尾附一次用户主动触发的真机实测结果。真实导出只能由用户在桌面端
「微信本机导出」页主动勾选授权、选择账号与会话、选择时间窗后触发，一次只处理用户选中的会话。
真机确认项：微信 4.x 已登录且尽量空闲 → 能列出会话 → 导出产生
`聊天记录.txt`、`聊天记录.json`、`验证报告.json` 三个绝对路径，且 `status=complete` 并报告消息数与合并转发展开条数。

若勾选「媒体授权」，真机确认项（2026-11-23 已在本机实测通过）：

1. 先主动运行只读探测脚本，确认 `wechat4.v4_dat_files`、`account_keys_verified`、`wxgf_decoder_available` 三项状态；脚本不读正文、不写文件。
2. 勾选媒体授权并选定类型后导出一次选中会话，确认会话目录内出现 `media/` 子目录，且 TXT / JSON / 验证报告里的 `exported` / `missing` / `failed` 计数与实际文件一致。
3. 若 `failed` 中出现 `key_unavailable` / `v4_key_or_layout_unavailable`，说明该微信版本的 4.x 密钥推导或布局尚未适配；此时应使用严格模式（默认开启）让导出明确失败，而不是接受不完整结果。
4. 确认导出文件中不含任何 CDN 地址 / aeskey，且媒体文件能被看图软件 / 浏览器打开：多帧 wxgf 已转完整 GIF（或 APNG）动画、静态 wxgf 为 JPEG 首帧；SILK 语音在软件内由随包 silk-wasm 本地解码播放（保留 `\x02#!SILK_V3` 头，见下条）。

实测结果（微信 4.2.0.13）：22 条消息中 6 条媒体，`exported=5`（5 个表情包，PNG / JPEG 均可直接打开）、`missing=1`（该图片原图未下载、本机仅留有缩略图）、`failed=0`，验证报告 `status=passed`，回读 sha256 与目录文件数一致。**本机缺失的媒体一律如实记 `missing`**，不会凭猜测产出看似完整的结果；其它微信版本仍需按上述步骤实测。

## 新增：工作台导入与展示媒体附件（2026-11-23）

导出只是把文件写到磁盘；工作台此前只读单个文本、丢弃 `messages[].media`，时间轴与摘要因此只显示 `[图片]` / `[表情]` 文字。本次补齐「目录导入 → 本机媒体库 → 会话/摘要展示」闭环。

- [x] 工作台导入面板支持两种入口：填写导出目录整体导入（桌面端 Rust 命令 `read_export_bundle`），或文件选择器多选「聊天记录.json / .txt + 媒体文件」；微信导出结果页每个会话新增「导入到工作台（含媒体）」一键按钮。
- [x] Rust 目录读取只作用于用户明确给出的目录及其 `media/` 一层：不递归、符号链接解析后必须仍在目录内、扩展名白名单、正文 20 MB / 单文件 32 MB / 总量 64 MB / 最多 200 个文件；只返回文件名、MIME、大小与 dataURL，不写日志、不联网。
- [x] 解析器同时支持导出 JSON 的 `messages[].media` / `metadata.media` 与导出 TXT 的「→ 媒体已导出 / → 媒体：…」清单；媒体清单行不再混进聊天正文；`表情` 独立为 `sticker` 类型。
- [x] 附件按文件名与 `media/xxx` 关联；路径含 `..` 段、非白名单扩展名、非法 dataURL、超大文件一律拒绝；元数据与导出声明数量不一致时给出可见警告。
- [x] 文件本体写入浏览器 IndexedDB 本机媒体库，会话记录 / 摘要 / 同步包 / JSON 备份只保留 `assetId` 与元数据；写入失败时把附件标为不可查看并提示重新导入，绝不显示坏图。删除会话或清空数据时同步清理。
- [x] 会话列表显示 `可查看/总数` 媒体徽标；时间轴在对应消息气泡内渲染图片/表情缩略图，点击可放大预览、下载原文件，音视频与文档提供下载入口；缺失 / 失败 / 未随导入提供的附件分别显示状态卡片。
- [x] 摘要面板新增「会话媒体附件」区块（总数 / 可查看 / 本机缺失统计 + 缩略图 + 定位到原文），`SummaryResult` 增加结构化 `mediaHighlights` / `mediaSummary`，brief 明确提及附件数量；**摘要文本与引用中绝不含 base64 / 文件本体**。
- [x] 关键要点里的 `[图片]` / `[表情]` / `[语音]` / `[视频]` / `[文件]` 占位符直接渲染为内联缩略图，点击可放大、本机缺失时显示状态徽标；`SummaryResult.keyPointMedia` 按 `keyPoints` 索引只存附件引用，`splitKeyPointMedia()` 按出现顺序与类型匹配（表情/图片允许有限互换），匹配不到就保留原文字，绝不错位；旧摘要按 `citations` 与原文片段自动回退关联。
- [x] 恢复文本备份后明确提示媒体需重新导入；`ConsentDialog` 在导入含附件时显示媒体数量与本机保存说明。

### wxgf 多帧动图：完整动画导出（2026-11-23 已实现）

微信 4.x 的表情解密后多为私有 `wxgf` 容器。导出侧先用本机 `VoipEngine.dll` 的
`wxam_dec_getWXGFInfo_5` 读帧数，再用 `wxam_dec_wxam2pic_5` 的第 5 参数首字段选择输出格式：

| 情况 | 输出 | 产物 |
| --- | --- | --- |
| 多帧（`mode=3`） | 完整 GIF 动画，保留全部帧与帧时长 | `.gif` / `format=gif` / `decoder=+wxam2gif` |
| GIF 失败降级（`mode=2`） | 完整 APNG 动画 | `.png` / `format=png` / `decoder=+wxam2apng` |
| 单帧或动画均失败（`mode=0`） | JPEG 首帧 | `.jpg` / `decoder=+wxam2jpeg` |
| 组件缺失 / 版本变化 | 原始 `.wxgf` | JSON 标注「未转码」，界面显示不可预览 |

组件在所有输出尾部附加 24 字节私有数据，`trim_wxam_output()` 按 JPEG EOI / PNG IEND / GIF trailer
裁掉后才做完整性校验；GIF 要求图形控制扩展数量与帧数一致，APNG 要求末尾是完整 IEND chunk。
解码接口在导出子进程中调用并受 32 MiB 输出上限约束，异常一律降级，不猜测后宣称成功。

真机校准（微信 4.2.0.13，9 个 wxgf 样本）：7 个静态表情输出 JPEG；86 帧样本输出
1,032,225 字节 GIF（`gce=86`）、150 帧样本输出 2,335,340 字节 GIF（`gce=150`），
两者 `verify_container=True`。导入工作台后 `.gif` 走 `image/gif` 白名单，
WebView2 的 `<img>` 原生播放全部帧，`关键要点` 内联缩略图同样是动图，前端无需 JS 帧循环。

仍存在的边界：

- GIF 只有 256 色与 1 bit 透明，半透明边缘会劣化；保留 APNG 降级路径，但本机 4.2.0.13 样本未触发。
- 私有 API 只在本机微信 4.2.0.13 实测过，其它版本若接口变化会明确降级并标注。
- 单文件导入上限已与导出侧对齐为 32 MiB、一次导入总量仍为 64 MiB；超限附件会被明确标为「未随导入提供」，不显示坏图。
- 媒体库仍以 dataURL 存储本体（base64 约 +33%），极大的动图会占用更多本机空间；SILK 语音在播放时解码为 WAV（内存中，不写盘），原始 `.silk` 文件按导出字节原样保留。

### 如何验证（合成数据 + 真机导出格式回归）

```powershell
pnpm exec vitest run --pool=threads          # 33 项：原有 13 + 媒体 11 + 引用消息 4 + 缩略图 5
pnpm -r exec tsc --noEmit                    # 全工作区类型检查
pnpm --filter @convo/desktop build           # tsc + vite build
cargo test --offline --manifest-path apps\desktop\src-tauri\Cargo.toml --lib   # 6 项 Rust 单测
cargo check --offline --manifest-path apps\desktop\src-tauri\Cargo.toml
```

真机导出格式回归（只读用户自己已导出的目录，不读微信数据库；文件内容用合成 dataURL 替代）：
JSON 与 TXT 两条路径均解析出 `total=6 / available=5 / missing=1`，分类 `image=1 / sticker=5`，
`media/` 下 5 个 PNG / JPEG 全部按文件名正确关联，无媒体相关警告；摘要生成 6 条媒体引用。
前端渲染与 IndexedDB 媒体库需在桌面端实机确认：导入后会话时间轴出现表情缩略图、点击可放大，
摘要面板出现媒体区块，且「关键要点」中 `[表情]` / `[图片]` 显示为可点击的内联缩略图。

### 补充：修复「选择文件」反复报「位置不可用」（2026-11-23）

根因：本机 Windows「文档」已知文件夹被重定向到 `D:\Users\Administrator\Documents`，而应用导出目录在
`%USERPROFILE%\Documents\WeChat Exports`（C 盘）。WebView2 把 `selectfile.last_directory` 记成 C 盘的会话目录，
系统通用文件对话框却把它解析到 D 盘同名位置，该路径不存在 → 每次点原生 `<input type="file">` 都弹系统级
「位置不可用」；网页侧无法为这个输入框指定初始目录，因此不能靠前端参数修复。

- [x] 桌面端「选择文件」改为应用内「选择导出目录」列表：Rust 命令 `list_export_directories` 只读枚举应用导出根目录的一层子目录（正文文件名 / `media/` 白名单计数 / 修改时间），点选后走 `read_export_bundle`；不打开系统文件对话框，完全不受重定向影响。
- [x] 桌面端「选择备份文件」同样改为应用内列表 `list_backup_files` + 按路径读取 `read_backup_file`（限定 `.json`、≤ 20 MB），避免同一问题在备份页复现；非桌面（浏览器预览）仍保留原生多选输入。
- [x] `read_export_bundle` 增加路径容错：接受文件地址（取其所在目录）；原路径不存在且盘符与 `%USERPROFILE%` 不同时，按同一目录结构在 USERPROFILE 盘重试一次；返回实际解析到的目录供界面回显。
- [x] 目录 / 备份枚举只列一层、跳过符号链接、限制数量、不读正文内容、不联网、不写日志。

验证：`cargo test --offline ... --lib` 6 项（新增目录枚举、盘符容错、备份白名单与读取限制），
`pnpm exec vitest run --pool=threads` 21 项、`pnpm -r exec tsc --noEmit`、`pnpm build:desktop` 全部通过。
真机只读核对：导出根目录列出 1 个会话目录，`聊天记录.json` / `.txt` 齐全、`media/` 有 5 个白名单文件；
错误盘符 `D:\...` 纠正到 `C:\...` 后目录确实存在。**这次新增了 3 个 Rust 命令，必须整包重新安装**，
只替换前端 `dist` 会报「命令不存在」。

## 新增：系统消息 / 引用消息 / 群公告文本解析修复（2026-11-23 19:44 截图反馈）

- [x] 微信 4.x `sysmsgtemplate` 的 `$name$` 变量按 `<link_list><link name="…">` 还原：`link_profile` 用 `<nickname>`、`link_plain` 用 `<plain>`；兼容旧版 `${name}`；变量缺失时保留占位符原文，不编造人名或群名。
- [x] 引用消息署名按 `displayname → chatusr → fromusr` 字段优先级取值，杜绝把 `xxx@chatroom` 群聊 ID 当成人名；有通讯录时用当前备注并保留当时显示名（「当前备注（当时：displayname）」），无通讯录时只用 `displayname`。合并转发里的引用同样生效。
- [x] 群公告 `type=87` 优先取 `<textannouncement>`，缺失时解析 `<announcement>` CDATA 中 `datatype="1"` 的 `<datadesc>`；「请升级微信」占位 URL、缩略 URL 与 CDATA 内的 CDN 地址 / `filekey` 一律不写入导出文件。
- [x] 工作台把 `app_message.quoted_*` 还原成结构化引用块，正文只显示标题；旧导出中的 `[↩ …]` 方括号尾缀不再显示，旧文件里误存的群聊 ID 署名被省略（显示「引用：」）。
- [x] 合成测试覆盖三类 XML 与端到端 `format_message`：`core/tests` 117 项、Vitest 33 项、`tsc --noEmit` 全绿、Rust 6/6 与 `cargo check --offline` 通过；本机只读复算三条真机原始 XML 与微信客户端显示一致。

改动涉及随包 `core/` 与前端 `importService.ts`，**必须整包重新安装**；旧导出目录不会自动变更，需重新导出一次。


## 新增：本机缩略图严格回退（2026-11-23 22:15 截图反馈）

用户截图显示：微信客户端能看到一张 96×210 的地图/行程单长图，工作台导出却写
`[图片]` +「本机缺失 · 云端未下载，未联网补齐」。本机只读核对后确认：

- 原图/中图（`length=55393`）本机确实没有缓存文件；
- 但该会话目录 `msg/attach/<md5(chat_username)>/2026-11/Img/<其它 hash>_t.dat`
  有一份 6197 B 加密缩略图，解出后为 6166 B / 96×210 JPEG，与 XML 的
  `cdnthumblength/width/height` 逐项一致，内容正是截图那张图；
- 缩略图文件名与消息 md5 / CDN fileid 无关，旧 `find_candidates()` 命中 0 个候选，
  于是被误报 `no_local_cache_matched`。云端是否被查询过？没有：软件从不联网。

- [x] `extract_hints()` 收集 `cdnthumblength` / `cdnthumbwidth` / `cdnthumbheight`。
- [x] `thumbnail_candidates()` 只枚举 `build_cache_index` 已索引的、本会话目录下
  `Img/*_t.dat`；`match_thumbnail()` 要求解密成功、明文长度相等、容器完整、宽高相等，
  三项元数据缺一即不回退，绝不跨账号扫描或靠体积近似猜测。
- [x] 只在图片消息主候选为空时回退；本机若有按消息 md5 命名的原图，原图优先。
- [x] 导出条目带 `thumbnail: true`、`+thumbnail` decoder 与「仅本机缓存的缩略图」note；
  JSON / TXT / 验证报告 / 前端（「仅缩略图」角标、预览提示、下载文案）都明确标注，
  绝不冒充原图。TXT 导入端同步支持新后缀，附件行不会掉进聊天正文。
- [x] 合成测试：`core/tests` 110 → 117 项（新增 `test_thumbnail_fallback.py` 7 项）；
  前端 Vitest 28 → 33 项（新增 `tests/unit/thumbnail.test.ts` 5 项）；
  真机只读端到端：6166 B / 96×210 JPEG、`thumbnail=true`、`verify_media_files` 通过。

## 修复：系统消息按微信原生格式显示 + 发送方误报（2026-11-23 23:07 截图反馈）

截图证据：微信客户端里「你修改群名为 …」「"徐源～"修改群名为 …」「"徐源～" 撤回了一条消息」
都是居中灰色小字一行；工作台却显示成带头像、时间、「修改群名」徽章的普通气泡，
或「系统 · …」灰底胶囊，并弹出「4 条消息的发送方未能解析」。

根因：系统提示在微信数据库里没有发送人账号（不是解析失败），却被计入
`unresolved_sender_count`；前端又仅用「系统/通知/撤回」字样猜类型，导致「修改群名」等
被当成普通成员消息渲染。4 = 3 条改群名 + 1 条撤回。

- [x] 导出核心对 10000/10002 写 `is_system: true` + `system_event`，元数据加 `system_message_count`。
- [x] `count_unresolved_senders()` 只统计无账号、非系统、sender≠系统的成员消息；旧导出用 sender=系统 兼容。
- [x] 前端 16 个系统事件标签 + 显式标记 + `local_type` 三重识别，覆盖 JSON / 合并转发 / TXT 导入路径。
- [x] 时间轴系统消息：居中灰字、只有正文，无头像 / 时间 / 徽章 / 「系统 ·」前缀 / 胶囊底色；时间在 title 里。
- [x] 合并转发内的系统提示同样按微信样式显示。
- [x] 警告改为按实际片段统计；4 条系统提示不再出现「发送方未能解析」；真正未解析的成员消息仍如实提示。
- [x] 合成测试：`core/tests` 122 项、Vitest 42 项、`tsc --noEmit` 全绿。

**必须整包重新安装**；旧导出目录不会自动改写，但用新版重新导入旧文件也能立刻消除误报并统一显示，
想让导出文件本身带上 `is_system` 标记则需重新导出一次。

## 0.3.0 验收：本机任务中心 + 本地 MCP + 导出四项增强（2026-11-24）

版本号已从 0.2.0 统一升到 0.3.0；`updates/manifest.template.json` 的 `version` / `url` 同步。

### A. 软件内任务中心

- [x] `TaskItem` 有 id、状态机（open / done / void）、绝对截止日期、负责人、清单、
      原文照抄来源、去重指纹与创建 / 更新 / 完成时间戳；作废必须填原因。
- [x] 8 个本地任务工具（列清单 / 查未完成 / 查已完成 / 搜任务 / 新建 / 完成 / 作废 / 改期）
      均有 JSON Schema 与统一 dispatch；去重三查、相对日期转绝对日期、只读 todos 提升、
      衔接校验都有实现，零网络请求。
- [x] Snapshot v2 自动迁移 v1 且不丢会话与摘要；v1 备份补空任务数组；
      结构不完整的记录 / 任务一律拒绝恢复；备份文件含 tasks。
- [x] Rust 与本机的 `tasks.json` 路径规则一致，`taskStore.mergeTasks()` 按 id + updatedAt
      取较新版本，本地较新不被远端旧状态回退，远端新增项不被覆盖；写入走 `.tmp` 原子替换。
- [x] UI：任务中心 Tab、统计卡、新建 / 完成 / 作废 / 改期 / 搜索 / 清单筛选 / 定位原文、
      摘要「加入待办」全部接通。
- [x] 合成测试：`tests/unit/task-tools.test.ts` 16 项 + `tests/unit/task-store.test.ts` 7 项。

### B. 本地 MCP stdio server

- [x] `mcp/server.mjs` 实现 JSON-RPC 2.0 stdio：`initialize` / `tools/list` / `tools/call` /
      `ping` 与通知静默；`tools/list` 返回 8 个工具；未知工具返回明确提示而非崩溃。
- [x] 与桌面软件共享同一份 `tasks.json`，每次调用重读最新文件，写操作落盘；
      端到端验证跨进程「建任务去重 → 完成 → 状态回读 → 原文引用仍在」。
- [x] 代码路径中没有任何 HTTP / WebSocket / fetch 调用，不需要账号 / 令牌，
      不读取聊天记录与媒体文件；配置样例只是样例，未写入用户任何 MCP 配置。
- [x] TS 与 mjs 两侧的工具清单、Schema、哈希、标题归一化、去重指纹、相对日期解析逐项一致
      （`tests/unit/task-mcp.test.ts` 5 项）。

### C. 微信本机导出四项增强

- [x] `type=53` 群接龙解析三段取最长、按编号拆条目、不改写原文、丢弃小程序跳转 URL；
      `<!DOCTYPE>` / `ENTITY` 拒绝、超大卡片限长。
- [x] 增量断点状态文件只存会话 ID / 水位 / 已知会话，坏文件按无断点处理；
      `--resume` 首次只取 60 分钟，后续按最早水位回退（默认 180 分钟），回退值必须为正整数。
- [x] 全量会话发现每次重枚举消息表、新会话自动纳入、空结果不产出空目录；
      `--list-chats --with-activity` 只读元数据并按活跃度排序。
- [x] 关键词补盲只把命中会话纳入导出并报告命中数，不与 `--list-chats` 同用；
      新 CLI 参数互斥 / 依赖关系在读取本机数据前校验。
- [x] Rust / 前端协议与 UI 控件、事件标签、发现结果展示同步；路径与参数做安全校验。
- [x] 合成测试：`core/tests/test_discovery_and_solitaire.py` 16 项，合计 138 项全绿。

### 全量回归

- [x] Python `core/tests` 138 passed；Vitest 70 passed / 12 files；
      桌面端 / agents / shared `tsc --noEmit` 0 错误；`cargo check` 通过。
- [x] `resources` 与 `target/debug`、`target/release` 的 core 脚本 / 测试 / 操作文档三份副本一致。
- [ ] 真机确认（需用户主动触发）：在微信 4.x 已登录且空闲时，勾选「增量断点」导出一次、
      再隔几分钟导出第二次，确认只补增量且新会话被发现；填关键词后确认命中会话被纳入。

## 0.3.0 补充验收：数据来源联动、选项记忆与全格式附件（2026-11-24）

### A. 数据来源与授权联动

- [x] 每次成功导出写入本机导出记录（仅时间 / 计数 / 路径，无正文与媒体字节）；
      「数据来源与授权」页展示最近一次统计与已导入会话数。
- [x] 授权页可跳转到导出页、打开最近导出目录、重新导入最近导出、打开历史目录；
      「清除本地数据」同时清除导出记录与选项记忆。
- [x] 记录读写有格式校验与坏数据降级，localStorage 不可用时不影响导出本体。

### B. 导出选项记忆

- [x] 账号目录 / 会话选择 / 时间窗 / 增量回退 / 关键词 / 媒体授权与类型等即时持久化；
      重开页面自动回显，已记住的账号优先于自动检测。
- [x] 提供「恢复默认」清空记忆；记忆数据不含聊天正文、媒体字节、密钥或令牌。

### C. 视频与全格式附件

- [x] 核心识别 MP4/MOV、AVI、MKV/WebM、FLV、MPEG-TS、MP3、FLAC、TAR 等容器；
      非 `.dat` 文件/视频类未知格式按原样导出并标注未做内容级解析；加密 `.dat` 仍拒绝猜测。
- [x] `local_type=49` 视频分享 / 视频号卡片也尝试抽取本机缓存线索。
- [x] Rust 与前端放行压缩包 / 文档 / APK 等格式，拒绝可执行与脚本；
      大于 32 MiB 的视频按本机路径呈现为可点击卡片，不用 base64 整批进内存。
- [x] `open_local_path` 用独立 argv 调用系统程序，路径先 canonicalize，不写日志。
- [x] 摘要内联媒体标记支持视频 / 文件，时间轴与关键要点均可打开。

### D. 打开导出文件夹

- [x] 导出按钮右侧新增按钮：本次结果目录 → 上次导出目录 → 环境默认根目录 → 输入目录；
      无目录时明确提示。

### 全量回归

- [x] Python `core/tests` 144 passed；Vitest 75 passed；Rust `commands::file` 7 passed；
      `tsc --noEmit` 0 错误；三份 core 副本一致。
- [ ] 真机确认（需用户主动触发）：导出一个带视频和其它附件的会话，确认媒体目录内文件齐全，
      在时间轴点击视频能用系统播放器打开，授权页显示统计并能打开目录 / 重新导入。

## 新增：语音转写改用中文专用引擎（2026-12-10，川渝口音）

### 为什么换

用户对比截图显示：同一条 2 秒语音，微信自带转写是「我这边太卡了。」，本机 faster-whisper
（large-v3-turbo）输出「我這邊才卡了」——既错字又出繁体。turbo 的解码器只有 4 层，
对 1~3 秒的川渝口音短句经常把实词听错（「先吃饭」听成「去换」）。

先确认过「借微信的转写」不可行，三条路全断：

- `db_storage/message/media_*.db` 的 `VoiceInfo` 只有 `chat_name_id / create_time / local_id /
  svr_id / voice_data / data_index`，没有转写文本列；
- 语音消息行（`local_type=34`）所有字段里没有中文字符串，转写结果不落盘；
- 客户端只带 `WeChatOcr.bin`，没有本地语音模型；转写由服务端完成，走加密私有协议。

### 改了什么

- `sidecars/asr/transcribe.py` 新增 `sherpa-onnx` 引擎（Paraformer 优先，SenseVoice 兜底），
  `--engine auto|paraformer|sensevoice|whisper` 可显式指定；模型缺失时**不报错，自动回落 whisper**。
- `resolve_engine` 的顺序是 Paraformer → SenseVoice → whisper，模型目录里没有对应文件夹就跳过。
- 长音频按能量最低点切段（每段 ≤ 25 秒，切口不重叠不断档）；短语音整段一次解码。
- 退化保护：输出不足每秒 1.2 字时（实测 1.9 秒语音被解成单个「我」）自动换另一个中文引擎重试，
  两边都退化则保留原结果，不会把正常短语音判成空。
- 补句末标点（Paraformer 不出标点）；whisper 路径加简体中文 `initial_prompt`，修繁体输出。
- `requirements.txt` 增加 `sherpa-onnx>=1.12`。

### 验证

- 11 条真实微信语音（易丙君会话，含川渝口气）三引擎对照：
  「我这边太卡了」「幺儿到家没」「你睡了没」「到你宿舍没得」由 Paraformer 正确识别，
  「到屋哒」由 SenseVoice 正确识别——按整句取优，所以做了退化互备。
- 单条耗时：whisper 8.0~9.2 秒 → Paraformer 1.6~2.6 秒。
- `python sidecars/asr/test_transcribe.py` 25 passed（新增模型目录、引擎选择、退化判定、标点、切段用例）。
- 便携版 `F:/Convo Insight\_up_\_up_\_up_\sidecars\asr\transcribe.py` 已同步，哈希与源码一致。

### 已知限制

- 川渝口音里 f/h、ch/q 的混读（「吃饭」→「换」）本地 228MB 模型仍会错，微信云端大模型才稳；
  这类错误需要用户手工改字，不做无依据的自动替换。
- 中文模型需用户自备：`<模型目录>/paraformer-zh/` 或 `sense-voice/`，各含 `model.int8.onnx` 与 `tokens.txt`。
