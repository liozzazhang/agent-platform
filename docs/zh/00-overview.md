# 总览：三层架构

[返回首页](../../README.md) · [English](../en/00-overview.md)

本平台面向内部运维团队。首要目标是**集中管理 Agent 的大模型配额与成本**，其次是让各团队能够在统一规范下开发、发布和维护自定义 Agent。值班员主要通过 Web 对话界面或 CLI 使用 Agent，API 同样开放，但不作为主要入口。

![三层架构总览](../../assets/diagrams/zh/01-architecture.gif)

## 文档索引

| 层级 | 文档 | 回答的问题 |
| --- | --- | --- |
| 终端用户层 | [01 对话入口与连接凭证](01-end-user.md) | 用户怎么用 Agent？Agent 访问运维系统的凭证怎么管理？ |
| Agent 管理层 | [02 Agent 开发、注册与发布](02-agent-management.md) | 平台和 Agent 的边界在哪里？Agent 怎么声明自己需要什么？ |
| 平台能力层 | [03-1 模型接入与计费](03-1-model-access-and-billing.md) | 每个模型计费规则不同，怎么换算成平台统一的费用？ |
| 平台能力层 | [03-2 日志、监控与事件](03-2-observability-and-events.md) | 一次对话从入口到模型和工具调用，怎么追踪和审计？ |
| 平台能力层 | [03-3 配额与 SSO](03-3-quota-and-sso.md) | 预算怎么分配到团队和个人？费用记在谁头上？ |
| 运行时 | [04 运行时](04-runtime.md) | 任务如何可靠执行、恢复、审批和回滚？ |
| 开发 | [05 开发指南：项目结构与框架](05-development.md) | 代码放在哪里？模块之间怎么依赖？有哪些统一约定？ |
| 开发 | [06 代码与排障索引](06-code-index.md) | 某个功能的代码在哪里？出了问题先看哪里？ |

## 三层职责

| 层级 | 负责方 | 提供什么 | 依赖什么 |
| --- | --- | --- | --- |
| 终端用户层 | 平台团队 | 对话界面、CLI、会话 API、连接管理页面、对话内审批 | SSO 身份、Agent 目录、运行时 |
| Agent 管理层 | 平台团队定规范，Agent 开发团队按规范交付 | Manifest 规范、Connector Type 目录、注册审核、发布回滚、评测门禁 | 运行时、模型目录 |
| 平台能力层 | 平台团队 | 模型网关、价目卡与计量、配额、SSO、链路追踪、事件、审计 | 外部模型供应商、企业 SSO |
| 运行时 | 平台团队 | 持久化执行、版本隔离、工具网关、审批写入 | PostgreSQL、Temporal、Kubernetes |

## 设计原则

1. **凭证和模型访问只能经过平台。** Agent 代码不持有任何密钥，也不直接调用模型供应商或运维系统。所有模型调用经过模型网关，所有工具调用经过工具网关。
2. **配置格式由平台统一规范。** 连接、权限范围、模型槽位、预算都使用平台定义的 schema，Agent 只能引用，不能自定义格式。
3. **有效权限取交集。** 一次工具调用实际拥有的权限，等于用户自身权限、Agent 声明的权限上限、连接本身权限三者的交集。
4. **每一笔用量都能归属到人和团队。** 每次模型调用都记录用户、团队、Agent、版本、会话和运行，金额按调用时生效的价目卡计算。
5. **Agent 只写领域逻辑。** 身份、凭证、模型路由、配额、审计、可观测性和持久化执行都由平台提供。

## 用户使用 Agent 的完整路径

![用户使用 Agent 的完整路径](../../assets/diagrams/zh/02-user-journey.gif)

```mermaid
sequenceDiagram
    autonumber
    actor User as 值班员
    participant UI as 对话界面 / CLI
    participant Catalog as Agent 目录
    participant Conn as 连接管理
    participant Quota as 配额服务
    participant RT as 运行时

    User->>UI: SSO 登录，选择「DNS 诊断」Agent
    UI->>Catalog: 读取该 Agent 当前版本的 Manifest
    Catalog-->>UI: 需要的 Connector Type、权限范围、模型槽位
    UI->>Conn: 查询用户和所属团队已有的连接
    alt 缺少所需连接
        Conn-->>UI: 缺少 kubernetes 只读连接
        UI-->>User: 引导选择团队连接或新建个人连接
    end
    UI->>Quota: 查询可选模型与剩余预算
    Quota-->>UI: 模型槽位可选列表与平台目录、配额的交集
    User->>UI: 选择模型，输入问题
    UI->>RT: 创建会话轮次，锁定版本、连接和模型
    RT-->>UI: 流式返回分析过程与诊断报告
```

## 术语表

| 术语 | 含义 |
| --- | --- |
| Session（会话） | 用户与某个 Agent 的一次对话，包含多轮。 |
| Turn（轮次） | 会话中的一问一答。一个轮次可以触发一个或多个 Run。 |
| Run（运行） | 一次持久化执行，锁定 Agent 版本、连接和模型，可恢复、可审计。 |
| Connector Type（连接器类型） | 平台为每类外部系统定义的统一 schema：认证方式、配置字段、权限范围词表。 |
| Connection（连接） | 用户或团队按 Connector Type 填写的具体实例，包含凭证。 |
| Manifest（Agent 定义文件） | Agent 开发者编写的说明书，声明身份、所需连接、权限上限、模型槽位等，随版本提交审核。 |
| 模型槽位 | Agent 按用途划分的模型位置，例如 `reasoning`、`summarize`，每个槽位有默认模型和可选列表。 |
| 价目卡（Rate Card） | 某个模型的计费规则：各计量项单价和条件倍率，有版本和生效时间。 |
| Usage Event（用量事件） | 每次模型调用产生的一条计量记录。 |
| Showback / Chargeback | FinOps 术语。Showback 是成本展示，不实际扣款；Chargeback 是把费用结算到成本中心。首版只做 Showback。 |
| MCP | Model Context Protocol，Agent 连接工具和数据源的开放协议。 |
| A2A | Agent2Agent 协议，Agent 之间互相发现和调用的开放协议。Agent Card 是其中每个 Agent 的公开自我描述。 |

## 分阶段路线

| 阶段 | 范围 |
| --- | --- |
| 第一阶段 | 对话入口（Web 与 CLI）、SSO 登录、平台托管的只读诊断 Agent、团队级连接、外部模型接入（OpenAI、DeepSeek、通义千问）、内部模型服务接入（按参考价计价）、价目卡计量与每日汇率、团队和成员预算、Showback 报表。委托用户身份、目录同步、凭证存储后端只预留接口。 |
| 第二阶段 | 经审批的写操作（先在模拟 Jira 验证）、委托用户身份（OIDC Token Exchange）、内部模型服务的正式单价、提额审批流程。 |
| 第三阶段 | 外部自托管 Agent 通过 A2A 接入、Chargeback 结算、跨 Agent 协作。 |

## 参考

- [CNCF Platforms White Paper](https://tag-app-delivery.cncf.io/whitepapers/platforms/)
- [Team Topologies](https://teamtopologies.com/key-concepts)
- [Model Context Protocol](https://modelcontextprotocol.io/)
- [A2A Protocol](https://a2a-protocol.org/)
- [FinOps Foundation: FOCUS](https://focus.finops.org/)
- [OpenTelemetry GenAI Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
