# 02 Agent 管理层：开发、注册与发布

[返回总览](00-overview.md) · [English](../en/02-agent-management.md)

## 目标与非目标

**目标**

- 用可复用的方法论划定平台与 Agent 的职责边界，而不是逐项拍板。
- 定义 Agent 开发者需要交付的内容：Manifest、代码、评测集。
- 提供注册、审核、发布、回滚、下线的完整生命周期。

**非目标**

- 首版不支持外部自托管的 Agent，接口预留给第三阶段。
- 首版不支持无人审批的自主写操作。

## 一、边界方法论

### 依据

| 来源 | 借鉴的观点 |
| --- | --- |
| 云厂商的共享责任模型 | 平台负责「平台本身的安全」，使用者负责「在平台上构建的内容」。边界按「谁能控制」划分，而不是按「谁更方便」。 |
| [CNCF Platforms White Paper](https://tag-app-delivery.cncf.io/whitepapers/platforms/) | 平台提供标准路径（golden path）：把横切关注点做成自助能力，让使用者专注业务。 |
| [Team Topologies](https://teamtopologies.com/key-concepts) | 平台团队以「X-as-a-Service」方式服务业务团队，降低业务团队的认知负担。 |

### 判定规则

> 一项能力出错时，如果会造成**跨 Agent 的安全、成本或合规后果**，归平台负责；如果**只影响这个 Agent 的结论质量**，归 Agent 负责。

按这条规则，可以对任何新出现的能力做出一致的判断：

| 能力 | 出错后果 | 归属 |
| --- | --- | --- |
| 凭证存储与注入 | 凭证泄露影响所有使用该连接的 Agent 和团队 | 平台 |
| 模型路由与计费 | 计费错误影响所有团队的预算 | 平台 |
| 配额执行 | 一个 Agent 失控会耗尽整个团队预算 | 平台 |
| 审计与脱敏 | 合规风险 | 平台 |
| 持久化执行与恢复 | 所有 Agent 共享运行时 | 平台 |
| 提示词与推理逻辑 | 只影响该 Agent 的结论 | Agent |
| 选择调用哪些工具、调用顺序 | 只影响该 Agent 的结论（权限上限由平台兜底） | Agent |
| 报告的结构与措辞 | 只影响该 Agent | Agent |
| 评测集内容 | 只影响该 Agent，但平台规定评测必须存在且达到阈值 | Agent 编写，平台执行门禁 |

## 二、Agent Manifest

Manifest 是 **Agent 开发者编写的说明书**，随每个版本提交和审核，终端用户不需要编写。作用类似 Android 的 `AndroidManifest.xml`：向平台声明「我是谁、需要什么、最多能做什么」，平台据此：

- 引导用户绑定所需的 Connection；
- 计算用户可选的模型；
- 在运行时拦截超出权限上限的工具调用；
- 决定谁可以看到和使用这个 Agent。

### 完整示例

```yaml
apiVersion: platform/v1
kind: Agent
metadata:
  name: dns-diagnosis
  version: 1.4.0
  owner: team-dns
  oncall: dns-oncall
  description: 诊断集群内 DNS 解析慢、超时和间歇性失败
spec:
  riskTier: T0
  dataClassification: internal
  visibility:
    groups: [sre-all, dns-oncall]
    environments: [prod, staging]
  input:
    schema:
      type: object
      required: [cluster, domain]
      properties:
        cluster: { type: string }
        domain:  { type: string, format: hostname }
        window:  { type: string, default: 30m }
  report:
    schemaRef: platform/report/diagnosis/v1
  connections:
    - connectorType: kubernetes
      scopes: [k8s:read:events, k8s:read:pods, k8s:read:logs]
      targetFrom: input.cluster
    - connectorType: prometheus
      scopes: [prom:read:query]
      targetFrom: input.cluster
  tools:
    - mcp: platform/kubernetes-readonly@2
    - mcp: platform/prometheus@1
  models:
    reasoning:
      default: gpt-frontier
      allowed: [gpt-frontier, deepseek-reasoner, qwen-max]
    summarize:
      default: corp-gpt-mini
      allowed: [corp-gpt-mini, qwen-plus, deepseek-chat]
  budget:
    maxSteps: 30
    maxCostUsd: 2.00
    maxWallTime: 10m
  evaluation:
    suite: evals/dns-diagnosis
    minPassRate: 0.85
```

### 字段说明

| 字段 | 作用 |
| --- | --- |
| `riskTier` | 风险等级，决定审核要求和可用的连接类型，见下文。 |
| `dataClassification` | 本 Agent 处理的数据最高敏感级别。平台据此过滤可用模型，例如外部模型不能处理 `restricted` 数据。 |
| `visibility` | **谁能使用这个 Agent。** 按 SSO 组和环境声明，与后端凭证无关。 |
| `connections` | **这个 Agent 最多能做什么。** 引用 Connector Type 和权限范围词表，详见 [01](01-end-user.md)。 |
| `tools` | 引用平台登记的 MCP 工具服务及其版本。 |
| `models` | 模型槽位。模型名使用平台模型目录中的别名，详见 [03-1](03-1-model-access-and-billing.md)。 |
| `budget` | 单次运行的预算上限。平台另有团队和个人配额，取更严格的一方。 |
| `evaluation` | 评测集位置和发布门禁阈值。 |

### 两类授权的区分

| 问题 | 由什么决定 | 配置者 |
| --- | --- | --- |
| 谁能使用这个 Agent？ | Manifest 的 `visibility`，发布时可由平台管理员收窄 | Agent 开发者提议，平台审核 |
| 这个 Agent 最多能做什么？ | Manifest 的 `connections.scopes` | Agent 开发者声明，平台审核 |
| 这次运行实际用谁的凭证访问什么？ | 用户或团队的 Connection，与前两者取交集 | 用户或团队管理员 |

## 三、模型选择

模型由三方共同决定：

```mermaid
flowchart LR
    A["Agent 槽位可选列表<br/>开发者声明，已通过评测"] --> I{"取交集"}
    P["平台可用模型<br/>目录上架、数据分级允许"] --> I
    Q["配额允许<br/>剩余预算足够"] --> I
    I --> U["用户可选模型"]
    U -->|"用户选择"| R["Run 锁定模型"]
```

- Agent 代码只调用 `ctx.call_model("reasoning", ...)`，不依赖任何供应商 SDK。模型网关负责路由，并统一不同供应商的工具调用和结构化输出格式。
- 可选列表中只放在该 Agent 评测集上通过的模型。不同模型对提示词、工具调用和长上下文的表现差异较大，未经评测的模型可能明显降低诊断质量。
- 模型在 Run 开始时锁定。对话中途切换模型，从下一个 Turn 开始生效。

## 四、风险分级

| 等级 | 能力 | 审核要求 | 首版 |
| --- | --- | --- | --- |
| T0 | 只读 | 平台审核权限范围与评测结果 | 支持 |
| T1 | 写操作，每次执行前人工审批 | T0 要求，加上写操作清单、回滚说明、审批人规则 | 第二阶段 |
| T2 | 无人审批的自主写操作 | 不开放 | 不支持 |

## 五、开发契约（SDK）

推理循环运行在 Temporal Workflow 中，模型调用和工具调用各自是一个 Activity。开发者实现一个入口函数：

```python
from platform_sdk import agent, Context

@agent(name="dns-diagnosis")
async def run(ctx: Context, input: DnsInput) -> DiagnosisReport:
    ctx.progress("收集 CoreDNS 指标")
    metrics = await ctx.call_tool("prometheus.query", query=..., cluster=input.cluster)

    while not ctx.budget.exhausted:
        decision = await ctx.call_model("reasoning", messages=[...], tools=ctx.tools)
        if decision.is_final:
            break
        result = await ctx.call_tool(decision.tool, **decision.arguments)
        ...

    return await ctx.finalize(conclusion=..., evidence=[...])
```

| 接口 | 说明 |
| --- | --- |
| `ctx.call_model(slot, ...)` | 经模型网关调用该槽位锁定的模型，自动计量和扣减预算。 |
| `ctx.call_tool(name, **args)` | 经工具网关调用，返回带 `evidence_id` 的结构化结果。 |
| `ctx.budget` | 剩余步数、金额和时间。平台为最后的汇总调用预留一部分预算。 |
| `ctx.progress(text)` | 向对话界面推送进度。 |
| `ctx.finalize(...)` | 按平台报告 schema 生成报告，结论只能引用已存在的 `evidence_id`。 |

**确定性约束**：Workflow 代码会在恢复时重放，因此不能直接做网络或文件 I/O，不能读取系统时间或随机数，这些都必须通过 `ctx` 提供的接口完成。SDK 在 CI 中做静态检查。修改推理逻辑需要发布新版本，正在运行的任务继续使用旧版本的 Worker。

## 六、托管模式

| 模式 | 说明 | 阶段 |
| --- | --- | --- |
| 平台托管 | Agent 代码打包成镜像，运行在平台的 Worker 上，使用平台 SDK | 第一阶段 |
| 外部自托管 | Agent 运行在团队自己的环境中，通过 [A2A](https://a2a-protocol.org/) Agent Card 注册到平台；模型调用和工具调用仍必须经过平台网关，使用 Agent 专属的凭证 | 第三阶段 |

## 七、生命周期

```mermaid
stateDiagram-v2
    [*] --> Draft: 创建
    Draft --> Registered: 提交 Manifest
    Registered --> Reviewed: 权限审核与评测通过
    Registered --> Draft: 审核驳回
    Reviewed --> Published: 发布到环境
    Published --> Published: 发布新版本或回滚
    Published --> Deprecated: 标记弃用
    Deprecated --> Retired: 没有未结束的运行
    Retired --> [*]
```

### 注册与审核

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Agent 开发者
    participant Git as Git 仓库
    participant CI as CI
    participant Rev as 平台审核人
    participant Cat as Agent 目录

    Dev->>Git: 提交 Manifest、代码、评测集
    Git->>CI: 触发流水线
    CI->>CI: 校验 Manifest schema 与 Connector Type 引用
    CI->>CI: SDK 确定性静态检查
    CI->>CI: 运行评测集，每个可选模型多次运行，统计通过率
    alt 新增权限范围或风险等级变化
        CI->>Rev: 请求审核：权限差异、评测报告
        Rev-->>Git: 批准或驳回
    end
    CI->>Cat: 登记不可变版本（镜像摘要、Manifest 摘要、评测结果）
```

### 发布与回滚

![Agent 发布与回滚](../../assets/diagrams/zh/05-release-rollback.gif)

每个 Agent 版本使用独立的 Temporal task queue，例如 `dns-diagnosis-v1-4-0`。新版本的 Worker 部署就绪后才切换发布指针；回滚只是把指针切回旧版本。正在运行的任务始终由其锁定版本的 Worker 执行。

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Agent 开发者
    participant Git as GitOps 仓库
    participant Rel as 发布控制器
    participant K8s as Kubernetes
    participant Cat as Agent 目录

    Dev->>Git: 修改环境的目标版本
    Git->>Rel: 同步
    Rel->>K8s: 部署监听新版本 task queue 的 Worker
    K8s-->>Rel: Worker 就绪
    Rel->>Cat: 切换发布指针，新会话使用新版本
    opt 回滚
        Dev->>Git: 把目标版本改回旧版本
        Git->>Rel: 同步
        Rel->>K8s: 确认旧版本 Worker 仍在运行，必要时重新部署
        Rel->>Cat: 切回发布指针
    end
    loop 定期检查
        Rel->>Cat: 查询非当前版本的未结束运行数
        alt 为 0 且超过保留期
            Rel->>K8s: 下线该版本的 Worker
        end
    end
```

## 参考

- [Android App Manifest](https://developer.android.com/guide/topics/manifest/manifest-intro)
- [A2A Agent Card](https://a2a-protocol.org/latest/specification/)
- [Backstage Software Catalog](https://backstage.io/docs/features/software-catalog/descriptor-format)
- [Temporal Workflow Determinism](https://docs.temporal.io/workflow-definition#deterministic-constraints)

## 待确认事项

- 平台审核人的组成，以及审核的时效要求。
- 评测集的数据来源：历史事件脱敏后的案例，还是人工构造的模拟案例。
- 旧版本 Worker 的保留期。
