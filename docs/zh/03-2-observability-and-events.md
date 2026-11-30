# 03-2 平台能力层：日志、监控与事件

[返回总览](00-overview.md) · [English](../en/03-2-observability-and-events.md)

## 目标与非目标

**目标**

- 一次对话从入口到每一次模型调用和工具调用，都能用同一个 ID 串起来。
- 平台事件使用统一格式，便于通知、告警和外部系统订阅。
- 审计记录独立存储、只追加，满足合规要求。
- 提示词和模型输出的记录方式可控，默认脱敏。

**非目标**

- 不自建日志和指标存储，使用公司已有的可观测性后端（只要支持 OTLP 协议）。

## 一、遥测分类

| 类型 | 内容 | 存储 | 保留期建议 |
| --- | --- | --- | --- |
| 链路（Trace） | 会话、运行、步骤、模型调用、工具调用的耗时与属性 | 现有链路后端 | 14 天 |
| 指标（Metric） | 延迟、错误率、排队时间、token 与金额 | 现有指标后端 | 13 个月 |
| 日志（Log） | 服务运行日志，不含提示词正文 | 现有日志后端 | 30 天 |
| 事件（Event） | 业务状态变化：运行完成、审批请求、配额阈值 | 事件总线 + PostgreSQL | 90 天 |
| 审计（Audit） | 谁在什么时候以什么权限对什么资源做了什么 | 独立的只追加存储 | 按合规要求，建议 1 年以上 |
| 用量（Usage） | 每次模型调用的计量与金额 | PostgreSQL，见 [03-1](03-1-model-access-and-billing.md) | 长期 |

## 二、链路追踪

采用 [OpenTelemetry GenAI 语义约定](https://opentelemetry.io/docs/specs/semconv/gen-ai/)，各后端可以直接识别模型调用的属性。

### 层级

```mermaid
flowchart TB
    S["session<br/>gen_ai.conversation.id"] --> T["turn"]
    T --> R["run: invoke_agent<br/>gen_ai.agent.name"]
    R --> St1["step 1"]
    R --> St2["step 2"]
    St1 --> M1["chat<br/>gen_ai.request.model<br/>gen_ai.usage.*"]
    St2 --> TL["execute_tool<br/>gen_ai.tool.name"]
    TL --> GW["工具网关：鉴权与凭证解析"]
    GW --> EXT["目标系统调用"]
```

### 关键属性

| 属性 | 来源 | 说明 |
| --- | --- | --- |
| `gen_ai.operation.name` | OTel 标准 | `invoke_agent`、`chat`、`execute_tool` |
| `gen_ai.agent.name` · `gen_ai.agent.id` | OTel 标准 | Agent 名称与版本 |
| `gen_ai.conversation.id` | OTel 标准 | 会话 ID |
| `gen_ai.request.model` · `gen_ai.response.model` | OTel 标准 | 请求的模型与实际响应的模型快照 |
| `gen_ai.usage.input_tokens` · `gen_ai.usage.output_tokens` | OTel 标准 | token 数 |
| `gen_ai.tool.name` · `gen_ai.tool.call.id` | OTel 标准 | 工具名与调用 ID |
| `platform.run_id` · `platform.turn_id` | 平台扩展 | 运行与轮次 |
| `platform.team_id` · `platform.user_id` | 平台扩展 | 费用归属 |
| `platform.cost.list_micro_usd` | 平台扩展 | 本次模型调用的目录价成本 |
| `platform.evidence_id` | 平台扩展 | 工具调用产生的证据 ID |
| `platform.authz.decision` | 平台扩展 | 工具网关的授权结果：allow 或 deny |

Temporal 的 Workflow 和 Activity 通过 OpenTelemetry 拦截器自动生成 span，与上述 span 共享同一个 trace。`run_id` 同时作为 Temporal Workflow ID，可以从链路直接跳转到 Temporal 的执行历史。

## 三、事件

### 格式

所有平台事件使用 [CloudEvents](https://cloudevents.io/) 格式：

```json
{
  "specversion": "1.0",
  "id": "evt_01JF...",
  "source": "/platform/runtime",
  "type": "platform.run.completed",
  "time": "2026-12-03T08:16:40Z",
  "subject": "run_...",
  "datacontenttype": "application/json",
  "data": {
    "session_id": "ses_...",
    "agent_id": "dns-diagnosis",
    "agent_version": "1.4.0",
    "team_id": "team-dns",
    "status": "SUCCEEDED",
    "outcome": "CONCLUSIVE",
    "cost_list_micro_usd": 184000
  }
}
```

### 事件目录

| 类型 | 触发时机 | 主要订阅方 |
| --- | --- | --- |
| `platform.session.created` | 新建会话 | 统计 |
| `platform.run.started` · `platform.run.completed` · `platform.run.failed` · `platform.run.cancelled` | 运行状态变化 | 对话界面、告警系统回调 |
| `platform.approval.requested` · `platform.approval.decided` | 写操作审批 | 通知服务（IM、邮件） |
| `platform.model.call.completed` | 每次模型调用结束 | 用量存储、成本看板 |
| `platform.tool.call.denied` | 工具调用被拒绝 | 安全告警 |
| `platform.quota.threshold_reached` | 预算使用达到 80% 和 100% | 通知服务、团队管理员 |
| `platform.connection.created` · `platform.connection.expiring` · `platform.connection.revoked` | 连接变化与凭证即将过期 | 通知服务、连接所有者 |
| `platform.agent.published` · `platform.agent.rolled_back` | Agent 发布与回滚 | Agent 负责团队 |
| `platform.fx.sync_failed` | 汇率连续 3 天未能更新 | 平台团队 |
| `platform.provider.credential_expiring` | 模型供应商凭证在 30 天和 7 天内到期 | 平台团队 |

事件先与业务数据在同一事务中写入 outbox 表，再由投递器发布到事件总线（NATS JetStream），保证不丢失、至少一次投递。投递时把事件 `id` 放进 `Nats-Msg-Id` 消息头，JetStream 会在去重窗口内丢弃重复投递；超出窗口的重复仍可能到达，订阅方按 `id` 去重。

```mermaid
flowchart LR
    Svc["平台服务"] -->|"同一事务"| OB[("outbox")]
    OB --> Relay["投递器"]
    Relay --> Bus["事件总线"]
    Bus --> Notify["通知服务<br/>IM / 邮件"]
    Bus --> Dash["成本与质量看板"]
    Bus --> Sec["安全告警"]
    Bus --> Hook["外部 webhook 订阅"]
```

## 四、审计

### 记录内容

| 字段 | 说明 |
| --- | --- |
| `who` | 用户或服务身份、所属团队 |
| `on_behalf_of` | 告警系统等服务身份触发时，记录关联的告警或规则 |
| `what` | 操作：调用 Agent、工具调用、审批、创建连接、修改配额、发布 Agent |
| `target` | 资源：集群、命名空间、Jira 项目、连接 ID |
| `authz` | 授权结果、用户权限、Manifest 上限、连接权限及三者的交集 |
| `context` | `run_id`、`agent_version`、`connection_id`、`evidence_id` |
| `when` | 时间戳 |

### 存储要求

- 只追加：应用账号只有写入权限，没有修改和删除权限。
- 独立权限：审计数据只有安全和合规角色可以查询，与业务数据库的权限分开。
- 防篡改：按批次计算哈希链，或同步一份到公司 SIEM。

## 五、提示词与模型输出的记录策略

提示词和工具结果中可能包含日志、配置等敏感内容，记录方式分级控制：

| 级别 | 记录内容 | 默认 |
| --- | --- | --- |
| `metadata` | 只记录 token 数、模型、耗时，不记录正文 | 生产环境默认 |
| `redacted` | 记录脱敏后的正文（掩码 token、密码、IP、邮箱等） | 预发环境默认 |
| `full` | 记录完整正文，用于排查特定问题 | 需要审批，最长开启 24 小时，访问记入审计 |

报告和证据本身按会话权限存储，不受此策略影响。

## 六、指标、看板与 SLO

### 平台 SLO

| 指标 | 目标（初始建议） |
| --- | --- |
| 会话首个 token 延迟（P95，不含模型自身耗时） | < 1.5 秒 |
| 运行排队时间（P95） | < 10 秒 |
| 平台原因导致的运行失败率 | < 1% |
| 工具网关鉴权延迟（P95） | < 100 毫秒 |
| 用量事件写入延迟（P99） | < 5 秒 |

### 看板

| 看板 | 受众 | 内容 |
| --- | --- | --- |
| 平台健康 | 平台团队 | SLO、各组件延迟与错误、Temporal 队列积压、供应商错误率 |
| 成本 Showback | 团队管理员、管理层 | 按团队、用户、Agent、模型的目录价成本与趋势，USD 与 CNY |
| Agent 质量 | Agent 开发者 | 运行成功率、结论分布（明确、证据不足、部分完成）、用户反馈、平均步数与成本 |
| 安全 | 安全团队 | 工具调用拒绝次数、异常权限请求、连接变更 |

Agent 质量依赖用户反馈：对话界面在每份报告下方提供「结论正确 / 结论错误 / 不确定」的反馈入口，反馈与 `run_id` 关联。

## 参考

- [OpenTelemetry GenAI Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [CloudEvents Specification](https://github.com/cloudevents/spec)
- [Temporal OpenTelemetry Interceptor](https://docs.temporal.io/develop/python/observability)

## 待确认事项

- 现有可观测性后端的类型与 OTLP 接入方式。
- 审计数据的合规保留期。
- 通知渠道：使用哪个 IM 平台。
