# 04 运行时

[返回总览](00-overview.md) · [English](../en/04-runtime.md)

运行时负责把一次对话轮次或一次 API 调用变成可靠的执行：可去重、可恢复、可审计、可回滚。首批接入两个只读 Agent：**DNS 故障诊断**和**发布失败分析**；第二阶段在模拟 Jira 上验证经审批的写操作。

## 组件

| 组件 | 实现与数据归属 |
| --- | --- |
| 会话服务与 Run API | FastAPI。受理对话轮次和集成方的 API 调用，认证、授权、幂等，保存受理记录和 outbox。 |
| 派发器 | 读取 outbox，以 `run_id` 作为 Workflow ID，在该 Agent 版本专属的 task queue 上启动 Temporal Workflow。 |
| Temporal 与 Agent Worker | Temporal 保存执行历史。推理循环运行在 Workflow 中，模型调用和工具调用各是一个 Activity，可以单独配置超时和重试。每个 Agent 版本一组 Worker，监听自己的 task queue。 |
| 工具网关 | 独立工作负载，持有连接凭证，按 [01](01-end-user.md) 的规则做权限交集、凭证注入、脱敏和审计。 |
| 模型网关 | 独立工作负载，持有供应商凭证，负责路由、计量和配额，见 [03-1](03-1-model-access-and-billing.md)。 |
| PostgreSQL | Agent 目录与发布指针、受理记录、outbox、运行状态投影、报告、证据、用量事件、配额账本。 |
| 对象存储 | 体积较大的证据原文和提示词快照，Temporal history 中只保存引用。 |

Worker 通过 NetworkPolicy 限制出站流量，只能访问 Temporal、工具网关、模型网关和旁路通道，不能直连运维系统或模型供应商。

## 受理时锁定的内容

一次运行在受理时锁定以下内容，恢复和重试都沿用：

- `agent_id`、`agent_version`、镜像摘要、Manifest 摘要；
- 每个模型槽位对应的模型快照；
- 使用的 Connection 和目标范围（例如集群、命名空间）；
- 费用归属的团队；
- 单次运行预算。

工具权限和配额在每次调用时按**当前**策略校验。撤销权限或冻结预算，可以影响已排队和正在运行的任务。

## Run API

对话场景下，运行由会话服务在每个轮次内部创建。集成方（例如告警系统）也可以直接调用 Run API：

| 接口 | 说明 |
| --- | --- |
| `POST /v1/agents/{agent_id}/runs` | 提交任务，附 `Idempotency-Key`。输入按该版本 Manifest 的 schema 校验，失败返回 `422`。持久化后返回 `202 Accepted`、`run_id` 和 `QUEUED`。 |
| `GET /v1/runs/{run_id}` | 返回锁定的版本、状态、结论和报告。按调用者当前对团队和目标资源的权限授权。 |
| `GET /v1/runs` | 按 Agent、状态、时间筛选。 |
| `POST /v1/runs/{run_id}/cancel` | 取消运行。 |
| 完成回调 | 提交时可以指定 webhook，完成后推送 `platform.run.completed` 事件。 |

### 幂等

- 幂等键的作用域是团队、调用方、`agent_id` 和幂等键本身，保留 24 小时。
- 比较时使用原始请求体的哈希：内容相同返回原任务，内容不同返回 `409 Conflict`。
- 「最近 30 分钟」这类相对时间在受理时解析成绝对时间并保存。这样同一请求稍后重试，仍然得到同一个任务。
- 告警系统使用「告警指纹 + 时间窗口」生成幂等键，同一告警在窗口内只触发一次诊断。

### outbox 与派发

PostgreSQL 在同一个事务中保存受理记录和 outbox，事务提交后才返回 `202`。派发器以 `run_id` 作为 Workflow ID，ID 复用策略设为拒绝复用已结束任务的 ID。如果 Temporal 返回「已经启动」，派发器视为投递成功。这样可以覆盖「Temporal 已接受启动，但确认消息丢失」的情况。超出 Temporal 历史保留期仍未确认的任务，转人工核对。

## 状态

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> RUNNING: Worker 开始执行
    QUEUED --> CANCELLED: 用户取消
    RUNNING --> WAITING_APPROVAL: 需要审批的写操作
    WAITING_APPROVAL --> RUNNING: 批准、拒绝或过期
    RUNNING --> NEEDS_RECONCILIATION: 写操作结果无法确认
    NEEDS_RECONCILIATION --> SUCCEEDED: 人工确认
    NEEDS_RECONCILIATION --> FAILED: 人工确认
    RUNNING --> SUCCEEDED
    RUNNING --> FAILED
    RUNNING --> CANCELLED: 用户取消
```

执行状态与业务结论分开记录。`SUCCEEDED` 表示执行正常结束，结论记在 `outcome` 中：

| outcome | 含义 |
| --- | --- |
| `CONCLUSIVE` | 证据充分，给出明确结论 |
| `INSUFFICIENT_EVIDENCE` | 执行正常，但证据不足以下结论 |
| `PARTIAL` | 预算耗尽或被取消前生成的部分报告，标明已获取的证据及其局限 |

**状态投影**：Workflow 在开始时通过 Activity 写入 `RUNNING`，之后每次状态变化都带一个单调递增的序号。PostgreSQL 只接受序号更大的更新，丢弃重试或乱序到达的旧状态。投影可能短暂落后于 Temporal 的真实进度，查询接口在必要时可以通过 Temporal Query 获取实时状态。

## 异步执行与只读诊断

```mermaid
sequenceDiagram
    autonumber
    actor User as 调用方
    participant API as 会话服务 / Run API
    participant DB as PostgreSQL
    participant D as 派发器
    participant T as Temporal
    participant W as Agent Worker（v1.4.0）
    participant M as 模型网关
    participant G as 工具网关

    User->>API: 提交轮次或 POST /runs + Idempotency-Key
    API->>API: 认证，校验 Agent 可见性与目标范围
    API->>DB: 同一事务保存受理记录与 outbox
    API-->>User: 202 + run_id
    D->>DB: 领取待派发记录
    D->>T: 启动 Workflow（ID = run_id，task queue = dns-diagnosis-v1-4-0）
    T-->>D: 已启动或已经存在
    D->>DB: 标记投递完成
    T->>W: 调度
    W->>DB: Activity：写入 RUNNING（seq=1）
    loop 推理循环，直到结论或预算耗尽
        W->>M: Activity：call_model(reasoning)
        M-->>W: 下一步决策与本次费用
        W->>G: Activity：call_tool(run_id, 工具, 参数)
        G-->>W: 带 evidence_id 的证据，或拒绝原因
    end
    W->>DB: Activity：保存报告与最终状态
    User->>API: GET /runs/{run_id} 或接收流式推送
    API-->>User: 状态与报告
```

## Temporal 的工程约束

| 约束 | 做法 |
| --- | --- |
| 确定性 | Workflow 代码不做 I/O、不读系统时间和随机数，全部经由 SDK 的 `ctx` 接口。SDK 在 CI 中做静态检查。 |
| 版本隔离 | 每个 Agent 版本一个 task queue。修改推理逻辑必须发布新版本，正在运行的任务由旧版本 Worker 执行完毕。 |
| history 体积 | 单个 payload 默认上限约 2MB，单个 history 约 50MB 或 5 万个事件。证据原文和提示词快照存到对象存储，history 中只传引用。 |
| 敏感数据 | 配置 Payload Codec 加密 history 中的数据；Temporal UI 通过 Codec Server 解密，并限制访问权限。 |
| 长循环 | Manifest 限制最大步数；循环过长时使用 continue-as-new 截断历史。 |
| 预算 | Workflow 维护步数、金额、时长计数，并为最后的汇总调用预留预算，保证预算耗尽时也能输出 `PARTIAL` 报告。 |

## 证据与报告

- 工具网关为每次成功的工具调用生成 `evidence_id`，记录工具名、查询参数、时间范围、结果摘要和原文引用，以及跳转到原系统的链接（例如指标看板）。
- 报告使用平台统一的 schema：结论、证据引用、建议、待确认事项、`outcome`。
- 报告中的每条结论必须引用至少一个已存在的 `evidence_id`，链接由平台生成，不由模型编写。CI 评测和线上都可以自动校验这一点。

## 审批写入（第二阶段）

```mermaid
sequenceDiagram
    autonumber
    actor Approver as 审批人
    participant UI as 对话界面
    participant API as 会话服务
    participant T as Temporal Workflow
    participant G as 工具网关
    participant J as Jira

    T->>T: 生成工单草稿与 action_id，保存参数摘要，进入 WAITING_APPROVAL
    T-->>UI: 推送审批卡片
    Approver->>UI: 批准指定动作与参数摘要
    UI->>API: 提交审批
    API->>T: Workflow Update（validator 校验审批人身份、有效期、参数摘要）
    alt 校验失败
        T-->>API: 拒绝，返回原因
    else 校验通过
        T-->>API: 状态转换已确认
        T->>G: Activity：执行 action_id
        G->>G: 重新校验当前权限、有效期、参数摘要
        G->>J: 按 action_id 标签搜索是否已创建
        alt 已存在
            J-->>G: 已有 issue_id
        else 不存在
            G->>J: 创建工单，写入 action_id 标签
            J-->>G: issue_id
        end
        G-->>T: 记录工单引用
    end
    opt 写入后响应丢失，搜索也无法确认
        G-->>T: 进入 NEEDS_RECONCILIATION，保留同一 action_id
    end
```

- 审批绑定 `run_id`、步骤、目标、规范化参数的摘要和有效期。参数变化后需要重新审批。
- 审批人不能是运行的发起人。
- 使用 Temporal Workflow Update 而不是 Signal：Update 自带 validator，可以同步返回「审批是否被接受」。
- **真实 Jira 没有原生的幂等键。** 只能把 `action_id` 写入标签或自定义字段，创建前先用 JQL 搜索。JQL 搜索存在索引延迟，并发时仍可能重复创建。因此模拟 Jira 必须按同样的语义实现：不提供幂等键、搜索结果最终一致，否则验收结论会偏乐观。

## 实施顺序与验收

| 阶段 | 交付与验收 |
| --- | --- |
| DNS 诊断 | 通过对话界面或 CLI 提交，查看带证据的报告。重复提交只产生一个任务；Worker 重启后可恢复；越权的任务和工具调用被拒绝；预算耗尽时得到 `PARTIAL` 报告。 |
| 发布失败分析 | 复用已有的会话、运行时、授权、计量和审计，只新增 Agent 代码、Manifest 和评测集。验证旧版本的任务可以完成，回滚后新任务使用目标版本。 |
| 模拟工单 | 验证批准、拒绝、超时和权限撤销。模拟「写入成功但响应丢失」与「搜索索引延迟」，确认最终只有一张工单，或进入人工核对。 |

## 评测

- 模型、提示词、工具和 Manifest 的变更都触发 CI 评测，使用脱敏或模拟的案例。
- 模型输出存在随机性，每个案例多次运行，按通过率阈值判定，而不是逐字比对。
- 自动检查报告中的结论是否都引用了有效的 `evidence_id`。
- 线上记录平台延迟、排队时间、任务失败率，以及诊断成功率（来自用户反馈）、证据准确性和每次成功诊断的成本。

## 参考

- [Temporal Workflow ID 与启动](https://docs.temporal.io/develop/python/client/temporal-client)
- [Temporal Workflow Message Passing](https://docs.temporal.io/encyclopedia/workflow-message-passing)
- [Temporal Payload Codec](https://docs.temporal.io/payload-codec)
- [Transactional Outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)
- [Demystifying Evals for AI Agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)
