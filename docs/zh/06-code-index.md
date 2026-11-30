# 06 代码与排障索引

[返回总览](00-overview.md) · [English](../en/06-code-index.md)

本文是查找表：改代码时找到对应的位置，排障时知道先看哪里。目录结构和依赖规则见 [05 开发指南](05-development.md)。

> 编码开始前，表中的路径是规划路径。之后每个 PR 只要新增或移动了模块、数据表、事件、配置项、错误码，都必须同步更新本文，CI 会检查表中的路径是否存在。

## 概念到代码

| 概念 | 设计文档 | 代码位置 | 关键符号 |
| --- | --- | --- | --- |
| 会话与轮次 API | [01](01-end-user.md) | `services/api/src/ap_api/api/sessions.py` | `create_session`、`create_turn` |
| SSE 流式输出与断线补发 | [01](01-end-user.md) | `services/api/src/ap_api/service/streaming.py` | `stream_turn` |
| 对话内操作卡片 | [01](01-end-user.md) | `services/api/src/ap_api/service/actions.py` | `ActionCard` |
| Run API 与幂等 | [04](04-runtime.md) | `services/api/src/ap_api/api/runs.py`、`service/idempotency.py` | `accept_run`、`IdempotencyKey` |
| outbox 写入 | [04](04-runtime.md) | `packages/core/src/ap_core/outbox.py` | `outbox.add` |
| 派发与事件投递 | [04](04-runtime.md) | `services/dispatcher/src/ap_dispatcher/service/` | `dispatch_runs`、`relay_events` |
| Agent 运行 Workflow | [04](04-runtime.md) | `services/worker/src/ap_worker/workflow.py` | `AgentRun` |
| Activity | [04](04-runtime.md) | `services/worker/src/ap_worker/activities/` | `call_model`、`call_tool`、`write_status` |
| 状态投影与序号 | [04](04-runtime.md) | `packages/core/src/ap_core/runs.py` | `project_status` |
| SDK Context | [02](02-agent-management.md) | `packages/sdk/src/platform_sdk/context.py` | `Context` |
| 确定性检查 | [02](02-agent-management.md) | `packages/sdk/src/platform_sdk/lint/` | `check_determinism` |
| Manifest 解析与校验 | [02](02-agent-management.md) | `schemas/agent-manifest.v1.json`、`packages/core/src/ap_core/manifest.py` | `load_manifest` |
| Agent 目录与发布指针 | [02](02-agent-management.md) | `services/api/src/ap_api/service/catalog.py` | `publish_version`、`rollback` |
| 有效权限交集 | [01](01-end-user.md) | `services/tool-gateway/src/ap_toolgw/service/authz.py` | `effective_scopes` |
| 连接选择与凭证解析 | [01](01-end-user.md) | `services/tool-gateway/src/ap_toolgw/service/credentials.py` | `resolve_connection` |
| 凭证存储接口 | [01](01-end-user.md) | `packages/credentials/src/ap_credentials/` | `CredentialStore` |
| 脱敏 | [01](01-end-user.md) | `services/tool-gateway/src/ap_toolgw/service/redact.py` | `redact` |
| 证据 | [04](04-runtime.md) | `services/tool-gateway/src/ap_toolgw/service/evidence.py` | `record_evidence` |
| 模型路由 | [03-1](03-1-model-access-and-billing.md) | `services/model-gateway/src/ap_modelgw/service/routing.py` | `resolve_endpoint` |
| 供应商适配 | [03-1](03-1-model-access-and-billing.md) | `services/model-gateway/src/ap_modelgw/adapters/` | `openai.py`、`deepseek.py`、`qwen.py`、`corp_llm.py` |
| 内部模型服务的令牌缓存与刷新 | [03-1](03-1-model-access-and-billing.md) | `services/model-gateway/src/ap_modelgw/adapters/corp_llm.py` | `TokenCache` |
| 供应商凭证到期检查 | [03-1](03-1-model-access-and-billing.md) | `services/jobs/src/ap_jobs/credential_expiry.py` | `check_provider_credentials` |
| 用量标准化 | [03-1](03-1-model-access-and-billing.md) | `packages/billing/src/ap_billing/normalize/` | `UsageNormalizer` |
| 价目卡计算 | [03-1](03-1-model-access-and-billing.md) | `packages/billing/src/ap_billing/pricing.py` | `price_call` |
| 汇率换算 | [03-1](03-1-model-access-and-billing.md) | `packages/billing/src/ap_billing/fx/` | `convert`、`FxRateSource` |
| 汇率同步任务 | [03-1](03-1-model-access-and-billing.md) | `services/jobs/src/ap_jobs/fx_sync.py` | `sync_daily` |
| 生效限额 | [03-3](03-3-quota-and-sso.md) | `packages/quota/src/ap_quota/limits.py` | `effective_limit` |
| 预留与结算 | [03-3](03-3-quota-and-sso.md) | `packages/quota/src/ap_quota/ledger.py` | `reserve`、`settle`、`release` |
| 过期预留回收 | [03-3](03-3-quota-and-sso.md) | `services/jobs/src/ap_jobs/reservation_reaper.py` | `reap_expired` |
| OIDC 校验 | [03-3](03-3-quota-and-sso.md) | `packages/identity/src/ap_identity/oidc.py` | `OidcIdentityProvider` |
| 团队映射 | [03-3](03-3-quota-and-sso.md) | `packages/identity/src/ap_identity/teams.py` | `map_groups` |
| CLI 登录（Device Code） | [03-3](03-3-quota-and-sso.md) | `cli/src/agentctl/auth.py` | `login` |
| 审计写入 | [03-2](03-2-observability-and-events.md) | `packages/core/src/ap_core/audit.py` | `audit.record` |
| 链路属性常量 | [03-2](03-2-observability-and-events.md) | `packages/core/src/ap_core/telemetry.py` | `Attr` |
| 事件发布 | [03-2](03-2-observability-and-events.md) | `packages/core/src/ap_core/events.py` | `publish` |
| 月度对账 | [03-1](03-1-model-access-and-billing.md) | `services/jobs/src/ap_jobs/reconcile.py` | `reconcile_month` |

## 数据表归属

每张表只有一个服务负责写入。`读取方` 中列出的服务只读。

| 表 | schema | 写入方 | 读取方 | 说明 |
| --- | --- | --- | --- | --- |
| `sessions` · `turns` | core | api | — | 会话与轮次 |
| `idempotency_keys` | core | api | — | 保留 24 小时 |
| `runs` | core | api 创建；worker 通过 `write_status` 更新状态 | api | 锁定的版本、连接、模型、预算；状态带序号 |
| `outbox` | core | 各写入方，与业务数据同一事务 | dispatcher | `dispatched_at` 为空表示未投递 |
| `agents` · `agent_versions` · `release_pointers` | core | api | worker、tool-gateway、model-gateway | Agent 目录 |
| `connector_types` | core | jobs（`catalog-sync`） | api、tool-gateway | 来自 `catalog/connector-types/` |
| `connections` · `acl_grants` | core | api | tool-gateway | 连接元数据；凭证本身在 CredentialStore |
| `team_mappings` · `service_identities` | core | api | 全部服务 | SSO 组到团队与成本中心 |
| `reports` | core | worker | api | 报告 |
| `evidence` | core | tool-gateway | api、worker | 证据摘要，原文在对象存储 |
| `models` · `rate_cards` | billing | jobs（`catalog-sync`） | model-gateway、api | 来自 `catalog/`，只追加 |
| `fx_rates` | billing | jobs（`fx-sync`）；管理员手工录入经 api | model-gateway、api | 每天一条 |
| `usage_events` | billing | model-gateway；调整事件由 jobs 写入 | api、jobs | 只追加 |
| `quota_rules` | quota | api | model-gateway | 团队预算、成员默认值、组和成员覆盖 |
| `quota_ledger` | quota | model-gateway；jobs 写入释放记录 | api | 预留、结算、释放、调整 |
| `audit_log` | audit | 各服务通过 `ap_core.audit`，只能插入 | 安全与合规角色 | 独立数据库角色 |

## 事件索引

| 事件类型 | 发布方 | 订阅方 |
| --- | --- | --- |
| `platform.session.created` | api | 统计 |
| `platform.run.started` · `completed` · `failed` · `cancelled` | worker（经 outbox） | api（推送给对话界面）、外部 webhook |
| `platform.approval.requested` · `decided` | worker、api | 通知服务 |
| `platform.model.call.completed` | model-gateway | 成本看板 |
| `platform.tool.call.denied` | tool-gateway | 安全告警 |
| `platform.quota.threshold_reached` | model-gateway | 通知服务、团队管理员 |
| `platform.connection.created` · `expiring` · `revoked` | api、jobs | 通知服务 |
| `platform.agent.published` · `rolled_back` | api | Agent 负责团队 |
| `platform.fx.sync_failed` | jobs | 平台团队 |
| `platform.provider.credential_expiring` | jobs | 平台团队 |

事件 data 的 schema 在 `schemas/events/<事件类型>.json`。

## 配置项

| 变量 | 服务 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `AP_DATABASE_URL` | 全部 | — | PostgreSQL 连接串，从 Secret 文件读取 |
| `AP_TEMPORAL_ADDRESS` · `AP_TEMPORAL_NAMESPACE` | dispatcher、worker、api | `localhost:7233` · `agent-platform` | |
| `AP_NATS_URL` | api、dispatcher、worker | `nats://localhost:4222` | |
| `AP_OBJECT_STORE_URL` | worker、tool-gateway | — | 兼容 S3 的地址 |
| `AP_OIDC_ISSUER` · `AP_OIDC_AUDIENCE` | api、cli | — | 企业 SSO |
| `AP_OIDC_GROUPS_CLAIM` | api | `groups` | Token 中 SSO 组的字段名 |
| `AP_CREDENTIAL_BACKEND` | api、tool-gateway | `local` | `local`、`kms-envelope`、`openbao` |
| `AP_MODEL_ROUTING` | model-gateway | `mock` | `mock` 走 mock-llm，`real` 走真实供应商 |
| `AP_PROVIDER_<名称>_API_KEY_FILE` | model-gateway | — | 每个外部供应商一个，例如 `AP_PROVIDER_DEEPSEEK_API_KEY_FILE` |
| `AP_PROVIDER_CORP_LLM_BASE_URL` · `AP_PROVIDER_CORP_LLM_TOKEN_URL` | model-gateway | — | 内部模型服务及其 OAuth2 令牌地址，只在部署配置中设置 |
| `AP_PROVIDER_CORP_LLM_CLIENT_ID_FILE` · `AP_PROVIDER_CORP_LLM_CLIENT_SECRET_FILE` · `AP_PROVIDER_CORP_LLM_APP_KEY_FILE` | model-gateway | — | 内部模型服务的客户端凭证与 app key，从 Secret 文件读取 |
| `AP_PROVIDER_CORP_LLM_CREDENTIAL_EXPIRES_AT` | jobs | — | 客户端凭证的到期日，用于到期提醒 |
| `AP_FX_SOURCE` | jobs | `ecb` | `ecb`、`cfets`、`manual` |
| `AP_FX_SYNC_CRON` | jobs | `0 2 * * *` | UTC 时间 |
| `AP_FX_STALE_DAYS` | jobs、model-gateway | `3` | 超过天数未更新即告警并标记过期 |
| `AP_QUOTA_RESERVATION_TTL` | model-gateway、jobs | `600` | 秒 |
| `AP_QUOTA_OVERDRAFT_MICRO_USD` | model-gateway | `500000` | 运行中途超额时允许的透支，用于生成 `PARTIAL` 报告 |
| `AP_IDEMPOTENCY_TTL` | api | `86400` | 秒 |
| `AP_PROMPT_LOG_LEVEL` | model-gateway、worker | `metadata` | `metadata`、`redacted`、`full` |
| `AP_OTEL_EXPORTER_OTLP_ENDPOINT` | 全部 | `http://localhost:4317` | |

## 错误码

| code | HTTP | 含义 | 抛出位置 | 用户看到的处理方式 |
| --- | --- | --- | --- | --- |
| `AUTH_INVALID_TOKEN` | 401 | Token 无效或过期 | `ap_identity.oidc` | 重新登录 |
| `AGENT_NOT_VISIBLE` | 403 | 用户所在的 SSO 组不在 Agent 的 `visibility` 中 | `ap_api.service.catalog` | 联系 Agent 负责团队 |
| `INPUT_SCHEMA_INVALID` | 422 | 输入不符合 Manifest 的 schema | `ap_api.api.runs` | 按提示修改输入 |
| `IDEMPOTENCY_CONFLICT` | 409 | 同一幂等键对应了不同的请求内容 | `ap_api.service.idempotency` | 换一个幂等键 |
| `CONNECTION_MISSING` | 409 | 缺少 Manifest 要求的连接 | `ap_api.service.actions` | 对话中出现补充连接的卡片 |
| `SCOPE_DENIED` | 403 | 有效权限交集不包含所需权限 | `ap_toolgw.service.authz` | 查看审计中的三组权限 |
| `TARGET_OUT_OF_SCOPE` | 403 | 工具调用的目标不在本次运行锁定的范围内 | `ap_toolgw.service.authz` | 新开一轮并指定目标 |
| `IDENTITY_MODE_UNSUPPORTED` | 501 | 连接要求委托身份，首版未实现 | `ap_toolgw.service.credentials` | 改用团队连接 |
| `QUOTA_EXCEEDED` | 429 | 预留金额超过生效限额 | `ap_quota.ledger` | 对话中出现预算不足的卡片 |
| `RATE_LIMITED` | 429 | 超过模型的 RPM 或 TPM | `ap_modelgw.service.routing` | 自动重试 |
| `RATE_CARD_MISSING` | 500 | 调用时间点没有生效的价目卡，拒绝调用 | `ap_billing.pricing` | 平台团队补充价目卡 |
| `FX_RATE_UNAVAILABLE` | 503 | CNY 价目卡找不到任何可用汇率 | `ap_billing.fx` | 平台团队手工录入汇率 |
| `PROVIDER_ERROR` | 502 | 供应商返回错误或超时 | `ap_modelgw.adapters` | 自动重试，必要时切换端点 |
| `PROVIDER_AUTH_FAILED` | 502 | 供应商认证失败：内部模型服务的令牌换取失败，或刷新后仍返回 401 | `ap_modelgw.adapters.corp_llm` | 平台团队检查客户端凭证是否过期 |

`RATE_CARD_MISSING` 和 `FX_RATE_UNAVAILABLE` 都采用「失败即拒绝」：无法计价的调用不允许发生，避免产生无法归属的费用。

## 按 run_id 排查

拿到一个 `run_id`，可以在以下位置查到这次运行的全部信息：

| 想知道 | 去哪里看 | 怎么查 |
| --- | --- | --- |
| 锁定的版本、连接、模型、预算 | `runs` 表 | `select * from core.runs where id = 'run_...'` |
| 执行历史、卡在哪一步 | Temporal UI | Workflow ID 就是 `run_id` |
| 每一步的耗时和属性 | 链路后端 | `runs.trace_id`，或按属性 `platform.run_id` 搜索 |
| 服务日志 | 日志后端 | 按字段 `run_id` 过滤 |
| 每次模型调用的费用 | `usage_events` 表 | `where run_id = 'run_...'` |
| 配额预留与结算 | `quota_ledger` 表 | `where run_id = 'run_...'` |
| 工具调用的授权结果 | `audit_log` 表 | `where context->>'run_id' = 'run_...'` |
| 证据 | `evidence` 表与对象存储 | `where run_id = 'run_...'` |

CLI 提供汇总命令：`agentctl admin run explain run_...`，按以上顺序输出。

## 排障索引

| 现象 | 先看哪里 | 常见原因 | 相关代码 |
| --- | --- | --- | --- |
| 运行一直是 `QUEUED` | `outbox` 中该记录的 `dispatched_at`；Temporal UI 中 task queue 的 Poller | 派发器未运行；该版本的 Worker 没有部署或已下线 | `ap_dispatcher`、`deploy/helm` |
| 运行停在 `RUNNING` 没有进展 | Temporal 执行历史中正在重试的 Activity | 模型网关或工具网关持续报错；状态投影落后（用 Temporal Query 确认真实状态） | `ap_worker.activities` |
| 流式输出中断或内容重复 | 浏览器的 SSE 重连请求是否带 `Last-Event-ID`；NATS 中该轮次的 subject | 断线重连时没有先补发已持久化的事件 | `ap_api.service.streaming` |
| 工具调用被拒绝 | `audit_log.authz`：用户权限、Manifest 上限、连接权限及交集 | 平台 ACL 缺少该环境；连接的 `grantedScopes` 不够 | `ap_toolgw.service.authz` |
| 用户看不到某个 Agent | 用户 Token 中的 SSO 组；Agent 的 `visibility`；`team_mappings` | SSO 组没有映射到平台团队 | `ap_identity.teams`、`ap_api.service.catalog` |
| 单次费用与预期不一致 | 该 `usage_events` 记录的 `rate_card`、`tier`、`modifiers_applied`、`fx_rate_id` | 价目卡版本生效时间不对；分档条件判定错误；标准化映射错误 | `ap_billing.pricing`、`ap_billing.normalize` |
| 月度对账差异超出阈值 | `usage_source = estimated` 的事件；价目卡的 `effectiveFrom`；账单中未计量的费用项 | 流式中断后估算不准；价目卡更新晚于供应商调价 | `ap_jobs.reconcile` |
| 预算看起来够，但调用被拒 | `quota_ledger` 中未结算的预留；生效限额命中的规则 | 并发调用的预留占满了额度；命中了较低的成员覆盖 | `ap_quota.limits`、`ap_quota.ledger` |
| 预留长时间不释放 | `reservation-reaper` 的运行日志 | 回收任务未运行；结算请求失败但未重试 | `ap_jobs.reservation_reaper` |
| 内部模型服务的调用全部失败 | model-gateway 日志中的 `PROVIDER_AUTH_FAILED`；令牌服务的响应；`AP_PROVIDER_CORP_LLM_CREDENTIAL_EXPIRES_AT` | 客户端凭证过期未续期；app key 不对；令牌地址配置错误 | `ap_modelgw.adapters.corp_llm` |
| 内部模型服务频繁 429 | 当前的 RPM、TPM 与目录中的 `limits` | 平台的限流配置高于内部服务的公平使用额度 | `ap_modelgw.service.routing` |
| 汇率没有更新 | `fx_rates` 最新一条的日期；`fx-sync` 日志；`platform.fx.sync_failed` 事件 | 数据源接口变更或不可达；周末和节假日数据源本来就不更新 | `ap_jobs.fx_sync`、`ap_billing.fx.sources` |
| SSO 登录失败 | api 日志中的 Token 校验错误 | issuer 或 audience 配置不对；服务器时钟偏差；Token 中没有 groups 字段 | `ap_identity.oidc` |
| CLI 登录一直等待 | Device Code 是否过期 | 用户没有在有效期内完成浏览器登录 | `agentctl.auth` |
| 发布后新会话仍使用旧版本 | `release_pointers`；新版本 Worker 是否就绪 | Worker 未就绪，发布控制器没有切换指针 | `ap_api.service.catalog` |
| 回滚后旧任务失败 | 旧版本 task queue 是否还有 Worker | 旧版本 Worker 已经超过保留期被下线 | `deploy/helm` |
