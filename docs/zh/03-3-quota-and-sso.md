# 03-3 平台能力层：配额与 SSO

[返回总览](00-overview.md) · [English](../en/03-3-quota-and-sso.md)

## 目标与非目标

**目标**

- 以金额为单位，把模型预算分配到团队和个人，超出时及时拦截。
- 每一笔费用都能明确归属到某个团队。
- 用户通过企业 SSO 登录，团队和成本中心从 SSO 信息中获得。

**非目标**

- 首版不做财务结算（Chargeback），只做 Showback。

## 一、配额模型

### 层级

参考 [Cursor Teams 和 Enterprise 的限额设计](https://cursor.com/docs/account/teams/pricing)：团队有总预算，成员有默认限额，可以按成员或按组单独调整。

```mermaid
flowchart TB
    Org["组织总预算<br/>可选"] --> Team["团队月度预算<br/>例如 team-dns：2000 USD"]
    Team --> Default["成员默认限额<br/>例如每人 100 USD"]
    Team --> Group["SSO 组覆盖<br/>例如 dns-oncall：300 USD"]
    Team --> Member["成员覆盖<br/>例如 alice：500 USD"]
    Team --> AgentCap["Agent 上限<br/>可选"]
    Run["单次运行预算<br/>来自 Manifest"]
```

### 生效限额的计算

一个用户可能同时命中多条规则。Cursor Enterprise 的做法是取最高的一条，目的是避免误伤用户。对于以成本控制为首要目标的内部平台，建议的规则是：

1. 有成员覆盖时，使用成员覆盖；
2. 否则，如果用户属于一个或多个设置了覆盖的 SSO 组，取其中最高的一条；
3. 否则，使用团队的成员默认限额；
4. 以上结果都不能超过团队剩余预算。

| 做法 | 优点 | 缺点 |
| --- | --- | --- |
| 取最高（Cursor） | 不会因为某条规则配置得过低而误伤用户 | 加入一个高额度组就能绕过个人限制 |
| 取最低 | 成本最可控 | 规则一多，用户很难理解自己为什么被限制 |
| 按优先级（建议） | 个人覆盖最明确，组之间取最高，整体受团队预算约束 | 需要在界面上展示「当前生效的是哪条规则」 |

### 配额维度

| 维度 | 单位 | 作用 |
| --- | --- | --- |
| 预算 | 金额（USD，展示时可换算 CNY） | 主要的成本控制手段，按目录价成本扣减 |
| RPM / TPM | 每分钟请求数、token 数 | 按模型限流，保护供应商额度，不用于计费 |
| 并发运行数 | 个 | 防止告警风暴等情况下大量任务同时运行 |
| 单次运行预算 | 金额、步数、时长 | 来自 Manifest，防止单个任务失控 |

预算周期默认为自然月，时区可配置。内部模型服务按参考价扣减配额，但没有实际支出。可以为它按周给每人发放一定的「包含额度」，类似 Cursor 每周刷新的用量池，用完后再从团队预算中扣减。

## 二、先预留，后结算

模型调用的实际费用在调用结束后才知道。为了避免并发调用同时透支，采用「先预留、后结算」：

```mermaid
sequenceDiagram
    autonumber
    participant GW as 模型网关
    participant Q as 配额服务
    participant L as 配额账本
    participant P as 模型供应商

    GW->>Q: reserve(run_id, user, team, 估算金额)
    Q->>Q: 计算生效限额：成员覆盖、组覆盖、默认值、团队剩余
    Q->>L: 原子扣减可用额度：可用 = 限额 − 已结算 − 预留中
    alt 可用额度足够
        L-->>Q: reservation_id，TTL 10 分钟
        Q-->>GW: 预留成功
        GW->>P: 调用模型
        P-->>GW: 响应与 usage
        GW->>Q: settle(reservation_id, 实际金额)
        Q->>L: 追加结算记录，释放预留
        Q->>Q: 检查是否跨过 80% 或 100% 阈值
    else 可用额度不足
        Q-->>GW: 拒绝，返回生效规则与剩余额度
    end
    Note over Q,L: 预留超时未结算时自动释放，并追加一条释放记录
```

- **估算金额** = 估算的输入 token × 输入单价 + `max_tokens` × 输出单价，单价来自该模型当前生效的价目卡。
- **账本只追加**：预留、结算、释放、调整各是一条记录，余额由记录汇总得出，可以完整追溯。
- **实现**：首版用 PostgreSQL 的条件更新完成原子扣减（`UPDATE ... WHERE 可用 >= 估算金额`），内部平台的调用量足够支撑。并发量增长后，热点计数可以迁到 Redis，PostgreSQL 仍作为账本。

### 超出预算时的行为

| 情况 | 行为 |
| --- | --- |
| 软限制（80%） | 继续使用，通知用户和团队管理员 |
| 硬限制（100%） | 新的模型调用被拒绝。只暂停该用户或该团队，其他人不受影响 |
| 运行中途触发硬限制 | 允许一次小额透支（例如 0.5 USD），用于生成「部分完成」的报告，避免用户什么都拿不到 |
| 对话中提示 | 显示预算不足卡片：当前生效的规则、剩余额度，可以切换到更便宜的模型，或发起提额申请 |

## 三、费用归属

| 场景 | 费用记到 | 说明 |
| --- | --- | --- |
| 用户在对话中使用 Agent | 用户所属团队（来自 SSO） | 同时记录 Agent 维度，Agent 负责团队可以看到自己 Agent 的总成本 |
| 用户属于多个团队 | 用户在会话中选择的团队，默认为主团队 | 会话开始时锁定 |
| 告警系统触发的运行 | 该服务身份的所属团队 | 服务身份注册时必须指定所属团队 |
| Agent 开发测试、CI 评测 | Agent 负责团队的开发预算 | 与生产预算分开统计 |

## 四、提额申请

```mermaid
sequenceDiagram
    autonumber
    actor User as 用户
    participant UI as 对话界面
    participant Q as 配额服务
    actor Admin as 团队预算负责人
    participant N as 通知服务

    User->>UI: 在预算不足卡片中申请临时提额，填写金额与理由
    UI->>Q: 创建提额申请
    Q->>N: 发布 approval.requested
    N-->>Admin: IM 通知
    Admin->>Q: 批准，设置额度与有效期
    Q->>Q: 追加成员临时覆盖，记录审计
    Q-->>UI: 推送额度已更新
    Note over Q: 到期后临时覆盖自动失效
```

团队总预算的调整由组织层面的预算负责人审批，流程相同。

## 五、SSO

### 登录方式

| 客户端 | 方式 | 说明 |
| --- | --- | --- |
| Web 对话界面 | OIDC 授权码 + PKCE | 标准浏览器登录 |
| CLI | OIDC Device Code（[RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)） | `agentctl login` 显示验证码，用户在浏览器中完成登录 |
| 告警系统等服务 | OAuth Client Credentials | 服务身份在平台注册，只能触发 T0 只读 Agent |

### 团队映射

```mermaid
sequenceDiagram
    autonumber
    actor User as 用户
    participant UI as Web 或 CLI
    participant IdP as 企业 SSO
    participant API as 平台 API
    participant Map as 团队映射表

    User->>UI: 登录
    UI->>IdP: OIDC 授权请求
    IdP-->>UI: ID Token（含 email、groups）
    UI->>API: 携带 Token 访问
    API->>API: 校验签名、受众、有效期
    API->>Map: groups 映射到平台团队与成本中心
    Map-->>API: 主团队、所属团队列表、成本中心
    API-->>UI: 会话建立，显示可用 Agent 与剩余预算
```

- 团队映射表维护「SSO 组 → 平台团队 → 成本中心」的对应关系，由平台管理员配置，变更记入审计。
- 用户离职或被移出 SSO 组后，下一次 Token 校验即失去对应团队的权限；个人连接被停用，等待清理。首版只依赖登录 Token 中的信息；目录同步预留 `DirectoryProvider` 接口，企业 SSO 支持 SCIM 后再接入实时的用户停用事件。
- Agent 的 `visibility` 也按 SSO 组判断，见 [02](02-agent-management.md)。

### 服务身份

| 字段 | 说明 |
| --- | --- |
| `client_id` | 在企业 SSO 中注册的客户端 |
| `owner_team` | 所属团队，费用记到这里 |
| `allowed_agents` | 允许触发的 Agent 列表，只能是 T0 |
| `max_concurrency` | 最大并发运行数 |
| `dedup_key` | 告警指纹加时间窗口生成幂等键，避免告警风暴重复触发，详见 [04](04-runtime.md) |

## 参考

- [Cursor Team Pricing](https://cursor.com/docs/account/teams/pricing) · [Cursor Spend Limits](https://cursor.com/help/account-and-billing/spend-limits)
- [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html)
- [RFC 7636 PKCE](https://www.rfc-editor.org/rfc/rfc7636)
- [FinOps Foundation: Chargeback and Showback](https://www.finops.org/framework/capabilities/invoicing-chargeback/)

## 待确认事项

- SSO 组与团队、成本中心的映射数据来源：SSO 组信息，还是人事系统。
- 预算周期的时区，以及各团队初始预算的确定方式。
