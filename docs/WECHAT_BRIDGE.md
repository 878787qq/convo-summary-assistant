# 微信桥接层（0.3.0）

软件里有一个独立 Node 进程负责和微信通信，桌面端通过 stdin/stdout 的 JSON 行协议指挥它。
不开端口、不绑地址，外部无法连进来。

```
软件（Rust）  ⇄  桥接进程（bridge/bridge.mjs，Node）  ⇄  iLink 网关  ⇄  你的微信
```

## 一、为什么是独立进程

协议层（扫码、长轮询、上传媒体、加密）来自 [dsh-wechat](https://github.com/xcisxc29/dsh-wechat)
的 `packages/core`（MIT 许可，见 `bridge/vendor/core/LICENSE`），是 TypeScript 写的。
用 Node 跑它是零改造；用 Rust 重写要重做 QR 握手、S3 上传、Silk 转码，收益与风险不成比例。

代价是多一个运行时依赖：**需要 Node.js**。查找顺序是

1. 环境变量 `CONVO_INSIGHT_NODE`
2. 软件目录下的 `node/node.exe`
3. 系统 PATH 里的 `node`

便携版建议把 `node.exe` 放进 `F:\Convo Insight\node\`，就不依赖系统安装。

## 二、桥接脚本放哪

按这个顺序找 `bridge.mjs`：

1. 环境变量 `CONVO_INSIGHT_BRIDGE`
2. 软件目录下的 `bridge/bridge.mjs`
3. 软件目录下的 `resources/bridge/bridge.mjs`
4. 开发机的源码目录（仅开发时有意义）

所以便携版需要把仓库里的 `bridge/` 目录整个拷到 `F:\Convo Insight\bridge\`
（含 `vendor/core/lib` 编译产物和 `node_modules`）。

## 三、协议

请求（软件 → 桥接）：

```json
{"id":"7","method":"send.text","params":{"text":"你好"}}
```

应答（桥接 → 软件）：

```json
{"id":"7","ok":true,"result":{"clientId":"...","serverMessageId":"...","quota":{"used":1,"remaining":9}}}
```

主动推送（无 `id`，软件按 `event` 分发）：

```json
{"event":"inbound","data":{"peerId":"...","text":"状态","receivedAt":173...}}
```

方法：`status`、`login.start`、`login.logout`、`send.text`、`send.file`、`shutdown`。
事件：`ready`、`status`、`qr`、`login`、`inbound`、`exit`。

## 四、两条绕不过去的平台规则

**1. 机器人不能先开口。**

必须先由用户给机器人发一条消息，那条消息带的 `context_token` 才构成「回复窗口」。
窗口没开就推送，服务端会回 `ret=-2 errcode=-2 errmsg=prepare failed`——这不是 bug，
是平台设定。软件里的表现应该是「等你说句话」，而不是反复重试。

**2. 一个窗口最多 10 条。**

同一个 `context_token` 下，第 10 条成功、第 11 条必被拒，与间隔无关。
用户再发一条消息就会换新 token，额度重置。

所以桥接层用 `QuotaLedger` 按 token 记账（`state.json` 的 `quota` 字段），
第 8 条时返回 `warn: true` 让界面提醒用户回一句。**所有自动推送都必须合并成一条消息**，
否则一次导出很快就把窗口用光，之后变成静默失败。

## 五、遥控指令（B）

入站文本由 `services/wechatRemote.ts` 判定，只认只读查询和「仍需要本机确认」的动作：

| 发送 | 行为 |
| --- | --- |
| 状态 | 回复已导入会话数、通道状态、本窗口剩余额度 |
| 会话 | 回复最近导入的 5 个会话 |
| 待办 | 回复未完成的待办 |
| 抓取 | 在电脑上打开抓取窗口（仍需本机确认并勾选） |
| 清单 | 在电脑上打开货品清单面板 |
| 帮助 | 列出以上指令 |

删除、清空、覆盖一律拒绝并说明原因：这类不可逆操作不接受微信遥控，
否则手机丢了等于数据没了。

## 六、排障

- **面板显示「找不到 Node 运行时」**：装 Node.js，或把 `node.exe` 放到软件目录 `node\` 下。
- **面板显示「找不到桥接脚本」**：把仓库的 `bridge/` 目录拷到软件目录。
- **发送报 `prepare failed`**：窗口没开或额度用完——在微信里给机器人发一句话。
- **登录态存哪**：`%APPDATA%\Convo Insight\wechat\`（`state.json` 存令牌与游标，
  `bridge.json` 记录最近一次对话对象，`qr.png` 是当前二维码）。
- **症状：界面显示已登录，但手机发消息电脑毫无反应，回件全部堆在 `outbox\`**。
  2026-12-09 踩过一次：状态文件被占用导致一次写入失败后，写入链把 rejected promise
  一直带着，此后每次 `update()` 都跳过落盘直接抛旧错误；长轮询的 `onSyncBuf` 裸 await
  被抛出，整条通道直接退出，而缓存里账号还可能被「删账号」的写入守卫误删。
  现在的处理：写失败回滚内存状态、写入链失败后不焊死、`onSyncBuf` 失败只上报不终止、
  删账号统一走 `forgetAccount`、「还没登录」算可重试（不归档成 failed）。
  排障时先看 `state.json` 的 mtime 是否停在很久以前，以及目录里有没有 `*.tmp` 残骸；
  再跑 `node bridge/state.check.mjs` 确认写入链是健康的。
- **联调**：`node bridge/smoke.mjs --text "测试" --watch 60`，日志写在 `bridge/smoke.log`。

## 七、文件信箱（把消息转给定时任务）

用来把微信当「传话筒」，把一句话交给 WorkBuddy 的定时任务处理，再把结果发回微信。

### 为什么是文件

定时任务没有常驻进程，每次被唤醒都是全新会话，拿不到桥接层的 stdin。
文件是唯一两边都能碰的介质，且断电、重启、执行器崩溃都不会把消息弄丢。

### 目录与开关

```
%APPDATA%\Convo Insight\mailbox\
  config.json        { "enabled": true, "ownerPeerId": "wxid_xxx" }
  inbox\             桥接写入，等执行器认领
  inbox\processed\   处理完移到这里（文件名即幂等键）
  outbox\            执行器写入，等桥接发出
  outbox\files\      长回答正文（.txt）
  outbox\sent\       发送成功归档
  outbox\failed\     发送失败归档，同名 .error.txt 记原因
```

- `enabled` 为 false 或不写 `config.json` 时，行为与以前完全一致（本地只读秒回）。
- **只认 `ownerPeerId` 一个人**：其他微信号发来的消息只记日志、不投递。
  首次启动时如果 `bridge.json` 里已有会话对象会自动沿用，不会出现「谁先发谁是主人」。
- 启用后，入站消息不再由界面自动回复（否则同一个问题会收到两个答案），
  改为在回件发出后走正常发送流程。

### 收件与回件格式

收件（桥接写）：

```json
{ "id": "...", "peerId": "wxid_xxx", "conversationId": "...", "text": "用户的原话",
  "messageId": "...", "receivedAt": 1796310458311, "createdAt": "2026-12-03T23:07:38.000Z" }
```

回件（执行器写）：

```json
{ "id": "...", "peerId": "wxid_xxx", "text": "不超过 300 字的回答" }
```

超过 300 字时，`text` 只写摘要，另把全文写到 `outbox\files\<同名>.txt`，
并加 `"file": "<绝对路径>", "caption": "详细结果见文件"`。

### 已知边界

- **定时任务最快 1 小时一次**。平台的循环任务不支持分钟级间隔，
  所以「发一句、等结果」当天是不可用的，只适合异步处理（回来再看）。
  要秒级响应，得让桥接层直接调模型，或驱动界面（两条都还没做）。
- **桥接只在打开过「微信通道」页之后才运行**，软件关掉就中断。
  无人值守场景需要开机自启 + 常驻，目前没有。
- 一次运行只处理 3 条，积压多时会排队；配额用完的回件会留在 `outbox\` 等窗口重开，
  不会误判成失败。

### 自检

`node bridge/mailbox.check.mjs`：用假发送器把投递、认领、回件、发送、归档
和三条坏路径（坏格式、写到一半、配额用完）跑一遍，21 项断言。

`node bridge/state.check.mjs`：钉住状态文件的写入语义——写失败后链能恢复、
写失败回滚内存、`forgetAccount` 才允许删账号、失败不留 `.tmp` 残骸、读失败可重试。
