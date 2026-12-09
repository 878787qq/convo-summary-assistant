# 手机录音输入与语音识别方案

> 产品口径：桌面端是唯一客户端。手机只作为**录音与文件来源**，不再有独立的移动 App 或 Web/PWA 端。
> 微信桥接助手属于桌面端能力，完整保留，不在本次收敛范围内。

## 1. 目标和现状

### 1.1 要解决的问题

用户的主要录音场景在手机上：面谈、会议、课堂、通话（免提）、随手备忘。桌面端不开发移动客户端，因此需要一个低成本、合规的通道，把手机录的音交给桌面端做转写和摘要。

### 1.2 现状（P0/P1 已完成，P2 待定）

| 组件 | 当前状态 |
| --- | --- |
| `sidecars/asr/transcribe.py` | P0 起真实调用 faster-whisper，模型/依赖缺失明确报错，不再 mock；P1 起输出 stderr 进度并做启发式说话人分段 |
| `apps/desktop/src-tauri/src/commands/sidecar.rs` | P0 起 `run_asr` 真正调用 sidecar；P1 起增加 ffmpeg 预处理、取消、进度事件、缓存清理 |
| 桌面导入页 | P1 起「录音文件转写」面板：路径输入、合规勾选、进度条、取消、说话人校对、导入为会话 |
| `bridge/bridge.mjs` | 支持文本、图片、入站文件旁路；**语音消息仍未接**（P2） |
| 微信导出 | SILK 语音原样导出；随包 ffmpeg 无 SILK 解码器，需先转成通用格式（见 3.5） |

「手机录音 → 转写 → 摘要」链路在 P1 已端到端打通（限制见 3.5 的格式边界）。

## 2. 输入通道：手机录音怎么进桌面

### 2.1 通道对比

| 通道 | 用户操作 | 合规性 | 实现成本 | 结论 |
| --- | --- | --- | --- | --- |
| A. 手动文件传输 | 手机录音 App 录完 → 微信文件传输助手 / QQ / 数据线 / 系统分享 → 桌面端「选择文件」导入 | 高：完全由用户主动触发 | 低：现有导入入口已支持 mp3/m4a/wav | **P0 必做** |
| B. 微信桥接助手发语音 | 手机微信对助手发一条语音 → 桥接层落盘 → 走同一 ASR | 中高：需用户主动发送，且不能监听群聊 | 中高：要扩桥接协议 | **P2** |
| C. 桌面端局域网临时上传页 | 桌面端开一个仅监听本机/局域网的临时服务，手机浏览器选文件或录音上传 | 中：仅限家庭网络、一次性令牌 | 中 | **P3 可选** |
| D. 云盘中转 / 公网服务 | 自动同步到云 | 低：违反本地优先 | 高 | **不做** |

**明确不做**：重建移动 App、重建 Web/PWA、后台静默录音、系统级通话拦截、监听群聊语音。

### 2.2 推荐的默认体验

P1 起在导入页提供「录音文件转写」面板：用户把手机录音文件放到电脑上，粘贴完整路径即可。界面在转写前显示：

- 文件名、大小、时长、格式；
- 「仅在本机处理，不上传」的处理位置说明；
- 合规提示：「请确认录音已取得通话方同意」；
- 「开始转写」按钮，未确认前不启动任何处理。

这样最快打通链路，也最符合现有隐私边界。

## 3. 语音识别方案

### 3.1 处理流水线

```
手机录音文件
  → 格式探测（白名单：m4a/mp3/wav/ogg/flac/opus/amr/wma；SILK 见 3.5）
  → ffmpeg 本机预处理（统一 16 kHz、单声道、16-bit PCM WAV）
  → VAD 分段（faster-whisper 自带 vad_filter）
  → faster-whisper 本地转写（CPU int8）
  → 时间轴片段（start/end/text/说话人标签）
  → 用户校对与说话人标注
  → 进入现有摘要 / 待办 / 知识库问答流水线
```

项目已随包内置 ffmpeg（约 105 MB），预处理不需要新增依赖。

### 3.2 引擎与模型

**2026-12-08 选型调研结论**（公开评测数据；不同测试集口径不同，只作量级参考，不做跨表排名）：

| 场景 | 结论 | 数据 |
| --- | --- | --- |
| 中文 | Whisper 已非最优，Qwen3-ASR / FunASR 明显领先 | 同源 617 句实测 CER：Qwen3-ASR 1.7B 4.9% < Fun-ASR Nano 5.4% < Whisper turbo 9.1%；AISHELL-2 上 Qwen3 2.71% vs Whisper turbo 6.01% |
| 英文 / 多语种 | Whisper large-v3-turbo 仍是第一梯队 | LibriSpeech WER：turbo 1.96% < Parakeet 2.5% < SenseVoice 3.25% < Whisper small 3.95% |
| 真实会议（含专名） | 所有模型错误率涨约 5 倍，热词表比换模型更有效 | turbo 11% / medium 9% / small 15%；FunASR 原生支持热词，Whisper 只能靠 `initial_prompt` |
| 本机硬件 | RTX 3050 Laptop 4GB + i5-11260H + 15.7GB | turbo INT8 约 1.5GB 显存可跑；SenseVoice 0.25–0.45GB；Qwen3-ASR 1.7B 峰值约 3.9GB，**临界，不建议** |

**默认选择**：faster-whisper **large-v3-turbo + INT8**，默认 `device=cpu`。实测 `device=auto` 在本机检测到 RTX 3050 后会走 CUDA，但 pip 包不含 cublas/cudnn，缺 DLL 直接失败；所以默认走零外部依赖的 CPU，需要 GPU 的用户装好运行库后用 `CONVO_ASR_DEVICE=cuda` 显式开启。它在 4GB 显卡上仍有余量、99 语种、生态成熟；中文弱点留待后续 FunASR/SenseVoice 双引擎 + 热词表补，而不是换成跑不动的 Qwen3-ASR。

- 引擎：faster-whisper，INT8、默认 CPU，复用 `sidecars/asr/transcribe.py`。
- 默认模型：`large-v3-turbo`（约 1.6 GB）。P0 只提供这一种，避免配置面过多。
- 模型分发：**不随安装包内置**。安装包已 66 MB，再塞模型会让下载体积失控。首次使用时用户主动触发下载到 `%LOCALAPPDATA%/Convo Insight/asr/models/`，下载前显示体积与来源；也支持手动放置模型后离线使用。
- 模型目录可换盘（**已固化到配置**）：录音转写面板里「模型目录」可直接改，保存后写入 `%APPDATA%/Convo Insight/asr-config.json`（`{"modelDir": "D:\\ConvoData\\asr-models"}`），Rust 与 Python 两侧都读这份配置，重启仍生效。优先级：**设置页配置 > `CONVO_ASR_MODEL_DIR` 环境变量 > 默认目录**。C 盘紧张时（实测只剩 634 MB 时 1.6 GB 模型下载必失败）在界面上把目录指到 D 盘即可，不必再配环境变量。保存时会建目录并做写入探测，只读目录当场报 `ASR_DIR_NOT_WRITABLE`；换目录后旧目录的模型不会自动搬走，需重新下载或手工复制 `models` 文件夹。
- 模型不可用时的行为（P0 已修）：旧的 `mock_segments()` 已删除。sidecar 现在只输出两种结果——`status: ok` 带真实片段，或 `status: error` 带 `ASR_MODEL_MISSING` / `ASR_DEPENDENCY_MISSING` / `ASR_AUDIO_MISSING` / `ASR_TRANSCRIBE_FAILED`。默认禁止联网下载，只有 `asr_prepare_model` 命令在用户确认后才下载。Rust 侧 `parse_sidecar_output` 会把任何无 `status: ok` 的输出判为错误，**占位文本进不了摘要**。
- 环境复用：`%LOCALAPPDATA%/Convo Insight/asr/venv` 独立 venv，基础解释器复用随包 Python 3.11.9（`resources/wechat-export/python/python.exe`），与微信导出环境互不污染。
- **依赖版本坑（2026-12-08 实测）**：`sidecars/asr/requirements.txt` 必须用 `faster-whisper==1.2.1`。1.0.3 的内置模型表里没有 `large-v3-turbo`，会误报「模型不存在」；且 1.x 的 `utils.py` 直接 `import requests` 却未声明该依赖，requirements 必须显式加 `requests>=2.31`。turbo 的 HF repo 是 `mobiuslabsgmbh/faster-whisper-large-v3-turbo`（不是 Systran），代码已从 `_MODELS` 动态读取，不要写死 owner。国内下载需 `HF_ENDPOINT=https://hf-mirror.com` 或用户手动放置模型。

### 3.3 长音频、进度与取消

**P1 已实现**：

- 超过 5 分钟的长音频按 VAD 分段处理，每产出一段，Python 就往 stderr 写一行 `{"type":"progress",...}`，Rust 解析后转成 `asr-progress` 事件推给前端，界面显示百分比 / 时间 / 取消按钮。
- Rust 用 `Arc<Mutex<Child>>` + `AtomicBool` 保存子进程句柄（与微信导出一致），`asr_cancel` 可随时 kill 子进程；stdout / stderr 各由独立线程读到 EOF，避免片段很多时管道写满死锁。
- 单文件限制：默认 2 小时、500 MB；超限明确拒绝并说明原因。
- 预处理缓存写在 `%LOCALAPPDATA%/Convo Insight/asr/staging/`，按「源路径 + 修改时间」哈希复用；`asr_clean_temp` 一键清理，取消时自动删除本次缓存。**原始录音文件绝不删除。**
- 缓存目录可用 `CONVO_ASR_STAGING` 环境变量改到其它盘（C 盘空间紧张时有用）。

### 3.4 说话人区分的边界

P1 已把假的轮流标注换成**基于停顿的启发式分段**（`assign_speakers`）：相邻片段间隔超过 `--speaker-gap`（默认 1.5 秒）就切一个新发言轮次，轮次交替标 A/B/C/D；每段都带 `speakerSource: "heuristic-pause"` 和 `turnId`。界面可以直接把 A/B 改成真实姓名，再「导入为会话」。**不要把它宣传为说话人识别**——单声道音频没有声纹信息，这只是按停顿猜「换人」。

- 未校对的标签（A/B/C/D）不应当被摘要当成姓名写入「承诺」「待办」；以用户校对后的文本为准。
- 真实的说话人识别（diarization）pyannote 需要 Hugging Face 授权令牌，工程成本高；若后续要做，优先用 FunASR 自带的 CAM++ 说话人分离，绕开授权坑。
- 纯逻辑自测：`python sidecars/asr/test_transcribe.py`（不依赖模型，覆盖分段、进度、缓存判定）。

### 3.5 微信 SILK 语音：播放与转写（2026-12-09 已打通）

**背景**：随包 ffmpeg 9.0.2 不含 SILK 解码器（`ffmpeg -decoders | grep silk` 为空），所以「用 ffmpeg 转 WAV」这条路不通。

**现在的做法**：改用 `silk-wasm`（约 290 KB，WASM，随包运行、不联网）在前端把 SILK 解成 PCM，再封成 WAV：

- 采样率固定 24 kHz（微信语音的默认值；SILK 容器本身不写采样率，用错会变调、时长翻倍）。
- 解码结果按附件 id 缓存，重复点击播放不重复解码；会话切换时释放 blob URL。
- 播放走 `<audio>` + 自绘进度条，时长用 `getDuration` 读取后按 `3"` / `1'05"` 显示。
- 「转文字」把同一份 WAV 交给现有 faster-whisper 链路：`asr_write_temp_audio`（base64 → staging 临时文件）→ `run_asr`，进度/取消/预处理全部复用。
- 导出的 SILK 偶尔带 1 字节 `0x02` 前缀，解码前会剥掉。

**抓取边界**：语音文件必须先在微信客户端点开播放过一次才会缓存到本机（`FileStorage/MsgAttach` 等目录）。没缓存时导出只能标 `missing`，界面会提示「在微信里点开这条语音播放一次，再重新抓取」——软件不联网补齐，也不伪造音频。

**仍不支持**：手动导入 `.silk` 文件走 `asr_prepare_audio` 时依旧明确拒绝（`ASR_FORMAT_UNSUPPORTED`），因为 ffmpeg 解不了；会话页里的语音消息不受这个限制。

## 4. 微信桥接助手里的语音消息（P2）

微信桥接助手**必须保留**，并且是手机录音最顺手的入口之一。但要遵循平台硬规则：

- 机器人不能主动开口；没有 `context_token` 时发送必然失败。
- 一个回复窗口最多 10 条，第 11 条必拒；推送必须合并成一条，由 `QuotaLedger` 记账。

扩展方案：

1. 用户主动向助手发送一条语音消息；桥接层只接收**用户主动发来**的语音，不读取群聊、不后台监听。
2. 桥接层把音频落到本机受限临时目录，返回一条确认（占用回复窗口 1 条）。
3. 桌面端收到落盘事件后走同一条 ASR 流水线，转写完成再合并成一条结果回复。
4. 录音内容的处理位置、保留期限在桥接面板明示；用户可要求立即删除临时音频。
5. 删除与清空类动作仍一律拒绝，理由写进 `services/wechatRemote.ts` 的现有边界。

**注意**：微信平台对机器人接收语音消息的能力可能有限制，P2 开始前需要先做一次真实性验证（发一条语音给助手，看协议层是否暴露音频下载线索）。验证不通过就退回通道 A，不强行绕协议。

## 5. 隐私与合规

- 录音文件、转写文本、临时 WAV 全部只在本机；不进入同步包、JSON 备份、聊天正文或日志。
- 日志只记文件类型、大小、hash、任务状态、错误码，不记录音内容、转写正文或完整 prompt。
- 导入前显示合规提示；用户需确认已取得通话方同意。
- iOS 不做静默通话录音，仅支持免提麦克风录音或合规录音文件导入；Android 需用户主动触发并遵循权限与告知要求。
- 用户提供模型前明确告知下载来源与体积；模型文件本身不含用户数据，可随时删除。
- 临时转写缓存可在处理完成后由用户一键清理。

## 6. 分阶段落地

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| **P0 打通链路**（已完成） | `run_asr` 已真正调用 Python sidecar；mock 已删除，缺失明确报错；新增 `asr_environment` 状态查询与 `asr_prepare_model` 用户主动下载；默认 large-v3-turbo INT8 | 放一段真实录音得到真实文字；模型缺失返回错误码而非占位文字（Rust 4 项单测 + sidecar 实测） |
| **P1 体验与格式**（已完成） | 随包 ffmpeg 统一预处理、进度事件与取消、启发式说话人分段与校对、导入为会话、缓存清理 | mp3/m4a/wav/flac/ogg/amr 端到端转写；取消后清理本次缓存；说话人可改姓名；SILK 明确拒绝而非假装成功（见 3.5） |
| **P2 桥接语音** | 验证平台可行性后，接入助手语音消息 | 手机发语音给助手，收到一条合并后的转写结果；不越界读群聊 |
| **P3 局域网录入（可选）** | 桌面端临时上传页，一次性令牌、只监听局域网 | 手机浏览器可上传，公网不可达，服务用完即关 |

## 7. 主要风险

- **模型体积与下载**：large-v3-turbo 约 1.6 GB，首次使用体验受影响；国内需 HF 镜像，C 盘空间紧张时在「模型目录」里换盘（写入 `asr-config.json`）。下载由用户主动触发，不自动联网。
- **CPU 速度**：纯 CPU int8 转写 1 小时音频可能需要数十分钟，必须给进度和后台任务能力，不能卡 UI。
- **说话人标签准确性**：启发式分段只能做辅助，不能冒充身份识别，界面文案要如实。
- **微信桥接协议限制**：语音消息能力未经验证；若不支持，P2 直接取消，不影响 P0/P1。
- **合规**：通话录音在不同地区法律要求不同，产品只提供工具，不判断合法性，提示必须前置。

## 8. 与本次收敛的关系

- 删除 `apps/mobile`、`apps/web` 和相关脚本，不影响本方案：录音入口是手机系统能力 + 现有桌面导入，不是自研客户端。
- `packages/sync`、`packages/rag`、`packages/ui` 仍被桌面端使用，保留。
- 微信桥接助手（含 `bridge/`、`wechatBridge.ts`、`wechatRemote.ts`、`WechatBridgePanel.tsx`、`wechat_bridge.rs`）完整保留，并在 P2 中复用。
