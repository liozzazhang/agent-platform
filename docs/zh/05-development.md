# 05 开发指南：项目结构与框架

[返回总览](00-overview.md) · [English](../en/05-development.md)

本文是开发前的约定：代码放在哪里、模块之间怎么依赖、哪些地方预留了接口、所有代码共同遵守的规则。设计文档 00–04 回答「做什么」，本文回答「怎么组织代码」，[06 代码与排障索引](06-code-index.md)回答「某个东西在哪里」。

## 技术选型

| 领域 | 选型 | 理由 |
| --- | --- | --- |
| 后端、SDK、CLI 语言 | Python 3.12 | Temporal、OpenAI、MCP 都有成熟的官方 Python SDK；Agent 开发者最熟悉 Python。 |
| 包管理 | uv workspace | 一个仓库多个包，统一锁文件（含哈希），安装速度快；用 `exclude-newer` 推迟引入刚发布的版本，降低供应链投毒风险。 |
| Web 框架 | FastAPI + Pydantic v2 | 由类型自动生成 OpenAPI，Web 和 CLI 客户端都从 OpenAPI 生成。 |
| 持久化执行 | Temporal（Python SDK） | 见 [04](04-runtime.md)。 |
| 数据库 | PostgreSQL 16，SQLAlchemy 2（async），Alembic 迁移 | 业务数据、outbox、账本放在同一个数据库，事务可以覆盖。 |
| 消息 | NATS JetStream | 同时承担 token 旁路通道（短期保留）和事件总线（持久化、可回放），少运维一套系统。任务分发由 Temporal 的 task queue 负责，不需要另一个任务队列。 |
| 对象存储 | 兼容 S3 的存储，本地用 SeaweedFS；代码只通过 S3 API（boto3）访问 | 存放证据原文和提示词快照。MinIO 开源版已停止维护，不再使用。 |
| 模型调用 | 官方 `openai` SDK，封装在 `ProviderAdapter` 中 | 首批供应商都兼容 OpenAI 协议，不引入 LiteLLM，理由见 [03-1](03-1-model-access-and-billing.md#七自建还是采用开源)。计量、价目卡和配额由平台自己实现。 |
| 工具协议 | MCP 官方 Python SDK | 每个 Connector Type 对应一个 MCP 工具服务。 |
| 可观测性 | OpenTelemetry SDK，structlog（JSON 日志） | 见 [03-2](03-2-observability-and-events.md)。 |
| Web 前端 | React + Vite + TypeScript，TanStack Query | 客户端代码由 OpenAPI 生成。 |
| CLI | Typer + httpx | 与后端共用数据模型。 |
| 质量工具 | ruff、mypy（`packages/` 开启 strict）、pytest、import-linter；前端 eslint、vitest、Playwright | 依赖规则由 import-linter 在 CI 中检查。 |
| 部署 | Helm；本地用 Docker Compose | 每个服务一个镜像。 |

## 目录结构

```text
agent-platform/
├── README.md
├── Makefile                      # 常用命令入口：bootstrap、up、migrate、dev、test、lint
├── pyproject.toml                # uv workspace 根，统一 ruff、mypy、pytest 配置
├── uv.lock
├── .importlinter                 # 模块依赖规则，见下文
├── .github/
│   ├── workflows/                # ci.yml、evals.yml、release.yml
│   └── pull_request_template.md
├── docs/
│   ├── zh/ · en/                 # 设计文档 00–04，开发文档 05–06
│   ├── adr/                      # 架构决策记录：0001-temporal-runtime.md ……
│   └── runbooks/                 # 线上操作手册：回滚、对账、手工录入汇率
├── assets/diagrams/              # 渲染好的动图与静态图
├── schemas/                      # 平台契约的唯一来源（JSON Schema）
│   ├── agent-manifest.v1.json
│   ├── connector-type.v1.json
│   ├── connection.v1.json
│   ├── model.v1.json
│   ├── rate-card.v1.json
│   ├── report.diagnosis.v1.json
│   └── events/                   # 每个 CloudEvents 类型一个 data schema
├── catalog/                      # GitOps 管理的平台数据，CI 校验后由 jobs 同步进数据库
│   ├── models/                   # gpt-frontier.yaml、deepseek-reasoner.yaml、qwen-max.yaml、corp-gpt-mini.yaml ……
│   ├── rate-cards/               # <模型>/<端点>/v<版本>.yaml，只追加
│   ├── connector-types/          # kubernetes.yaml、prometheus.yaml、argo.yaml
│   └── team-mappings/            # SSO 组 → 平台团队 → 成本中心
├── packages/                     # 共享库，不能单独部署
│   ├── core/                     # ap_core：配置、数据库会话、ID、Money、错误、日志、追踪、outbox、审计
│   ├── identity/                 # ap_identity：OIDC 校验、团队映射；TokenExchanger、DirectoryProvider 接口
│   ├── credentials/              # ap_credentials：CredentialStore 接口与 local 实现
│   ├── billing/                  # ap_billing：用量标准化、价目卡引擎、汇率换算
│   ├── quota/                    # ap_quota：生效限额计算、预留与结算账本
│   └── sdk/                      # platform_sdk：Agent 开发 SDK 与确定性检查
├── services/                     # 每个目录一个可部署单元，各自有 Dockerfile
│   ├── api/                      # ap_api：会话 API、Run API、管理 API、SSE
│   ├── dispatcher/               # ap_dispatcher：outbox 派发 Workflow、投递事件
│   ├── worker/                   # ap_worker：Temporal Worker 宿主，加载一个 Agent 版本
│   ├── tool-gateway/             # ap_toolgw：权限交集、凭证注入、脱敏、证据、审计
│   ├── model-gateway/            # ap_modelgw：协议适配、计量、配额
│   └── jobs/                     # ap_jobs：汇率同步、预留回收、目录同步、月度对账、凭证到期检查
├── connectors/                   # 每类系统一个 MCP 工具服务
│   ├── kubernetes/
│   ├── prometheus/
│   └── argo/
├── agents/                       # 平台托管的 Agent，每个都是独立的包
│   ├── dns-diagnosis/
│   │   ├── manifest.yaml
│   │   ├── src/dns_diagnosis/
│   │   ├── evals/                # 评测案例与通过阈值
│   │   └── tests/
│   └── release-failure-analysis/
├── web/                          # 对话界面
├── cli/                          # agentctl
├── mocks/                        # 本地与 CI 使用的模拟服务
│   ├── llm/                      # 兼容 OpenAI 协议，返回固定内容和各家风格的 usage
│   └── jira/                     # 没有幂等键、搜索最终一致，见 04
├── migrations/                   # Alembic，全平台共用一套迁移历史
├── deploy/
│   ├── compose/                  # 本地依赖：PostgreSQL、Temporal、NATS、SeaweedFS、Dex、OTel Collector、Jaeger
│   └── helm/agent-platform/      # 生产部署，每个服务一个子 chart
├── tests/
│   ├── e2e/                      # 基于 compose 的端到端用例
│   └── contract/                 # 服务间 API 与事件 schema 的契约测试
└── tools/
    ├── diagrams/                 # 动图渲染
    └── scripts/                  # 开发辅助脚本
```

### 服务内部结构

每个服务使用相同的分层，方便在不同服务之间切换时快速找到代码：

```text
services/model-gateway/
├── Dockerfile
├── pyproject.toml
├── src/ap_modelgw/
│   ├── main.py          # 进程入口：读取配置、组装依赖、启动服务
│   ├── settings.py      # 本服务的配置项
│   ├── api/             # HTTP 路由：只做参数校验和调用 service 层
│   ├── service/         # 业务流程：一个用例一个模块
│   ├── adapters/        # 外部系统适配：openai.py、deepseek.py、qwen.py、corp_llm.py
│   └── repo/            # 数据库访问：只在这里写 SQL
└── tests/
    ├── unit/
    └── integration/
```

- `api` 只能调用 `service`，`service` 通过 `repo` 和 `adapters` 访问外部，反方向不允许。
- 一个文件超过 400 行，或者一个模块同时承担两个用例，就拆分。

## 模块依赖规则

```mermaid
flowchart TB
    subgraph svc [services：可部署]
        API["api"]
        DSP["dispatcher"]
        WK["worker"]
        TG["tool-gateway"]
        MG["model-gateway"]
        JOB["jobs"]
    end
    subgraph pkg [packages：共享库]
        ID["identity"]
        CR["credentials"]
        BL["billing"]
        QT["quota"]
        SDK["sdk"]
        CORE["core"]
    end
    AG["agents/*"] --> SDK
    WK --> SDK
    API --> ID & CR & QT
    TG --> ID & CR
    MG --> BL & QT
    JOB --> BL & QT
    ID & CR & BL & QT --> CORE
    API & DSP & WK & TG & MG & JOB --> CORE
```

1. **`agents/*` 只能依赖 `platform_sdk`。** Agent 不能导入任何 `ap_*` 包，也不能直接使用网络库。这条规则保证 Agent 无法绕过网关。
2. **服务之间不互相导入代码。** 只通过 HTTP、MCP、Temporal 或事件通信。
3. **`packages/` 不依赖 `services/`。** 共享库之间只能依赖 `core`，不能横向依赖。
4. **每张表只有一个服务负责写入。** 其他服务通过 API 或事件获取数据。写入归属见 [06](06-code-index.md#数据表归属)。
5. **配额首版是库，不是服务。** `ap_quota` 被模型网关（预留与结算）、API（查询与管理）、jobs（回收过期预留）共用，原子性由 PostgreSQL 条件更新保证。设计文档中的「配额服务」在首版就是这个库。

以上规则写在 `.importlinter` 中，违反时 CI 失败。

## 服务清单

| 服务 | 职责 | 对外接口 | 依赖 |
| --- | --- | --- | --- |
| `api` | 会话、轮次、SSE、Run API、连接管理、配额查询与管理、Agent 目录 | HTTP `:8080`，OpenAPI 见 `services/api/openapi.json` | PostgreSQL、NATS、OIDC、CredentialStore（只写） |
| `dispatcher` | 读取 outbox，启动 Workflow，投递 CloudEvents | 无 | PostgreSQL、Temporal、NATS |
| `worker` | 运行一个 Agent 版本的 Workflow 和 Activity | 无，监听自己的 task queue | Temporal、模型网关、工具网关、NATS、对象存储 |
| `tool-gateway` | 工具调用的鉴权、凭证注入、脱敏、证据、审计 | MCP（Streamable HTTP）`:8082` | PostgreSQL、CredentialStore（读）、各 MCP 工具服务 |
| `model-gateway` | 模型调用的路由、协议适配、计量、配额 | 兼容 OpenAI 的 HTTP `:8081` | PostgreSQL、模型供应商 |
| `jobs` | 定时任务：`fx-sync`、`reservation-reaper`、`catalog-sync`、`monthly-reconcile` | 无 | PostgreSQL、汇率数据源 |
| `connectors/*` | 某一类系统的 MCP 工具实现，凭证由工具网关逐次注入 | MCP，仅工具网关可访问 | 目标系统 |

## 扩展点接口

尚未确定或首版不实现的能力，都先定义接口，代码只依赖接口。新增实现时不改调用方。

| 接口 | 位置 | 首版实现 | 预留 |
| --- | --- | --- | --- |
| `IdentityProvider` | `packages/identity/src/ap_identity/interfaces.py` | `oidc`：校验企业 SSO 签发的 Token | 无 |
| `TokenExchanger` | 同上 | 无。工具网关遇到需要委托身份的连接时返回 `IDENTITY_MODE_UNSUPPORTED` | `oidc-token-exchange`（RFC 8693） |
| `DirectoryProvider` | 同上 | 无。团队信息只来自登录 Token | `scim` |
| `CredentialStore` | `packages/credentials/src/ap_credentials/interfaces.py` | `local`（仅开发与测试） | `kms-envelope`、`openbao` |
| `ProviderAdapter` | `services/model-gateway/src/ap_modelgw/adapters/base.py` | `openai`、`deepseek`、`qwen`、`corp_llm`（兼容 Azure OpenAI，带令牌缓存） | `anthropic` |
| `UsageNormalizer` | `packages/billing/src/ap_billing/normalize/base.py` | `openai`（`corp_llm` 复用）、`deepseek`、`qwen` | 与适配器对应 |
| `FxRateSource` | `packages/billing/src/ap_billing/fx/sources/base.py` | `ecb`（基于欧洲央行参考汇率的公开 API）、`manual` | `cfets`（人民币汇率中间价） |
| `EventBus` · `StreamChannel` | `packages/core/src/ap_core/messaging.py` | `nats` | 无 |
| `Notifier` | `packages/core/src/ap_core/notify.py` | `webhook` | IM 平台 |

身份相关的三个接口：

```python
class IdentityProvider(Protocol):
    async def verify(self, token: str) -> Principal: ...


class TokenExchanger(Protocol):
    async def exchange(
        self, subject: Principal, audience: str, scopes: Sequence[str]
    ) -> AccessToken: ...


class DirectoryProvider(Protocol):
    async def changes_since(self, cursor: str | None) -> DirectoryChanges: ...
```

凭证存储接口。`resolve` 只允许在工具网关中调用，其他服务的依赖注入里不提供这个方法：

```python
class CredentialStore(Protocol):
    async def put(self, ref: SecretRef, fields: Mapping[str, str], actor: Principal) -> SecretVersion: ...
    async def rotate(self, ref: SecretRef, fields: Mapping[str, str], actor: Principal) -> SecretVersion: ...
    async def revoke(self, ref: SecretRef, actor: Principal) -> None: ...
    async def resolve(self, ref: SecretRef, run_id: RunId) -> Secret: ...
```

模型供应商与汇率：

```python
class ProviderAdapter(Protocol):
    provider: str
    async def complete(self, request: ChatRequest, endpoint: Endpoint) -> ProviderResponse: ...
    def stream(self, request: ChatRequest, endpoint: Endpoint) -> AsyncIterator[ProviderChunk]: ...


class UsageNormalizer(Protocol):
    provider: str
    def normalize(self, raw_usage: Mapping[str, Any], request: ChatRequest) -> NormalizedUsage: ...


class FxRateSource(Protocol):
    name: str
    async def fetch(self, day: date, base: str, quotes: Sequence[str]) -> Sequence[FxRate]: ...
```

实现通过配置选择，例如 `AP_CREDENTIAL_BACKEND=local`、`AP_FX_SOURCE=ecb`，由各服务的 `main.py` 在启动时组装。

## 统一约定

### ID

所有 ID 使用带前缀的 ULID，可以按时间排序，看到前缀就知道是什么对象：

| 前缀 | 对象 | 前缀 | 对象 |
| --- | --- | --- | --- |
| `ses_` | 会话 | `ev_` | 证据 |
| `turn_` | 轮次 | `ue_` | 用量事件 |
| `run_` | 运行，同时是 Temporal Workflow ID | `evt_` | CloudEvent |
| `step_` | 步骤 | `res_` | 配额预留 |
| `act_` | 需要审批的动作 | `fx_` | 汇率记录 |

### 金额

- 使用 `ap_core.money.Money(amount_micro: int, currency: Currency)`，禁止用 `float` 表示金额。
- 只有同币种可以相加；跨币种必须调用 `ap_billing.fx.convert(money, to=..., on=day)`，返回换算结果和 `fx_rate_id`。
- 取整只在最后一步进行，规则为四舍六入五成双（`ROUND_HALF_EVEN`）。

### 时间

- 一律使用带时区的 UTC 时间；数据库列使用 `timestamptz`。
- Workflow 代码通过 `ctx.now()` 获取时间，不能调用 `datetime.now()`。
- 预算周期、汇率日期等「按天」的概念，统一按 UTC 日期计算，展示时再转换时区。

### 错误

- HTTP 错误使用 [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) 的 `application/problem+json`，额外包含 `code`、`trace_id`，以及相关时的 `run_id`。
- `code` 使用大写下划线命名，例如 `QUOTA_EXCEEDED`，全量列表在 [06](06-code-index.md#错误码)。新增错误码时同步更新索引。
- 网关内部的错误分为「可重试」和「不可重试」两类，Temporal Activity 的重试策略只对前者生效。

### 日志

- structlog 输出 JSON。每条日志必带 `service`、`trace_id`、`span_id`；有上下文时带 `run_id`、`session_id`、`team_id`。
- 日志中禁止出现提示词正文、工具结果正文和任何凭证。`ap_core.logging` 内置脱敏过滤器，CI 中有对应的测试。

### 配置

- 使用 pydantic-settings，环境变量前缀为 `AP_`。每个服务的配置集中在 `settings.py`，全量列表在 [06](06-code-index.md#配置项)。
- 敏感配置（供应商 API Key、数据库密码）只从挂载的 Secret 文件读取，不写入镜像或仓库。
- 内部系统的地址（例如内部模型服务和它的令牌地址）同样只出现在部署配置中。仓库是公开的，代码、文档、`catalog/` 和测试样本中都不能出现内部主机名、内部系统的真实名称或 app key。本地配置放在 `.env.local`，`.env.*` 已加入 `.gitignore`，只提交不含真实值的 `.env.example`。

### API

- 路径带版本：`/v1/...`。破坏性变更只能出现在新版本中。
- 所有写接口支持 `Idempotency-Key`。
- `services/api/openapi.json` 由代码生成并提交到仓库，CI 检查是否与代码一致；Web 和 CLI 的客户端从它生成。

### 数据库

- 单一 PostgreSQL 实例，按领域分 schema：`core`、`billing`、`quota`、`audit`。`audit` schema 使用独立的数据库角色，应用账号只有插入权限。
- 迁移使用 Alembic，遵循「先扩展、再收缩」：先加新列并双写，旧代码全部下线后再删除旧列，保证滚动发布不中断。

### Temporal

- Namespace：`agent-platform`。Workflow 类型：`AgentRun`。
- Task queue 命名：`<agent>-v<主>-<次>-<修订>`，例如 `dns-diagnosis-v1-4-0`。
- Activity：`call_model`、`call_tool`、`write_status`、`save_report`、`emit_progress`。每个 Activity 单独配置超时和重试。

## 本地开发

```bash
make bootstrap   # 安装 uv 与 pnpm 依赖，安装 pre-commit
make up          # 启动 deploy/compose 中的依赖
make migrate     # Alembic 升级到最新版本
make seed        # 导入 catalog/、测试团队，以及 Dex 中的测试用户 alice、bob
make dev         # 本地启动全部服务，代码修改后自动重载
make test        # 单元测试与集成测试
make e2e         # 端到端测试
```

| 本地依赖 | 地址 | 用途 |
| --- | --- | --- |
| PostgreSQL | `localhost:5432` | 业务数据 |
| Temporal | `localhost:7233`，UI `localhost:8233` | 持久化执行 |
| NATS | `localhost:4222` | 事件与 token 流 |
| SeaweedFS | S3 接口 `localhost:8333` | 对象存储 |
| Dex | `localhost:5556` | 模拟企业 SSO，预置测试用户和 SSO 组 |
| OTel Collector + Jaeger | `localhost:4317`，UI `localhost:16686` | 本地查看链路 |
| mock-llm | `localhost:8090` | 模拟 OpenAI、DeepSeek、千问、内部模型服务（含令牌接口）的响应与 usage |
| mock-jira | `localhost:8091` | 第二阶段的写操作验证 |

本地默认把所有模型路由到 mock-llm，不消耗真实额度。需要调用真实模型时，在 `.env.local` 中配置供应商 API Key，并把 `AP_MODEL_ROUTING=real`。

## 测试分层

| 层级 | 范围 | 位置 | 何时运行 |
| --- | --- | --- | --- |
| 单元测试 | 纯函数与单个类：价目卡计算、生效限额、权限交集、脱敏 | 各包或服务的 `tests/unit/` | 每次提交 |
| 供应商样本测试 | 用真实响应样本固定 usage 的映射规则 | `packages/billing/tests/fixtures/<供应商>/` | 每次提交 |
| 集成测试 | 连接真实 PostgreSQL、NATS；Temporal 使用测试环境的时间跳跃 | 各服务的 `tests/integration/` | 每次提交 |
| 契约测试 | OpenAPI 与事件 schema 的兼容性 | `tests/contract/` | 每次提交 |
| 端到端测试 | 从 CLI 提交到拿到报告的完整路径，含重复提交、Worker 重启、越权拒绝 | `tests/e2e/` | 合并到主干前 |
| Agent 评测 | 每个可选模型多次运行，按通过率判定 | `agents/*/evals/` | Agent、模型、提示词、工具变更时 |

计费相关的代码（标准化、价目卡、汇率、账本）要求 100% 分支覆盖率，因为错误会直接影响所有团队的预算。

## CI 流水线

```mermaid
flowchart LR
    A["lint 与格式<br/>ruff、eslint"] --> B["类型检查<br/>mypy、tsc"]
    B --> C["依赖规则<br/>import-linter"]
    C --> D["schema 校验<br/>schemas/、catalog/"]
    D --> E["单元、样本、契约测试"]
    E --> F["集成测试"]
    F --> G["构建镜像"]
    G --> H{"改动涉及 Agent<br/>或模型目录？"}
    H -->|"是"| I["Agent 评测"]
    H -->|"否"| J["helm lint"]
    I --> J
```

## 开发流程

- 主干开发，短分支，提交信息使用 Conventional Commits，例如 `feat(billing): support tiered rate cards`。
- PR 模板中有检查项，涉及以下内容时必须在同一个 PR 中更新：

| 改动 | 需要同步更新 |
| --- | --- |
| 新增或修改数据表 | Alembic 迁移，[06 数据表归属](06-code-index.md#数据表归属) |
| 新增事件类型 | `schemas/events/`，[03-2 事件目录](03-2-observability-and-events.md)，[06 事件索引](06-code-index.md#事件索引) |
| 新增配置项 | 服务的 `settings.py`，[06 配置项](06-code-index.md#配置项) |
| 新增错误码 | [06 错误码](06-code-index.md#错误码) |
| 新增模块或移动代码 | [06 概念到代码](06-code-index.md#概念到代码) |
| 推翻或修改已有设计决策 | 新增一篇 ADR，并更新对应的设计文档 |

- ADR 放在 `docs/adr/`，文件名为 `NNNN-标题.md`，内容包括背景、决策、备选方案、后果。设计文档 00–04 中已经做出的决策（例如 Temporal、按金额计费、统一的连接格式、模型调用使用官方 SDK 而不引入 LiteLLM），在开始编码时各补一篇 ADR。

## 待确认事项

- 前端是否需要接入公司已有的组件库或设计规范。
- 生产环境的 Kubernetes 集群、PostgreSQL 和对象存储由谁提供。
- 镜像仓库与 Helm chart 仓库的位置。
