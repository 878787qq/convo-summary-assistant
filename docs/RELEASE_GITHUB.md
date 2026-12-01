# 发版：GitHub Releases + 签名自动更新

软件从 0.4.0 起内置自动更新。客户端只认一个文件：仓库 Releases 里的 `latest.json`。

```
客户端启动
  → GET https://github.com/878787qq/convo-summary-assistant/releases/latest/download/latest.json
  → 比对 version 与本地版本
  → 有新版本：下载 platforms.windows-x86_64.url
  → 用 exe 内置公钥验证 signature（minisign）
  → 验签通过才安装，失败直接拒绝
```

仓库必须是 **public**（当前已是）。私有仓库的 release 资产需要鉴权，更新器拿不到。

---

## 一、一次性配置

### 1. 签名密钥

已生成并写入配置，位置：

| 用途 | 路径 |
|---|---|
| 私钥 | `C:\Users\Administrator\.tauri\convo-insight-0.4.0.key` |
| 公钥 | `C:\Users\Administrator\.tauri\convo-insight-0.4.0.key.pub` |

公钥已写进 `apps/desktop/src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`。

> **私钥等于发布权限。** 拿到私钥的人可以签一个「合法」的更新包推给所有用户。
> 不要提交到仓库、不要放进网盘、不要发微信。丢了就再也签不出能装上的更新（只能让用户手动重装）。

这两个文件请立刻备份到离线介质（U 盘 / 密码管理器附件）。本机只有一份。

### 2. 更新地址

`tauri.conf.json` 里已经配好，不用改：

```json
"endpoints": [
  "https://github.com/878787qq/convo-summary-assistant/releases/latest/download/latest.json"
]
```

`releases/latest/download/` 是 GitHub 的特殊路径：永远指向**最新一个非草稿、非预发布**的 Release。
所以发版时不要勾「Pre-release」，否则客户端看不到这个版本。

---

## 二、每次发版（五步）

### 第 1 步：改版本号

版本号在 12 个地方，用下面的命令一次改完（把 `0.4.1` 换成新版本）：

```bash
cd /d/Users/Administrator/Downloads/convo-summary-assistant
for f in package.json apps/*/package.json bridge/package.json packages/*/package.json; do
  sed -i 's/"version": "0.4.0"/"version": "0.4.1"/' "$f"
done
sed -i '0,/^version = "0.4.0"/s//version = "0.4.1"/' apps/desktop/src-tauri/Cargo.toml
sed -i 's/"version": "0.4.0"/"version": "0.4.1"/' apps/desktop/src-tauri/tauri.conf.json
```

**必须升版本号**：更新器只在远端版本号更大时才动作，同版本号会一直判定「已是最新」。

### 第 2 步：构建并签名

```bash
cd apps/desktop
TAURI_SIGNING_PRIVATE_KEY="C:/Users/Administrator/.tauri/convo-insight-0.4.0.key" \
TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" \
npx tauri build --bundles nsis
```

产物在 `apps/desktop/src-tauri/target/release/bundle/nsis/`：

- `Convo Insight_0.4.1_x64-setup.exe` —— 安装包
- `Convo Insight_0.4.1_x64-setup.exe.sig` —— 更新签名

不设 `TAURI_SIGNING_PRIVATE_KEY` 也能构建，但**不会生成 .sig**，那样的包客户端装不上。

### 第 3 步：生成 latest.json

```bash
cd /d/Users/Administrator/Downloads/convo-summary-assistant
node scripts/make-latest-json.mjs --notes "本次更新：xxx；修复：yyy"
```

脚本会校验安装包与签名是否都在，并打印 SHA256。生成的 `latest.json` 与安装包同目录。

### 第 4 步：建 Release 并传两个资产

**方式 A：一键脚本**（推荐；建 Release → 传两个资产 → 自检可下载，一条命令到底）

先一次性准备 token：<https://github.com/settings/tokens?type=beta> 新建 fine-grained token，
Repository access 选 `Only select repositories` → `convo-summary-assistant`，
Permissions → **Contents: Read and write**。把 token 存成一行文本：

```
C:\Users\Administrator\.tauri\github-token
```

之后每次发版，双击仓库根目录的 `publish-release.cmd`，或命令行：

```bash
cd /d/Users/Administrator/Downloads/convo-summary-assistant
./publish-release.cmd                                  # 按 tauri.conf.json 的版本发
./publish-release.cmd --dry-run                        # 只自检，不发请求
./publish-release.cmd --notes "本次更新：xxx；修复：yyy"
./publish-release.cmd --tag v0.4.1 --notes "..."       # 版本与 tag 不同名时
```

脚本会做这些事，任一步失败都会停下来并说明原因：

1. 校验安装包、`.sig`、`latest.json` 三者版本与签名一致，打印 SHA256；
2. 若该 tag 已有 Release，先删除再重建（可重复运行，不会留下两份资产）；
3. 上传 `Convo Insight_x.y.z_x64-setup.exe` 与 `latest.json`；
4. 等 `releases/latest/download/latest.json` 可匿名拉到，且版本号正确；
5. 用 `Range: bytes=0-0` 探安装包真实体积，必须与本地一致；
6. 若 GitHub 把资产名里的空格换成了点号导致地址 404，自动改写 `latest.json` 的 `url` 并重传。
   > 实测 GitHub 一定会把 `Convo Insight_…` 存成 `Convo.Insight_…`，所以脚本**上传时就把空格换成点号**，
   > `make-latest-json.mjs` 生成地址时同样用点号。两边一致，正常发版不会走到重传这一步。

> 本机必须走代理，而 Node 24 的 `fetch` 默认不读 `HTTP_PROXY`；
> 脚本会自动带 `NODE_USE_ENV_PROXY=1` 重启自身，不用手动设。
> 另外 `curl` 直连会报「吊销功能无法检查证书是否吊销」，手动验证时加 `--ssl-no-revoke`。

**方式 B：网页**（没有 token 时用）

打开 <https://github.com/878787qq/convo-summary-assistant/releases/new>，填：

- Tag：选**已存在的** `v0.4.1`（不要点 Create new tag，同名会冲突）
- 标题：`Convo Insight 0.4.1`
- 说明：贴 `--notes` 里那段
- 附件：拖入 `Convo Insight_0.4.1_x64-setup.exe` 和 `latest.json`
- **不要勾 Pre-release、不要存草稿**

**方式 C：gh CLI**（装了 gh 并登录后）

```bash
gh release create v0.4.1 \
  "apps/desktop/src-tauri/target/release/bundle/nsis/Convo Insight_0.4.1_x64-setup.exe" \
  "apps/desktop/src-tauri/target/release/bundle/nsis/latest.json" \
  --title "Convo Insight 0.4.1" --notes "本次更新：..."
```

### 第 5 步：验证

```bash
# 看 latest.json 是否能匿名下载（必须能，否则客户端拿不到）
# 本机 curl 走代理会报证书吊销错误，必须加 --ssl-no-revoke
curl --ssl-no-revoke -sL https://github.com/878787qq/convo-summary-assistant/releases/latest/download/latest.json
```

能返回 JSON 且 `version` 是新版本就对了。然后在**旧版软件**里点「检查更新」，
应当提示发现新版本、下载、验签、安装。

---

## 三、latest.json 长什么样

```json
{
  "version": "0.4.1",
  "notes": "本次更新：…",
  "pub_date": "2026-12-02T10:00:00.000Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "dW50cnVzdGVkIGNvbW1lbnQ6...",
      "url": "https://github.com/878787qq/convo-summary-assistant/releases/download/v0.4.1/Convo%20Insight_0.4.1_x64-setup.exe"
    }
  }
}
```

三个字段各有硬要求：

- `version` 必须是纯版本号，不带 `v` 前缀，否则比较逻辑出错；
- `url` 里的空格要写成 `%20`，否则请求 404（脚本已处理）；
- `signature` 是 `.sig` 文件的完整内容，缺一个字符都会验签失败。

---

## 四、排障

| 现象 | 原因 | 处理 |
|---|---|---|
| 点检查更新提示「还没有可用的发布版本」 | `latest.json` 不存在，或 Release 是草稿/预发布 | 检查 Release 状态与资产列表 |
| 提示找不到安装包（404） | 资产名里的空格被 GitHub 换成点号，清单 url 对不上 | 重跑 `publish-release.cmd`（已自动规范化文件名）；或把清单 url 改成点号版本 |
| 刚发完几分钟内客户端仍报 404 | 清单走 CDN，`releases/download/<tag>/latest.json` 有短暂缓存 | 等 5~10 分钟自动失效；需要立刻验证就用 `?t=时间戳` 加参数，或走 API 读资产内容 |
| 提示「签名校验失败」 | 用的私钥与 exe 里公钥不是一对 | 用 `convo-insight-0.4.0.key` 重签；确认 `tauri.conf.json` 的 pubkey 与之匹配 |
| 检查更新一直「已是最新」 | 版本号没升，或 `version` 带了 `v` | 升版本号重新构建 |
| 更新下载卡住/超时 | 安装包里含 LLM 运行库，体积大 | 见下节 |
| 安装后版本号没变 | 装到了别的目录（便携版 vs 安装版） | 安装版在 `%LOCALAPPDATA%\Convo Insight`，便携版在解压目录 |

---

## 五、一个现实约束：安装包偏大

实测 0.4.0 的 NSIS 安装包 **66 MB**（未压缩前的内容含 93MB LLM 推理运行库 + 105MB ffmpeg，
NSIS 压缩后落在这个体积）。自动更新下载的是整包，网络慢的机器要等几分钟。

如果以后要优化，方向是把 LLM 运行库改成**首次使用时按需下载**：
安装包能降到 20MB 以内，更新也快很多。这需要改运行时的资源查找逻辑，
并给「离线安装包」留一个完整版变体。当前先不拆，保证安装即用。
