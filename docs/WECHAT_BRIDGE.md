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
- **联调**：`node bridge/smoke.mjs --text "测试" --watch 60`，日志写在 `bridge/smoke.log`。
