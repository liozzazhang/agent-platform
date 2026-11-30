# 03-1 平台能力层：模型接入与计费

[返回总览](00-overview.md) · [English](../en/03-1-model-access-and-billing.md)

## 目标与非目标

**目标**

- 所有 Agent 的模型调用都经过统一的模型网关，平台集中掌握用量和成本。
- 每个模型有自己独立的计费规则，平台用统一的结构表达这些规则，并换算成统一的金额。
- 首版接入三家外部模型供应商（OpenAI、DeepSeek、通义千问）和一个公司内部的模型服务（代号 `corp-llm`），全部使用同一套结构。

**非目标**

- 模型网关只服务平台上的 Agent，不作为通用的内部大模型网关对外开放。
- 首版只做 Showback（成本展示），不做 Chargeback（结算到成本中心）。

## 核心结论：按金额计费，不按 token 计费

不同模型的分词方式不同，同样一段文本在不同模型上的 token 数不一样；单价差距更大，同样一百万 token，便宜模型和旗舰模型可能相差上百倍。因此 **token 数不能跨模型比较，也不能作为统一的预算单位**。平台以金额作为统一单位，token 只作为每个模型自己的计量依据和限流依据。

这与 [Cursor 的计费方式](https://cursor.com/docs/models-and-pricing)一致：第三方模型按供应商公开的目录价，逐项计算输入、缓存写入、缓存命中、输出的费用；特殊情况用倍率表达；团队和成员的限额都以美元计。

![模型调用计量与配额结算](../../assets/diagrams/zh/04-metering-quota.gif)

## 一、模型网关

```mermaid
flowchart LR
    W["Agent Worker<br/>ctx.call_model(slot)"] --> GW["模型网关"]
    subgraph gateway [模型网关内部]
        Auth["身份校验<br/>Worker 工作负载身份 + run_id"]
        Route["路由<br/>槽位到模型快照到端点"]
        Quota["配额预留与结算"]
        Norm["用量标准化"]
        Meter["价目卡计算"]
    end
    GW --> Auth --> Quota --> Route
    Route --> P1["外部供应商 A"]
    Route --> P2["外部供应商 B"]
    Route --> P3["内部模型服务"]
    Route --> Norm --> Meter --> UE[("用量事件")]
```

职责：

| 职责 | 说明 |
| --- | --- |
| 身份 | 只接受平台 Worker 的调用，Worker 以 Kubernetes 工作负载身份认证，并附带 `run_id`。网关按 `run_id` 查询用户、团队、Agent 和锁定的模型。 |
| 协议统一 | 对内提供统一接口（兼容 OpenAI Chat Completions 格式），对外按供应商适配：消息格式、工具调用、结构化输出、流式事件。 |
| 凭证 | 供应商凭证只存在网关中，包括外部供应商的 API Key，以及内部模型服务的客户端凭证和访问令牌。Agent 和 Worker 无法读取。 |
| 计量与配额 | 调用前预留金额，调用后按价目卡结算，写入用量事件。 |
| 重试 | 只在同一模型快照内重试，或切换到同一模型的其他端点（例如供应商直连与云厂商托管），每个端点有自己的价目卡。首版不做跨模型的自动降级，因为会改变结果质量和费用。 |

### 模型目录

```yaml
kind: Model
metadata:
  alias: gpt-frontier
spec:
  provider: openai
  snapshot: gpt-frontier-yyyy-mm-dd
  endpoints:
    - name: openai
      rateCard: gpt-frontier/openai
    - name: cloud-regional
      rateCard: gpt-frontier/cloud-regional
  contextWindow: 400000
  capabilities: [tools, json_schema, vision, prompt_cache, reasoning]
  maxDataClassification: internal
  limits: { rpm: 500, tpm: 400000 }
  status: active
```

- Agent 的 Manifest 只引用别名（`alias`），别名指向固定的快照，不使用供应商的 `latest` 类别名，避免模型在不知情的情况下被替换。
- 别名升级到新快照视为一次平台变更：需要相关 Agent 的评测重新通过。
- `maxDataClassification` 用于数据分级。分级从低到高为 `public`、`internal`、`confidential`、`restricted`：外部模型默认最高到 `internal`，内部模型服务可以到 `confidential`，`restricted` 级别的数据默认不发送给任何模型，需要单独评估。

### 首批供应商

| 供应商 | 接入方式 | 协议 | 计价币种 | 计费特点 |
| --- | --- | --- | --- | --- |
| OpenAI | OpenAI API | 原生 | USD | 输入、缓存命中输入、输出分别定价；Batch 有折扣；部分模型有长上下文和 priority 档位 |
| DeepSeek | DeepSeek 开放平台 | 兼容 OpenAI | 中文站 CNY，国际站 USD | 输入按缓存命中和未命中分别定价；思考模式的推理 token 计入输出 |
| 通义千问 | 阿里云百炼，中国内地与国际站点分开 | 兼容 OpenAI | 中国内地 CNY，国际站 USD | 按单次请求的输入长度分档定价；部分模型思考模式与非思考模式的输出单价不同；缓存命中按输入单价的一定比例计费 |
| 内部模型服务（`corp-llm`） | 公司内部的模型服务，托管 OpenAI 系列模型 | 兼容 Azure OpenAI | 没有账单，按参考价以 USD 计 | 公平使用档，不按 token 收费；平台按同款模型的公开目录价计价，见下文 |

- ChatGPT 是 OpenAI 面向个人的产品和订阅，平台接入的是 OpenAI API，按 token 计费，与 ChatGPT 订阅无关。
- 四个供应商都兼容 OpenAI 或 Azure OpenAI 的接口，协议适配的工作量很小。但**协议兼容不代表 usage 口径一致**，用量标准化仍要按供应商分别实现，见下一节。
- 同一模型的不同站点（例如千问的中国内地站点与国际站点）价格和币种都不同，按两个端点、两张价目卡处理。

### 内部模型服务

内部模型服务和外部供应商的主要区别在认证和计价，协议本身与 Azure OpenAI 一致。

| 项目 | 做法 |
| --- | --- |
| 协议 | Azure OpenAI 格式：`POST <base_url>/openai/deployments/<deployment>/chat/completions?api-version=<版本>`。usage 字段与 OpenAI 相同，标准化直接复用 OpenAI 的映射。 |
| 认证 | 两步。先用客户端凭证（client ID 和 secret）向公司的 OAuth2 服务换取访问令牌（client credentials 授权方式），再把令牌放在 `api-key` 请求头中调用模型。 |
| 调用方标识 | 每个应用有一个 app key，放在请求体的 `user` 字段中（一段 JSON，形如 `{"appkey": "<app key>"}`）。平台作为一个应用申请，所有 Agent 共用同一个 app key；用户、团队、Agent 的归属由平台自己的用量事件记录。 |
| 令牌缓存 | 网关缓存访问令牌，在到期前 60 秒刷新；多个并发请求同时发现令牌过期时只刷新一次。收到 401 时强制刷新并重试一次，仍失败则返回 `PROVIDER_AUTH_FAILED`。 |
| 凭证有效期 | 客户端凭证需要申请和审批，有固定的到期日（通常几个月）。到期日写在部署配置中，`jobs` 每天检查，在到期前 30 天和 7 天发布 `platform.provider.credential_expiring` 事件提醒负责人续期。 |
| 数据分级 | `maxDataClassification` 以申请时审批通过的分级为准，一般为 `confidential`。 |
| 限流 | 按内部服务公布的公平使用额度配置 `rpm` 和 `tpm`。 |
| 配置 | 服务地址、令牌地址、客户端凭证、app key 都通过部署配置注入，**不写进仓库**。模型目录中只记录部署名和 API 版本。 |

```mermaid
sequenceDiagram
    autonumber
    participant GW as 模型网关
    participant Cache as 令牌缓存
    participant IdP as 公司 OAuth2 服务
    participant Svc as 内部模型服务

    GW->>Cache: 获取访问令牌
    alt 缓存中没有令牌，或 60 秒内到期
        Cache->>IdP: client_credentials（client ID 与 secret）
        IdP-->>Cache: access_token，expires_in
    end
    Cache-->>GW: access_token
    GW->>Svc: chat/completions，api-key 请求头，user 字段带 app key
    alt 返回 401
        GW->>Cache: 强制刷新令牌
        GW->>Svc: 重试一次
    end
    Svc-->>GW: 响应与 usage
```

模型目录示例：

```yaml
kind: Model
metadata:
  alias: corp-gpt-mini
spec:
  provider: corp-llm
  snapshot: gpt-mini-yyyy-mm-dd
  endpoints:
    - name: corp-llm
      deployment: gpt-mini
      apiVersion: yyyy-mm-dd
      rateCard: corp-gpt-mini/corp-llm
  contextWindow: 128000
  capabilities: [tools, json_schema]
  maxDataClassification: confidential
  limits: { rpm: 60, tpm: 100000 }
  status: active
```

## 二、计费换算

### 第一步：用量标准化

各供应商返回的 usage 字段口径不同，直接相加会重复计费或漏计费。模型网关的每个供应商适配器负责把原始 usage 映射成平台统一的计量项。

| 平台计量项 | OpenAI | DeepSeek | 通义千问 | Anthropic（后续） |
| --- | --- | --- | --- | --- |
| `input`（未命中缓存的输入） | `prompt_tokens` − `cached_tokens` | `prompt_cache_miss_tokens` | `prompt_tokens` − `cached_tokens`；使用显式缓存时再扣除缓存创建部分 | `input_tokens` |
| `cache_read` | `prompt_tokens_details.cached_tokens` | `prompt_cache_hit_tokens` | `prompt_tokens_details.cached_tokens` | `cache_read_input_tokens` |
| `cache_write` | 无单独计费 | 无单独计费 | 显式缓存的创建 token 单独计价 | `cache_creation_input_tokens`，按 5 分钟和 1 小时两档拆分 |
| `output` | `completion_tokens`（已含推理 token） | `completion_tokens`（已含思考模式的推理 token） | `completion_tokens`；思考模式下记为 `output_thinking` | `output_tokens` |
| `reasoning`（仅记录，不单独计费） | `completion_tokens_details.reasoning_tokens` | `completion_tokens_details.reasoning_tokens` | `completion_tokens_details.reasoning_tokens` | 已含在 `output_tokens` 中 |

> 字段含义以各供应商当前文档为准。每个适配器配套单元测试，用真实响应样本固化映射规则；供应商更新字段时，测试先失败。

除 token 外，计量项还包括图片、音频时长、工具调用次数（例如联网搜索）等。同时记录影响价格的**修饰条件**：本次请求的输入总长度、是否开启思考模式、服务档位（standard、batch、priority）、端点（直连、区域端点）。

### 第二步：价目卡

每个模型的每个端点一张价目卡，有版本和生效时间，记录这个模型自己的计费规则。价目卡使用供应商的**原始币种**，不预先换算。

**示例：按 USD 计价、带长上下文倍率**

```yaml
kind: RateCard
metadata:
  name: gpt-frontier/openai
  version: 3
  effectiveFrom: 2026-12-01T00:00:00Z
  currency: USD
  source: https://<供应商价目页>
spec:
  unit: per_million_tokens
  meters:
    input: 3.00
    cache_read: 0.30
    output: 15.00
  modifiers:
    - name: long-context
      when: { inputTotalTokens: { gt: 200000 } }
      multiply: { input: 2.0, cache_read: 2.0, output: 1.5 }
    - name: batch
      when: { serviceTier: batch }
      multiply: { "*": 0.5 }
  fees:
    web_search: { per: 1000, price: 10.00 }
  platformFee:
    perMillionTokens: 0.00
```

**示例：按 CNY 计价、按输入长度分档**

```yaml
kind: RateCard
metadata:
  name: qwen-plus/cn-mainland
  version: 1
  effectiveFrom: 2026-12-01T00:00:00Z
  currency: CNY
  source: https://<供应商价目页>
spec:
  unit: per_million_tokens
  tiers:
    by: inputTotalTokens
    ranges:
      - upTo: 128000
        meters: { input: 0.80, cache_read: 0.16, output: 2.00, output_thinking: 8.00 }
      - upTo: 256000
        meters: { input: 2.40, cache_read: 0.48, output: 20.00, output_thinking: 24.00 }
      - upTo: 1000000
        meters: { input: 4.80, cache_read: 0.96, output: 48.00, output_thinking: 64.00 }
  platformFee:
    perMillionTokens: 0.00
```

> 以上数值仅用于演示结构，不代表任何供应商的实际价格。

- **meters**：各计量项的单价。
- **tiers**：按单次请求的某个条件（通常是输入总长度）选出一整套单价，整次请求都用这一档，不是分段累进。与 `meters` 二选一。
- **modifiers**：条件倍率。条件按单次请求判定，命中后作用于整次请求；多个倍率相乘。
- **fees**：按次或按量的附加费用，例如工具调用费。
- **platformFee**：平台服务费，按每百万 token 计，对应 Cursor 的 Token Rate。首版设为 0，字段保留，用于以后覆盖平台自身的基础设施成本。平台服务费始终以 USD 计。
- 思考模式单独定价时，标准化阶段把输出记到 `output_thinking`，价目卡给它单独的单价，不需要额外的规则类型。

**示例：参考价（没有实际账单的内部模型服务）**

```yaml
kind: RateCard
metadata:
  name: corp-gpt-mini/corp-llm
  version: 1
  effectiveFrom: 2026-12-01T00:00:00Z
  currency: USD
  basis: reference
  source: https://<同款模型的公开价目页>
spec:
  unit: per_million_tokens
  meters:
    input: 0.40
    cache_read: 0.10
    output: 1.60
  effectiveCost: zero
  platformFee:
    perMillionTokens: 0.00
```

- **basis**：`list` 表示供应商的目录价，是默认值；`reference` 表示参考价，用于没有实际账单的模型，单价取同款模型的公开目录价。
- **effectiveCost**：`zero` 表示实际成本记为 0。

内部模型服务目前不按 token 收费，因此使用参考价：ListCost 照常计算，照常扣减配额，Showback 显示的是「如果改用外部模型需要花多少」。这样内部模型的用量和外部模型可以放在同一把尺子上比较，配额也能防止某个 Agent 占满内部服务的公平使用额度。将来内部团队给出正式单价时，追加一个 `basis: list` 的新版本即可。

### 第三步：计算

```math
\text{原币费用} = \sum_{m \in \text{计量项}} q_m \times p_m^{(\text{档位})} \times \prod_{k \in \text{命中的倍率}} r_{k,m} \;+\; \sum \text{附加费用}
```

```math
\text{费用（USD）} = \frac{\text{原币费用}}{\text{当日汇率}} \;+\; q_{\text{token 总数}} \times p_{\text{平台服务费}}
```

其中 $q_m$ 是计量项用量，$p_m^{(\text{档位})}$ 是命中档位的单价（没有 `tiers` 时就是 `meters` 中的单价），$r_{k,m}$ 是倍率。原币为 USD 时汇率取 1。

**示例一：带缓存命中的普通调用**

输入共 10,000 token，其中 8,000 命中缓存；输出 1,000 token；未触发任何倍率。

| 计量项 | 用量 | 单价（每百万） | 费用 |
| --- | --- | --- | --- |
| input | 2,000 | \$3.00 | \$0.0060 |
| cache_read | 8,000 | \$0.30 | \$0.0024 |
| output | 1,000 | \$15.00 | \$0.0150 |
| 合计 | | | **\$0.0234** |

**示例二：触发长上下文倍率，并收取平台服务费**

输入 250,000 token（未命中缓存），输出 4,000 token。输入超过 200,000，触发 `long-context` 倍率；假设平台服务费为每百万 token \$0.25。

| 计量项 | 用量 | 单价 | 倍率 | 费用 |
| --- | --- | --- | --- | --- |
| input | 250,000 | \$3.00 | ×2.0 | \$1.5000 |
| output | 4,000 | \$15.00 | ×1.5 | \$0.0900 |
| 平台服务费 | 254,000 | \$0.25 | | \$0.0635 |
| 合计 | | | | **\$1.6535** |

**示例三：CNY 价目卡，按输入长度分档，开启思考模式**

使用上面的 `qwen-plus/cn-mainland`。输入 150,000 token（未命中缓存），开启思考模式，输出 2,000 token。输入落在 128,000 到 256,000 这一档；当日汇率假设为 1 USD = 7.1000 CNY。

| 计量项 | 用量 | 单价（每百万，第二档） | 费用 |
| --- | --- | --- | --- |
| input | 150,000 | ¥2.40 | ¥0.3600 |
| output_thinking | 2,000 | ¥24.00 | ¥0.0480 |
| 原币合计 | | | ¥0.4080 |
| 换算为 USD | | ÷ 7.1000 | **\$0.057465** |

### 精度、币种与汇率

- **核算币种是 USD。** 配额扣减和 Showback 报表都以 USD 为准。金额以**整数微单位**存储（1 USD = 1,000,000 微美元，CNY 同理），避免浮点误差。单次调用的费用用十进制计算，最后按四舍六入五成双取整到微单位。
- **价目卡保留原币。** CNY 计价的价目卡在每次调用时，按调用发生日的汇率换算成 USD。用量事件同时保存原币金额、币种和所用汇率的记录 ID。
- **汇率每天同步一次。** 定时任务 `fx-sync` 每天从公开数据源拉取 USD/CNY 汇率，写入 `fx_rates` 表（日期、基准币种、报价币种、汇率、数据源、获取时间）。调用使用其 UTC 日期对应的汇率；当天还没有同步到时，用最近一天的汇率。
- **同步失败时沿用最近的汇率。** 每次失败都告警；连续 3 天没有更新时，发布 `platform.fx.sync_failed` 事件，报表上标记「汇率已过期」。平台管理员可以手工录入一条汇率，记入审计。
- **报表的 CNY 展示。** USD 计价的费用按事件当日的汇率换算成 CNY；原币就是 CNY 的费用直接展示原币金额，不来回换算。
- **对账按原币进行。** CNY 计价的供应商账单，和用量事件中的 CNY 原币合计比对，避免汇率波动造成的差异。
- **数据源可配置。** 候选包括：基于欧洲央行参考汇率的公开 API（免费，工作日更新，需要通过欧元交叉换算），以及中国外汇交易中心公布的人民币汇率中间价（工作日更新，最权威，但需要解析页面）。默认使用前者；如果财务要求使用中间价，切换数据源即可，不影响其他代码。
- 价目卡只追加新版本，不修改历史版本。用量事件记录它使用的价目卡版本和汇率记录，历史费用可以随时复算。

## 三、覆盖范围

价目卡统一的是**计费结构**，不是价格。各类计费方式的处理如下：

| 计费方式 | 例子 | 处理 |
| --- | --- | --- |
| 按 token 分项计费 | 输入、输出、缓存读写分别定价 | `meters` |
| 按单次请求判定的档位：倍率 | 输入超过某个长度后，各项单价乘以固定倍率 | `modifiers` |
| 按单次请求判定的档位：整套单价 | 千问按输入长度分档，每档有一整套单价 | `tiers` |
| 思考模式单独定价 | 部分模型开启思考模式后输出更贵 | 拆成 `output_thinking` 计量项 |
| 计价币种不同 | DeepSeek、千问中文站点以 CNY 计价 | 价目卡保留原币，调用时按当日汇率换算 |
| 缓存保留时长差异 | 5 分钟与 1 小时缓存写入价格不同 | 拆成两个计量项 |
| 服务档位 | batch 打折、priority 加价、快速模式 | `modifiers` |
| 区域与端点 | 云厂商区域端点加价 | 每个端点一张价目卡，或使用 `modifiers` |
| 非 token 计量 | 图片、音频时长 | 新增计量项 |
| 工具调用费 | 联网搜索按千次计费 | `fees` |
| 按时长计费的存储 | 显式上下文缓存按 token 和小时收费 | 不归属于单次调用，按创建缓存的会话或 Agent 定期分摊 |
| 没有账单的内部模型 | 公平使用档，不按 token 收费 | 参考价：`basis: reference`，`effectiveCost: zero` |
| 预留吞吐 | Azure PTU、Bedrock Provisioned Throughput 按小时收固定费用 | 先定内部单价按调用计量，实际账单与计量的差额在对账时体现 |
| 合同折扣、承诺用量 | 企业协议折扣 | 不影响单次计量，只影响实际成本 |

## 四、目录价与实际成本

| 口径 | 含义 | 用途 |
| --- | --- | --- |
| 目录价成本（ListCost） | 按价目卡计算的金额 | Showback 报表、配额扣减。口径稳定，用户可以根据公开价格自行验证。 |
| 实际成本（EffectiveCost） | 扣除合同折扣、分摊预留费用后的金额 | 财务对账，评估平台整体成本。 |

内部模型服务的 ListCost 是参考价，EffectiveCost 为 0。报表中参考价单独标注，不和真实支出混在一起汇总。

两个口径的名称对应 [FinOps FOCUS](https://focus.finops.org/) 规范，导出报表时也使用 FOCUS 的列名（`ListCost`、`EffectiveCost`、`BilledCost`、`ConsumedQuantity`、`ConsumedUnit`、`ChargePeriodStart` 等），便于接入公司已有的 FinOps 工具。

## 五、用量事件

每次模型调用写一条用量事件，只追加，不修改。修正通过追加一条调整事件完成。

```json
{
  "event_id": "ue_01JF...",
  "occurred_at": "2026-12-03T08:15:22.481Z",
  "team_id": "team-dns",
  "user_id": "alice@example.com",
  "agent_id": "dns-diagnosis",
  "agent_version": "1.4.0",
  "session_id": "ses_...",
  "run_id": "run_...",
  "slot": "reasoning",
  "model_alias": "gpt-frontier",
  "model_snapshot": "gpt-frontier-yyyy-mm-dd",
  "endpoint": "openai",
  "rate_card": "gpt-frontier/openai@3",
  "usage": { "input": 2000, "cache_read": 8000, "output": 1000, "reasoning": 0 },
  "conditions": { "input_total_tokens": 10000, "thinking": false, "service_tier": "standard" },
  "tier": null,
  "modifiers_applied": [],
  "original_currency": "USD",
  "list_cost_original_micro": 23400,
  "fx_rate_id": null,
  "list_cost_micro_usd": 23400,
  "usage_source": "provider",
  "latency_ms": 4120
}
```

- 原币为 CNY 时，`list_cost_original_micro` 是微元金额，`fx_rate_id` 指向换算时使用的 `fx_rates` 记录，`list_cost_micro_usd` 是换算后的结果。
- `usage_source` 为 `provider` 表示来自供应商返回的 usage；为 `estimated` 表示流式中断等情况下用分词器估算，月度对账时优先修正这类事件。
- 流式调用以最后一个事件中的 usage 为准（例如 OpenAI 需开启 `stream_options.include_usage`，Anthropic 在 `message_delta` 中返回）。

## 六、流程

### 模型调用与计量

```mermaid
sequenceDiagram
    autonumber
    participant W as Agent Worker
    participant GW as 模型网关
    participant Q as 配额服务
    participant P as 模型供应商
    participant DB as 用量存储

    W->>GW: call_model(run_id, slot=reasoning, messages, max_tokens)
    GW->>GW: 按 run_id 解析用户、团队、Agent、锁定模型
    GW->>Q: 预留金额 = 估算输入 × 输入单价 + max_tokens × 输出单价
    alt 预算不足
        Q-->>GW: 拒绝，返回剩余额度
        GW-->>W: QuotaExceeded
    else 预留成功
        Q-->>GW: reservation_id
        GW->>P: 转换为供应商格式并调用
        P-->>GW: 响应与原始 usage
        GW->>GW: 用量标准化
        GW->>GW: 按价目卡、档位和倍率计算原币费用，按当日汇率换算成 USD
        GW->>DB: 写入用量事件
        GW->>Q: 按实际金额结算，释放多余的预留
        GW-->>W: 统一格式的响应与本次费用
    end
```

### 价目卡变更

```mermaid
sequenceDiagram
    autonumber
    actor Owner as 平台运营
    participant Git as 价目卡仓库
    participant CI as CI
    actor Rev as 审核人
    participant GW as 模型网关

    Owner->>Git: 提交新版本价目卡，附供应商价目页链接，effectiveFrom 设为未来时间
    Git->>CI: 校验 schema，用固定样本对比新旧版本的费用差异
    CI-->>Rev: 差异报告
    Rev-->>Git: 批准合并
    Git->>GW: 同步，新版本在 effectiveFrom 之后生效
    Note over GW: 历史版本保留，历史事件按原版本复算
```

### 月度对账

```mermaid
flowchart LR
    A["按供应商汇总本月目录价成本<br/>使用账单的原币"] --> C{"与供应商账单对比"}
    B["供应商月度账单"] --> C
    C -->|"差异在阈值内"| D["计算实际成本系数<br/>生成 EffectiveCost"]
    C -->|"差异超出阈值"| E["排查：estimated 事件、<br/>价目卡生效时间、未计量的费用"]
    E --> F["追加调整事件"] --> D
    D --> G["发布 Showback 报表<br/>USD 与 CNY"]
```

内部模型服务没有账单，不参与对账，EffectiveCost 直接为 0。

## 七、自建还是采用开源

| 方案 | 优点 | 不足 |
| --- | --- | --- |
| [LiteLLM Proxy](https://docs.litellm.ai/) | 支持上百个供应商的协议转换，自带按 key 和团队的预算 | 内置价格表不适合作为计费依据；不了解 `run_id`、会话、Agent 版本等平台维度 |
| [Envoy AI Gateway](https://aigateway.envoyproxy.io/) | 基于 Envoy，适合已有 Envoy 体系的团队，支持按 token 限流 | 计费与配额仍需自建 |
| 自建网关，适配器使用官方 SDK | 完全掌控；依赖少 | 每个供应商的协议适配都要自己维护 |

建议：自建网关，计量、价目卡、配额和用量事件由平台实现。计费是平台的首要目标，口径必须完全由平台掌控。

首批供应商（OpenAI、DeepSeek、千问、内部模型服务）都兼容 OpenAI 协议，适配器直接使用官方 `openai` SDK，暂不引入 LiteLLM：

- 首批供应商用一个 SDK 就能覆盖，LiteLLM 带来的大量代码用不上。
- 模型网关持有全部供应商密钥，依赖越少越安全。2026 年 LiteLLM 两次在 PyPI 上出现被植入窃密代码的版本（3 月的 1.82.7、1.82.8，10 月的 1.107.0）。
- 接入 Anthropic 等协议差异较大的供应商时，再评估是使用它的官方 SDK 写一个适配器，还是只在该适配器中引入 LiteLLM。上层接口不受影响。

## 待确认事项

- 首批每家供应商具体接入哪些模型，以及 DeepSeek、千问使用中文站点还是国际站点。
- 各供应商允许处理的最高数据分级。
- 内部模型服务的公平使用额度（RPM、TPM），以及可用的部署名和 API 版本。
- 是否存在企业协议折扣，以及账单获取方式（API 还是人工导出）。
- 汇率数据源是否需要与财务口径一致（例如使用人民币汇率中间价）。
