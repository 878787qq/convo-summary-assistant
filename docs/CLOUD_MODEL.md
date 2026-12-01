# 模型接入、云端同步与隐私策略

0.5.0 起，摘要可以由真实大模型生成，并可选地同步到云端。三件事都可独立开关，
默认全部关闭——不配置就是纯本机、纯规则摘要。

---

## 一、摘要数据结构（已冻结）

`packages/shared/src/summary.ts` 是唯一契约，版本 `SUMMARY_SCHEMA_VERSION = 1`。

| 字段 | 说明 | 上限 |
|---|---|---|
| `schemaVersion` | 结构版本，改动语义必须升版本并补迁移 | — |
| `brief` | 一句话结论 | 400 字 |
| `keyPoints` | 要点，去重 | 20 条 × 200 字 |
| `decisions` | 决定/结论 | 12 条 |
| `todos` | 待办，`dueAt` 只接受绝对日期 | 30 条 |
| `amounts` | 金额，`value` 必须是数字 | 30 条 |
| `commitments` | 承诺 | 20 条 |
| `citations` | 引用，`segmentId` 必须真实存在 | 40 条 |
| `keyPointMedia` | 与 `keyPoints` 同索引，长度不一致自动对齐 | — |
| `meta` | 产出方（rule/local/cloud）、模型名、token、耗时、内容指纹 | — |

所有入口（模型输出、规则摘要、备份导入、云端拉取）都必须先过 `normalizeSummary`：

- 没有 `conversationId` → 直接抛错，不写半条数据；
- 日期是「明天」这类相对说法 → 丢弃该字段并记 issue；
- 指向不存在片段的引用 → 删除，避免界面点击崩；
- 字段超长 → 截断，不放弃整条摘要。

`fingerprintSegments` 记录原文指纹，`isSummaryStale` 据此判断摘要是否需要重算。

---

## 二、接真实模型

设置页 →「摘要模型」：

- **云端模型**：任何 OpenAI 兼容接口（DeepSeek / Moonshot / 智谱 / 自建 vLLM 均可）。
  填 `baseUrl`（如 `https://api.deepseek.com/v1`）、模型名、API Key。
- **本机模型**：走内置 llama.cpp（`127.0.0.1:8089`），完全离线。
- **测试连接**：发一条最小请求，验证地址、Key、模型名三者都对。

降级链路（每一步都写进 `warning`，界面会提示）：

```
云端模型 → 本地模型 → 规则摘要
```

触发降级的条件：未开云端授权、超出预算、单次体积超限、API 报错（401/402/413/429/5xx）、
返回不是合法 JSON。**摘要永远有结果**，不会因为模型挂了让导入卡住。

调用客户端（`modelClient.ts`）的行为：

- 只对 429 / 5xx / 超时 / 网络中断重试，指数退避 + 抖动，最多 3 次；
- 4xx 立即失败并把原因翻成中文（如「API Key 无效或没有该模型权限」）；
- 每次调用都写一条用量台账（只记 token 与模型名，不记内容）。

---

## 三、云端账号与数据库

用的是 **Supabase 兼容**的 REST 协议，自建 Supabase 或任何 PostgREST 兼容实现都能对接。

### 1. 建表（Supabase SQL Editor 执行一次）

```sql
create table if not exists public.convo_sync (
  entity      text    not null,
  id          text    not null,
  device_id   text    not null,
  revision    bigint  not null default 1,
  updated_at  timestamptz not null default now(),
  deleted     boolean not null default false,
  payload     jsonb,
  user_id     uuid    not null default auth.uid(),
  primary key (entity, id)
);

alter table public.convo_sync enable row level security;

create policy "own rows" on public.convo_sync
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

create index if not exists convo_sync_updated_idx on public.convo_sync (updated_at);
```

`entity` 取值 `summary | record | task`；删除用 `deleted = true` 的墓碑，不做物理删除，
这样其他设备才知道「这条被删了」而不是「还没同步上来」。

### 2. 配置与登录

设置页 →「云端账号与同步」填项目地址与 `anonKey`（公开密钥，可放客户端），
然后邮箱 + 密码注册/登录。注册若开了邮箱确认，需要先点邮件里的链接。

`anonKey` 只是入口密钥，**真正的权限靠 RLS**：上面的策略保证每个用户只能看到自己的行。

### 3. 同步规则

- 本地改动进队列（同一实体同一条只留最新版本），每批 50 条推送；
- 拉取用 `updated_at` 游标，只补增量；
- 冲突裁决（确定性，不依赖本地时钟）：

| 情形 | 结果 |
|---|---|
| 内容一致 | 不算冲突 |
| 版本号不同 | 版本大的赢 |
| 一端删除且不早于另一端 | 跟随删除 |
| 删除后另一端又改过 | 改动赢（复活），记冲突 |
| 版本相同、内容不同 | 取 `updated_at` 晚的一方，记冲突 |
| 版本与时间都相同 | 按 `device_id` 字典序，所有设备算出一致结果 |

同步失败只影响同步本身：队列保留、游标不动，下次重试；本地数据永不回滚。

---

## 四、隐私开关与删除策略

设置页 →「上云范围与删除策略」：

- **允许内容离开本机**（默认关）：关着时云端模型和云同步都会被拒绝，只用本机。
- **脱敏档位**：
  - 不脱敏；
  - 手机号 / 身份证 / 银行卡（默认）；
  - 更严格：再加邮箱、车牌、地址片段与自定义词（客户名、门店名等）。
- **保留天数**：>0 时，设置页出现「立即清理超过 N 天的数据」，删除本机会话、摘要、
  相关任务；开了云同步时同时写云端墓碑。
- **导出备份后删除本机数据**：勾选后备份成功即清空本机（备份文件是唯一副本，慎用）。

删除口径：本机删除 → 云端墓碑 → 下次同步各设备跟随删除。任何删除都不需要联网先完成。

---

## 五、费用控制

- **每月 token 预算**（默认 30 万）与**单次上限**（默认 6 万 token）；
- 每次云端调用前先过闸门：超单次上限或超本月剩余额度 → 直接拒绝并自动改用本机模型，
  界面会说明原因；
- 用量台账只存 `at / kind / model / purpose / promptTokens / completionTokens`，
  可在设置页看到本月调用次数与消耗；
- 预算设为 0 表示不限（不推荐，界面上不会拦截）。

---

## 六、已知边界

- API Key 与登录 token 目前存在本机 `localStorage`（不进仓库、不上传）。
  后续版本计划改成本机 DPAPI 加密文件存储。
- 同步目前以摘要为主（`entity = 'summary'`），会话原文与任务条目复用同一张表和同一套
  冲突规则，界面接入在后续版本补齐。
- 安装包内置的本地模型是 1.7B / 4B / 8B 三档，按内存自动选择；显存足够时可用
  `CONVO_LLM_VULKAN=1` 开启 Vulkan 加速。
