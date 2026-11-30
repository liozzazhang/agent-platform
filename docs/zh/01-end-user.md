# 01 终端用户层：对话入口与连接凭证

[返回总览](00-overview.md) · [English](../en/01-end-user.md)

## 目标与非目标

**目标**

- 值班员通过 Web 对话界面或 CLI 使用 Agent，无需了解 API。
- Agent 访问运维系统所需的凭证由平台统一存储、注入和审计，Agent 代码与模型都接触不到密钥。
- 连接和权限配置使用平台统一的格式，任何 Agent 都不能自定义。

**非目标**

- 首版不提供 IM 机器人入口，后续可作为会话 API 的又一个客户端接入。
- 首版只接入企业 SSO，用于平台登录和费用归属。委托用户身份（OIDC Token Exchange）和目录同步（SCIM）只预留接口，不实现，见 [05 开发指南](05-development.md#扩展点接口)。

## 一、对话入口

### 会话模型

```mermaid
flowchart LR
    Session["Session 会话"] -->|"包含多个"| Turn["Turn 轮次"]
    Turn -->|"触发一个或多个"| Run["Run 运行"]
    Run -->|"产生"| Steps["Step：模型调用 / 工具调用"]
    Run -->|"输出"| Report["报告与证据"]
```

- **Session** 绑定一个 Agent 和一个用户，记录对话历史。
- **Turn** 是一问一答。用户切换模型或连接后，从下一个 Turn 开始生效。
- **Run** 是持久化执行单元，开始时锁定 Agent 版本、连接、模型和预算，详见 [04 运行时](04-runtime.md)。

### 入口形态

| 入口 | 说明 |
| --- | --- |
| Web 对话界面 | 主要入口。左侧会话列表，中间对话流，右侧显示证据、连接和本次用量。 |
| CLI | 面向习惯命令行的值班员。`agentctl login` 使用 OIDC Device Code 登录，`agentctl chat dns-diagnosis` 进入交互式对话。 |
| 会话 API | Web 和 CLI 都是这套公开 API 的客户端。告警系统等集成方也使用它，但不作为主要入口。 |

### 会话 API

| 接口 | 说明 |
| --- | --- |
| `POST /v1/sessions` | 创建会话，指定 `agent_id`，可选初始模型和连接。 |
| `POST /v1/sessions/{id}/turns` | 发送一轮消息，返回 `turn_id`，附 `Idempotency-Key`。 |
| `GET /v1/sessions/{id}/turns/{turn_id}/stream` | SSE 流式返回 token、步骤进度、操作卡片和最终报告。 |
| `POST /v1/sessions/{id}/actions/{action_id}` | 响应对话中的操作卡片：审批、补充连接、确认超额。 |
| `GET /v1/sessions` · `GET /v1/sessions/{id}` | 会话列表与详情。 |

### 流式输出

模型生成的 token 不经过 Temporal history，以免历史体积过大。运行时把 token 写入旁路通道（NATS JetStream，每个 run 一个 subject，只保留 10 分钟），会话服务订阅后通过 SSE 推给客户端。最终结果和关键步骤仍写入 Temporal 和 PostgreSQL，客户端断线重连时先补齐已持久化的内容，再继续订阅实时流。

```mermaid
sequenceDiagram
    autonumber
    actor User as 值班员
    participant UI as 对话界面
    participant API as 会话服务
    participant RT as 运行时 Worker
    participant Bus as 旁路通道
    participant DB as PostgreSQL

    User->>UI: 输入问题
    UI->>API: POST /turns
    API->>DB: 保存轮次，写入 outbox
    API-->>UI: 202 + turn_id
    UI->>API: GET /stream（SSE）
    API->>DB: 读取已持久化的事件
    API-->>UI: 补发历史事件
    RT->>Bus: 发布 token 与步骤进度
    Bus-->>API: 订阅转发
    API-->>UI: 实时推送
    RT->>DB: 持久化步骤结果与最终报告
    API-->>UI: 推送 report.completed，关闭流
```

### 对话内操作卡片

以下情况不让用户离开对话，而是在对话流中插入一张卡片：

| 卡片 | 触发条件 | 用户操作 |
| --- | --- | --- |
| 缺少连接 | Manifest 要求的 Connector Type 没有可用的 Connection | 选择团队连接，或新建个人连接 |
| 写操作审批 | 风险等级为 T1 的 Agent 要执行写操作 | 审批人批准或拒绝，详见 [04 运行时](04-runtime.md) |
| 预算不足 | 预留金额超过剩余预算 | 切换更便宜的模型，或发起提额申请，详见 [03-3](03-3-quota-and-sso.md) |

## 二、连接与凭证

### 结论：凭证归平台管理，格式由平台统一

Agent 只声明「需要哪类连接、需要多大的权限范围」。凭证的存储、选择、注入和审计都由平台完成。原因有三点：

1. **权限计算需要统一的词表。** 平台要对用户权限、Agent 声明、连接权限取交集，三者必须使用同一套权限范围名称。
2. **审计需要统一的结构。** 每次工具调用要记录用了哪个连接、什么权限、访问了什么目标，格式不统一就无法集中审计。
3. **用户体验需要统一的页面。** 连接管理页面按 schema 自动渲染表单，不需要每个 Agent 各做一套配置界面。

这和 [Airbyte connector spec](https://docs.airbyte.com/connector-development/connector-specification-reference)、[n8n credential types](https://docs.n8n.io/integrations/creating-nodes/build/reference/credentials-files/)、[Terraform provider schema](https://developer.hashicorp.com/terraform/plugin/framework/handling-data/schemas) 的做法一致：系统接入的格式由平台定义，使用方只引用。

### 三层模型

```mermaid
flowchart LR
    subgraph platform [平台维护]
        CT["Connector Type<br/>认证方式、配置 schema、权限范围词表"]
    end
    subgraph owner [用户或团队填写]
        CN["Connection<br/>具体实例与凭证"]
    end
    subgraph dev [Agent 开发者声明]
        MF["Manifest<br/>引用 Connector Type 与权限范围"]
    end
    CT -->|"按 schema 实例化"| CN
    CT -->|"被引用"| MF
    MF -.->|"运行时匹配"| CN
```

**Connector Type 示例**（平台维护，每类系统一份）：

```yaml
apiVersion: platform/v1
kind: ConnectorType
metadata:
  name: kubernetes
spec:
  authMethods: [serviceAccountToken, oidcTokenExchange]
  configSchema:
    type: object
    required: [cluster, apiServer]
    properties:
      cluster:   { type: string, description: 集群标识 }
      apiServer: { type: string, format: uri }
      namespaces:
        type: array
        items: { type: string }
        description: 允许访问的命名空间，留空表示全部
  secretFields: [token, caCert]
  scopes:
    - name: k8s:read:events
      description: 读取 Event
    - name: k8s:read:pods
      description: 读取 Pod 元数据与状态，不含 env 与 Secret 引用的值
    - name: k8s:read:logs
      description: 读取容器日志，结果经过脱敏
  deniedAlways: [secrets, pods/exec, pods/attach]
```

**Connection 示例**（团队管理员在连接页面按上面的 schema 填写）：

```yaml
kind: Connection
metadata:
  name: team-dns-prod-east-readonly
  owner: { type: team, id: team-dns }
spec:
  connectorType: kubernetes
  authMethod: serviceAccountToken
  config:
    cluster: prod-east
    apiServer: https://k8s.prod-east.example.internal
    namespaces: [kube-system, dns]
  grantedScopes: [k8s:read:events, k8s:read:pods]
  secretRef: secret://connections/team-dns-prod-east-readonly
  sharedWith: { teams: [team-dns, team-sre] }
```

**Manifest 中的引用**（Agent 开发者编写，不含任何凭证）：

```yaml
spec:
  connections:
    - connectorType: kubernetes
      scopes: [k8s:read:events, k8s:read:pods]
      targetFrom: input.cluster
    - connectorType: prometheus
      scopes: [prom:read:query]
      targetFrom: input.cluster
```

`targetFrom` 表示连接的目标由用户输入决定，平台据此筛选目标匹配的 Connection，并在运行时拦截访问其他目标的工具调用。

### 新增系统的流程

Agent 要接入平台尚未支持的系统时，开发者提交新的 Connector Type（schema、权限范围词表、对应的 MCP 工具实现），由平台团队审核。审核重点是权限范围的粒度是否足够细、`deniedAlways` 是否覆盖了高危操作。审核通过后，所有 Agent 都可以引用。

### 三种身份模式

| 模式 | 适用场景 | 优点 | 缺点 | 阶段 |
| --- | --- | --- | --- | --- |
| 委托用户身份 | 目标系统支持企业 SSO（例如接入 OIDC 的 Kubernetes、Argo CD、Grafana） | 目标系统看到的就是用户本人，权限和审计天然准确 | 依赖目标系统支持 OIDC 和 Token Exchange | 首版预留接口，第二阶段实现 |
| 用户或团队自带凭证 | 目标系统只支持静态 Token 或账号 | 适用面广，权限可以按团队细分 | 凭证需要轮换，平台要安全存储 | 第一阶段 |
| 平台服务身份 | 只读、低敏感、所有团队都需要的数据 | 配置最少 | 目标系统看不到真实用户，必须由平台 ACL 补足 | 第一阶段，仅限只读 |

解析顺序：同一个工具调用，优先使用委托用户身份（首版未实现，工具网关直接跳过这一步）；没有时使用用户个人连接；再没有时使用用户所在团队的连接；平台服务身份只用于 Connector Type 明确允许的只读范围。

### 有效权限取交集

![凭证解析与权限交集](../../assets/diagrams/zh/03-credential-resolution.gif)

一次工具调用的有效权限为：

```math
\text{有效权限} = \text{用户权限} \cap \text{Manifest 声明的权限上限} \cap \text{Connection 授予的权限}
```

- **用户权限**：委托身份时由目标系统判断；其他模式下由平台 ACL 判断，例如「team-dns 可以访问 prod-east 的 kube-system 和 dns 命名空间」。
- **Manifest 声明**：经过审核的 Agent 权限上限，防止 Agent 被提示注入后越权。
- **Connection 授予**：连接本身配置的权限范围。

取交集是为了防止「confused deputy」问题：平台持有高权限凭证，用户借助 Agent 做到了自己本来无权做的事。

```mermaid
sequenceDiagram
    autonumber
    participant W as Agent Worker
    participant G as 工具网关
    participant DB as 运行记录
    participant ACL as 平台 ACL
    participant V as 凭证库
    participant S as 目标系统

    W->>G: call_tool(run_id, k8s.list_events, cluster=prod-east)
    G->>DB: 按 run_id 查询用户、团队、Agent 版本、锁定的连接
    DB-->>G: 运行上下文（不信任 Worker 传入的身份）
    G->>G: 校验目标是否在本次运行的范围内
    G->>ACL: 查询用户对 prod-east 的权限
    ACL-->>G: 允许 kube-system、dns 命名空间的只读
    G->>G: 用户权限、Manifest 上限、连接权限三者取交集
    alt 交集包含所需权限
        G->>V: 读取连接凭证（短时缓存）
        V-->>G: token
        G->>S: 以连接身份调用，参数已限制在交集内
        S-->>G: 结果
        G->>G: 脱敏，生成 evidence_id，写审计
        G-->>W: 结构化证据
    else 交集不足
        G->>G: 写审计（拒绝原因）
        G-->>W: 拒绝，返回缺少的权限范围
    end
```

### 凭证存储

首版现有基础设施只有企业 SSO，没有现成的密钥管理系统，存储后端尚未确定。因此平台代码只依赖一个 `CredentialStore` 接口，Connection 中的 `secretRef` 使用与后端无关的 `secret://` 地址，后端选定后只需新增一个实现。

| 后端 | 说明 | 优点 | 缺点 | 状态 |
| --- | --- | --- | --- | --- |
| `local` | 密文存 PostgreSQL，主密钥来自本地文件或环境变量 | 零依赖 | 主密钥保护弱，只适合开发和测试 | 开发环境使用 |
| `kms-envelope` | 每个凭证用独立数据密钥加密，数据密钥由云 KMS 主密钥加密，密文存 PostgreSQL | 依赖少，上线快 | 轮换、访问审计、租约要自己实现 | 候选 |
| `openbao` | 凭证存放在 OpenBao 的 KV 引擎，工具网关用 Kubernetes 工作负载身份认证 | 成熟的审计、租约、动态凭证 | 多运维一套有状态系统 | 候选 |

[OpenBao](https://openbao.org/) 是 HashiCorp Vault 的开源分支。2023 年 HashiCorp 把 Vault 的许可证改为 BSL 后，社区基于最后一个 MPL 2.0 版本分叉出 OpenBao，由 Linux Foundation 托管。它的 API 与 Vault 基本兼容，提供 KV 存储、加密即服务（Transit）、动态凭证、PKI、Kubernetes 认证和审计日志。

无论选哪个后端，都遵守同一条规则：**只有工具网关能读取凭证明文。** 会话服务在用户创建连接时只能写入，Worker 与 Agent 代码没有任何读取路径。

### 首版落地方案

1. 平台团队提供 Kubernetes、Prometheus、Argo 三个 Connector Type。
2. 团队管理员为本团队按环境创建只读连接，并在平台 ACL 中声明「团队可访问哪些环境和命名空间」。
3. 用户个人连接只用于少数需要个人身份的系统，例如个人 Jira Token。
4. Worker 通过 NetworkPolicy 禁止直连运维系统，只能访问工具网关和模型网关。

## 提示注入防护

Kubernetes Event、日志、Argo 报错、告警描述都可能包含外部可控的文本。平台从三个层面限制其影响：

- **权限层**：有效权限取交集，目标范围在会话开始时锁定。即使模型被诱导，也无法访问范围外的资源。
- **数据层**：工具结果在提示词中标记为不可信数据，与系统指令分开。
- **输出层**：报告和工单草稿在展示或提交审批前经过脱敏。

## 参考

- [MCP Authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization)：明确禁止把用户 token 原样透传给下游服务。
- [RFC 8693 OAuth 2.0 Token Exchange](https://www.rfc-editor.org/rfc/rfc8693)
- [RFC 8628 OAuth 2.0 Device Authorization Grant](https://www.rfc-editor.org/rfc/rfc8628)
- [Amazon Bedrock AgentCore Identity](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/identity.html)
- [OWASP Top 10 for LLM Applications](https://genai.owasp.org/llm-top-10/)：Excessive Agency 与 Prompt Injection。

## 待确认事项

- 平台 ACL 的初始数据来源：手工维护，还是从现有 CMDB 或服务目录同步。
- 凭证存储后端选 `kms-envelope` 还是 `openbao`，以及部署归属。上线生产前必须确定。
