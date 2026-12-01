# 运行参数与故障定位

## 安装位置

`scripts/setup.ps1` 默认把环境建在 `%LOCALAPPDATA%/wechat-chat-export/venv`，与 skill 源码分开。可通过 `-Python` 选择解释器，通过 `-CacheDirectory` 指定环境目录。普通导出只安装 `requirements.txt`；`-WithTests` 另外安装测试依赖并运行合成测试。

模块位于 `scripts/vendor/`。不要改用不明镜像或自动下载旧二进制来替换读取模块。

## 选择群聊或好友

```powershell
& $taskPython -B $taskExporter --list-chats '讨论'
& $taskPython -B $taskExporter --chat '项目讨论群' --minutes 60
& $taskPython -B $taskExporter --chat '张三' --all-history
& $taskPython -B $taskExporter --chat '12345@chatroom' --chat 'wxid_example' --minutes 60
```

名称和 ID 均为示例。`--list-chats [关键字]` 只查询联系人及消息表元数据，不查询正文，不生成文件；省略关键字则列出可识别的本机会话。候选包含 `name`、`type`（`group`／`private`）和 `username`，后者可直接传给 `--chat`。

`--chat` 优先精确匹配会话 ID，其次匹配完整群名、好友备注、昵称或微信号，名称匹配忽略大小写。名称重名或只有模糊匹配时返回 `status=needs_selection`、候选和退出码 2；选定准确 ID 后重试。联系人中存在但没有本机消息表的会话不作为可导出候选。无法映射的消息表数量会在列表结果的 `unmapped_table_count` 中报告；已知准确 ID 时仍可尝试显式指定。

联系人名称优先备注、昵称、微信号，无法解析时用原 ID。群内发言人通过各分片自己的 `Name2Id` 映射到联系人名称，不跨分片套用数字 ID；暂不读取群内专属名片。未知发送方保留本地 ID，计入 `unresolved_sender_count`。修改群名、撤回等系统提示（`local_type=10000/10002`）在微信里本来就没有发送人账号，导出时标 `is_system: true` / `system_event`，**不计入** `unresolved_sender_count`；系统提示条数另见 `system_message_count`。工作台把这些提示按微信原生样式渲染为居中灰字纯文本。

可重复 `--chat` 选择多个会话，每个会话分别写出文件。省略会话参数仍默认文件传输助手，兼容旧调用。无需进行任何转发。

## 选择时间和输出目录

- `--minutes N`：以脚本开始时刻为结束，向前 N 分钟；N 必须为正整数。省略时默认 60。
- `--start ISO --end ISO`：明确的左闭右开时间窗。
- `--start ISO`：从指定开始时间至执行时刻。
- `--all-history`：所选会话在本机保存的全部历史，时间窗从 Unix 起点至执行时刻；不能和 `--minutes`、`--start`、`--end` 混用。
- 时间不含偏移时按 UTC+08:00 解释；包含偏移时保留其实际时刻，输出统一为北京时间。
- `--output-root PATH`：在该目录下创建带时间和随机后缀的新目录，避免覆盖旧结果。默认是用户目录下的 `Documents/WeChat Exports`。

先验证参数，再读取任何本地微信内容。`--end` 不能单独使用，也不能与 `--minutes` 混用。

## 媒体导出（默认关闭，必须显式开启）

默认行为与早期版本完全一致：图片（类型 3）、表情（47）、语音（34）、视频（43）、文件附件（49 的文件卡片）只保留类型与可解析描述，不复制文件本体，验证报告写 `media_files_exported: false`。导出媒体会扩大处理范围，界面上必须重新勾选专用授权后才可开启。

```text
--include-media                     显式开启本机已缓存媒体的导出
--media-kinds image,sticker,voice,video,file   只导出指定类型（缺省为全部）
--strict-media                      任一媒体提取失败即整体失败，不产出部分成功结果
```

`--media-kinds` 与 `--strict-media` 只能与 `--include-media` 一起使用；类型名不在白名单内会在读取任何本机数据前报参数错误。开启后，每个会话目录下的 `media/` 子目录沿用 `0700 + icacls` 限权，文件名全部由程序生成（`<序号>_<sha256 前 12 位><扩展名>`），聊天内容里的文件名只作为 JSON 里的展示文本，绝不参与路径构造。

每条媒体消息在 JSON 里记录 `status`：`exported`（已通过完整性校验落盘）、`missing`（本机无已缓存文件，不联网补齐）、`failed`（解密/校验失败，不写坏文件）、`skipped`（类型未选中）。验证报告 `media` 汇总这四类计数与失败原因，并回读核对每个声明文件的 sha256 与目录内实际文件数；不一致即中止，`.tmp` 目录会被清理。TXT 里只追加媒体状态与相对路径。

同一个内容 md5 可能匹配到多个缓存文件：微信 4.x 会把同一个表情存成 `business/emoticon/Thumb/<md5>.thumb`（静态预览 PNG/JPEG）与 `business/emoticon/Persist/<md5>`（wxgf 动图原件），而缓存目录的遍历顺序并不固定。提取时先只读解密全部候选并按内容价值重排：已是标准可播放容器（GIF / APNG / 动画 WebP）的原件最优先，其次是 wxgf 动图原件，再次是其它原件，最后才用 Thumb 静态预览兜底；`size_hint` 仅作弱提示，不再因体积与预览不同而丢弃动图原件。因此本人发送与接收的多帧动图都会导出完整动画，只有本机确实只缓存了静态预览时才如实导出预览。

图片另有一条严格回退：4.x 的中图/原图未下载时，会话目录 `msg/attach/<md5(会话名)>/<月份>/Img/*_t.dat` 往往仍留有缩略图，而它的文件名与消息 md5 / CDN fileid 无关，`find_candidates` 永远命中不了。仅当主候选为空、且 XML 同时给出 `cdnthumblength` / `cdnthumbwidth` / `cdnthumbheight` 时，才枚举**该会话目录**内的 `_t.dat`：解密后必须明文长度等于 `cdnthumblength`、容器结构完整、宽高与声明完全一致，三项同时成立才认定是同一张图。导出条目带 `thumbnail: true` 与「仅本机缓存的缩略图」说明，TXT 也带「仅本机缩略图」后缀；绝不把缩略图冒充原图，绝不靠体积近似猜测错配，也不跨账号扫描。本机连缩略图都没有时才记 `missing`。

解码器覆盖微信 3.x 与 4.x：明文容器、V0/V1 单字节 XOR、旧版 V2（AES-128-ECB 头 + XOR 尾）、微信 4.x 的 V2 `.dat`（15 字节头 + AES-128-ECB 段 + 单字节 XOR 尾段）、4.x 加密表情（AES-128-CBC，key == IV，PKCS7）、wxgf 动图、SILK 语音；全部通过合成数据测试。

微信 4.x 的账号级密钥只在本机判定式推导：仅枚举 `%APPDATA%/Tencent/xwechat/net*/kvcomm/` 下 `*.statistic` 的**文件名**取得账号 seed（不读文件内容、不读微信进程内存、不联网），再用该账号内真实的 `.dat` / 表情缓存解出已知容器头验证，并用 `_t.dat` 缩略图的 JPEG 尾部反推 XOR key 做交叉验证；任何一步不成立都不采用该密钥，媒体如实记 `key_unavailable` / `v4_key_or_layout_unavailable`，不猜测、不伪造。

解密后若为微信私有 `wxgf` 容器，会调用本机已安装的微信自带解码组件 `VoipEngine.dll`（只读调用，不写微信安装目录、不联网）：先用 `wxam_dec_getWXGFInfo_5` 读取帧数，**多帧动图优先导出完整 GIF 动画**（失败降级 APNG），静态表情仍转 JPEG 首帧。组件输出尾部带 24 字节私有附加数据，会按容器结束标记裁掉后再做完整性校验；组件缺失或版本变化时逐级降级，最终保留原始 `wxgf` 并在 JSON 里标注「未转码」。SILK 语音保留原容器、不转码。真机可先跑只读探测确认 4.x 布局与密钥状态：

```text
<venv>/Scripts/python.exe -B scripts/probe_media.py --db-dir "<账号目录>/db_storage"
```

该脚本只输出格式统计（文件数、扩展名/魔数分布、解码器命中数）与 `wechat4` 段（V2 `.dat` 数量、账号密钥是否验证通过、wxgf 解码组件是否可用），不读数据库、不读聊天正文、不输出文件名/路径/密钥、不写文件、不联网。`account_keys_verified=false` 时应保持严格模式，媒体会如实记为 `missing` / `failed`；此时不要关闭严格模式去伪装成功。

密钥与消息体中的 CDN 地址、`packed_info` 只在导出子进程内存中使用；不写入 TXT、JSON、验证报告、事件或日志。缓存文件只从用户明确选定账号目录内的子目录读取；唯一例外是密钥推导所需的微信配置目录**文件名**（不读内容、不读进程内存、不跨账号）。索引限制深度与文件数并拒绝符号链接，不扫描其它账号或磁盘位置。**只存在云端、本机未点开下载过的原图/原视频无法导出**；本机只有缩略图时按上述三项严格校验后导出并标注 `thumbnail`，完全没有缓存才记为 `missing`；商店表情还涉及版权，不做自动补齐。

## 系统消息、引用与群公告的文本解析

系统消息（`local_type=10000`）在微信 4.x 里可能是模板而非最终文本：`<sysmsg type="sysmsgtemplate">`
的 `<template>` 使用 `$name$` 占位，真实值在 `<link_list><link name="…">`：
`link_profile` 取 `<member><nickname>`（缺失才用 `<username>`），`link_plain` 取 `<plain>`。
解析时按 link 的 `name` 属性建立变量表再替换，同时兼容旧版 `${name}`；变量查不到时保留占位符原文，
不猜测、不静默丢弃。修改群名、撤回等提示因此与客户端显示一致。

引用消息（`type=57`）的 `<refermsg>` 中，`fromusr` 在群聊里常是 `xxx@chatroom` 群 ID，
`chatusr` 才是被引用人的账号，`displayname` 是导出当时的显示名。解析按
`displayname` → `chatusr` → `fromusr` 的**字段优先级**取值，绝不按 XML 文档顺序取第一个匹配标签；
群聊 ID 一律不作为署名。若调用方提供通讯录名称解析器，则优先用当前备注，并按
「当前备注（当时：displayname）」同时保留两者；无解析器时只用 `displayname`。
导出 JSON 的 `app_message.quoted_sender` / `quoted_content` 是结构化字段，供工作台渲染引用块。

群公告（`type=87`）的 `<url>` 是「请升级微信」占位链接，不是公告内容。正文优先取
`<textannouncement>`；缺失时解析 `<announcement>` CDATA 里的 `group_notice_item`，
只取 `datatype="1"` 的 `<datadesc>` 文本。升级链接、缩略 URL 以及 CDATA 内的 CDN 地址、
`filekey` 等访问材料一律不写入 TXT / JSON / 验证报告。

## 账号与版本

默认从微信本地配置定位 `xwechat_files`。若没有自动定位成功，可传入：

```text
--db-dir D:\WeChatData\xwechat_files\已选择的账号目录\db_storage
```

这是目录结构示意，实际路径以用户设备为准。存在多个账号目录时不要静默选择第一个；根据用户给出的账号确认路径，再传 `--db-dir`。

实时读取需要正在运行且已登录的 `Weixin.exe`。读取模块先尝试 Windows 4.1+ 的运行时对象扫描，再尝试旧版的只读扫描。主程序不调用 `capture-experimental`，也不调用第三方工具的默认文件写出流程。

## 成功与受限结果

联系人库及每个非空消息分片必须完成材料校验、已提交 WAL 合并、全部页 HMAC 认证以及 SQLite `quick_check`。程序先建立会话目录，解决名称歧义，再只查询选定会话的表和时间窗。逐个分片打开以限制内存占用，目录检索与正文读取分别取得快照。未获得某个分片的材料时中止，不能把其余分片当作完整导出。

联系人库不存在时，可使用可识别的原会话 ID，列表结果标注 `contacts_available=false`；联系人库存在但材料缺失、结构不符或认证失败时应中止。多人同名、缺少本机消息表或无匹配时间记录不应触发其他会话的全文读取。

合并转发必须包含可解析的 `recorditem`，声明条数与实际条数必须相同。TXT 应包含每一条正文及引用，JSON 需能重新读取并得到相同数量。

`status=complete` 表示上述范围内的处理和最终文件检查完成。空结果表示本机在该窗口内没有匹配消息，不代表其他设备没有记录。只有卡片预览、缺少转发明细或解析失败时不能声称完整展开。

## 常见失败

| 现象 | 处理 |
|---|---|
| 找不到微信数据目录 | 核对数据存放位置，使用明确的 `--db-dir` |
| 检测到多个账号 | 让用户选择目标账号，不导出其他账号 |
| 名称重名或仅有模糊匹配 | 从候选中选定目标，再用准确会话 ID 导出 |
| 没有找到指定群名／好友 | 先搜索会话列表；检查记录是否已同步至电脑、名称是否变化 |
| 没有可验证材料 | 核对登录状态、账号路径、权限与客户端版本 |
| 页认证或 SQLite 检查失败 | 保留失败说明，先核对格式及版本适配 |
| 主库与 WAL 持续变化 | 微信空闲时重试一次，仍不稳定则报告受限 |
| 转发条数不一致或缺少明细 | 明确指出该条记录未完整解析，不能只交付预览摘要 |
| 目录权限设置失败 | 在写入聊天文件前停止，使用用户可写的位置 |

真实数据库、密钥和正文不用于测试或公开问题复现。提交问题时提供版本、状态和错误类别即可。

## 0.3.0 新增：接龙、断点、全量发现与关键词补盲

以下能力都必须由用户主动触发，且仍然只作用于用户明确选择的本人账号目录。

| 参数 | 作用 |
|---|---|
| `--resume` | 持久增量断点：首次只取最近 60 分钟；之后从「所有已导出会话里最早的水位 − 回退窗口」继续 |
| `--overlap-minutes N` | 断点回退窗口，默认 180 分钟，覆盖微信分页 / 乱序写入导致的迟到消息；必须为正整数 |
| `--state-file PATH` | 断点文件路径，缺省 `<输出根目录>/.convo-export-state.json`；文件只存会话 ID 与水位时间戳 |
| `--all-chats` | 全量会话发现：每次重新枚举本机会话消息表并导出全部会话，新群自动纳入，空结果会话不产出空目录 |
| `--message-keyword 关键词` | 正文关键词补盲：可重复或逗号分隔，命中会话自动纳入本次导出；不能与 `--list-chats` 同用 |
| `--with-activity` | 仅与 `--list-chats` 同用：附加各会话最后消息时间戳并按活跃度排序，只读元数据 |

`--chat` / `--list-chats` / `--all-chats` 三者互斥；`--minutes` / `--start` / `--all-history` / `--resume`
四者互斥；`--end` 只能跟 `--start`。断点状态文件损坏或版本不符时按「无断点」处理，绝不因它阻断导出。

`type=53` 群接龙：微信把「#接龙 + 主题 + 编号条目」放在 `<title>`，部分版本改放
`<solitaire>/<solitaireinfo>/<content>` 或 `<des>`。解析器三段都取、选最长的一段，
按「1. xxx」拆出 `solitaire_items` 与 `solitaire_item_count` 便于统计人数，但**不改写原文**；
拉起小程序的跳转 URL 不是可校验的阅读正文，与群公告的升级链接同样不写入 TXT / JSON / 验证报告。
卡片 XML 出现 `<!DOCTYPE>` 或 `<ENTITY>` 一律拒绝解析，超大卡片有长度上限。

关键词补盲会在结果元数据里报告 `keywords`、`keyword_hits`、`keyword_matched_chats`；
全量发现 / 断点会报告 `new_chats`、`new_chat_count`、`known_chat_count`、`overlap_minutes`、
`state_file` 与 `first_run`。这些都是计数与路径，不含聊天正文。

桌面端「微信本机导出」页对应控件：时间窗多一项「增量断点（0.3.0）」并可调回退分钟数，
另有「自动发现全部会话」「把新会话纳入」「正文关键词补盲」开关与输入框；
列会话时可勾选「按活跃度排序」。事件流新增 `keyword_scan_done` 与 `discovery_ready` 两类提示。

## 本次补充：视频与各类文件的抽取边界

- 视频容器新增 AVI / MKV / WebM / FLV / MPEG-TS，音频新增无 ID3 的 MP3 帧同步与 FLAC，
  压缩包新增 TAR；原有 MP4/MOV、SILK、AMR、ZIP 家族等识别保持不变。
- 「文件」与「视频」类的普通缓存文件（后缀不是 `.dat`）在魔数都不匹配时，
  可按二进制原样导出：沿用缓存文件自身扩展名，记录 sha256 与原始字节数，
  在 `note` 中明确标注「未做内容级解析」。加密 `.dat` 永远不进入这条路径，
  没有可用密钥时仍记为 failed，不用猜解释放不可信数据。
- `local_type=49` 的文件卡片、视频分享与视频号卡片都会尝试抽取本机缓存线索；
  线索只在内存里，不写入 JSON/TXT/验证报告，也不要把 CDN URL 当本地文件。
- 导入端对大于 32 MiB 的媒体只保留本机路径，界面显示文件卡片并调用系统程序打开；
  文件本体仍留在导出目录 `media/` 内，未复制到 IndexedDB。
