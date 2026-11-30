# 06 Code and Troubleshooting Index

[Back to overview](00-overview.md) · [中文](../zh/06-code-index.md)

This document is a lookup table: find the right place when changing code, and know where to look first when troubleshooting. Directory structure and dependency rules are in [05 Development Guide](05-development.md).

> Before coding starts, the paths here are planned paths. After that, any PR that adds or moves a module, table, event, configuration key, or error code must update this document, and CI checks that the listed paths exist.

## Concept to Code

| Concept | Design doc | Code location | Key symbols |
| --- | --- | --- | --- |
| Session and turn API | [01](01-end-user.md) | `services/api/src/ap_api/api/sessions.py` | `create_session`, `create_turn` |
| SSE streaming and replay after reconnect | [01](01-end-user.md) | `services/api/src/ap_api/service/streaming.py` | `stream_turn` |
| In-chat action cards | [01](01-end-user.md) | `services/api/src/ap_api/service/actions.py` | `ActionCard` |
| Run API and idempotency | [04](04-runtime.md) | `services/api/src/ap_api/api/runs.py`, `service/idempotency.py` | `accept_run`, `IdempotencyKey` |
| Outbox writes | [04](04-runtime.md) | `packages/core/src/ap_core/outbox.py` | `outbox.add` |
| Dispatch and event relay | [04](04-runtime.md) | `services/dispatcher/src/ap_dispatcher/service/` | `dispatch_runs`, `relay_events` |
| Agent run workflow | [04](04-runtime.md) | `services/worker/src/ap_worker/workflow.py` | `AgentRun` |
| Activities | [04](04-runtime.md) | `services/worker/src/ap_worker/activities/` | `call_model`, `call_tool`, `write_status` |
| Status projection and sequence numbers | [04](04-runtime.md) | `packages/core/src/ap_core/runs.py` | `project_status` |
| SDK Context | [02](02-agent-management.md) | `packages/sdk/src/platform_sdk/context.py` | `Context` |
| Determinism checks | [02](02-agent-management.md) | `packages/sdk/src/platform_sdk/lint/` | `check_determinism` |
| Manifest parsing and validation | [02](02-agent-management.md) | `schemas/agent-manifest.v1.json`, `packages/core/src/ap_core/manifest.py` | `load_manifest` |
| Agent catalog and release pointers | [02](02-agent-management.md) | `services/api/src/ap_api/service/catalog.py` | `publish_version`, `rollback` |
| Effective permission intersection | [01](01-end-user.md) | `services/tool-gateway/src/ap_toolgw/service/authz.py` | `effective_scopes` |
| Connection selection and credential resolution | [01](01-end-user.md) | `services/tool-gateway/src/ap_toolgw/service/credentials.py` | `resolve_connection` |
| Credential store interface | [01](01-end-user.md) | `packages/credentials/src/ap_credentials/` | `CredentialStore` |
| Redaction | [01](01-end-user.md) | `services/tool-gateway/src/ap_toolgw/service/redact.py` | `redact` |
| Evidence | [04](04-runtime.md) | `services/tool-gateway/src/ap_toolgw/service/evidence.py` | `record_evidence` |
| Model routing | [03-1](03-1-model-access-and-billing.md) | `services/model-gateway/src/ap_modelgw/service/routing.py` | `resolve_endpoint` |
| Provider adapters | [03-1](03-1-model-access-and-billing.md) | `services/model-gateway/src/ap_modelgw/adapters/` | `openai.py`, `deepseek.py`, `qwen.py`, `corp_llm.py` |
| Token caching and refresh for the internal model service | [03-1](03-1-model-access-and-billing.md) | `services/model-gateway/src/ap_modelgw/adapters/corp_llm.py` | `TokenCache` |
| Provider credential expiry check | [03-1](03-1-model-access-and-billing.md) | `services/jobs/src/ap_jobs/credential_expiry.py` | `check_provider_credentials` |
| Usage normalization | [03-1](03-1-model-access-and-billing.md) | `packages/billing/src/ap_billing/normalize/` | `UsageNormalizer` |
| Rate card pricing | [03-1](03-1-model-access-and-billing.md) | `packages/billing/src/ap_billing/pricing.py` | `price_call` |
| FX conversion | [03-1](03-1-model-access-and-billing.md) | `packages/billing/src/ap_billing/fx/` | `convert`, `FxRateSource` |
| FX sync job | [03-1](03-1-model-access-and-billing.md) | `services/jobs/src/ap_jobs/fx_sync.py` | `sync_daily` |
| Effective limits | [03-3](03-3-quota-and-sso.md) | `packages/quota/src/ap_quota/limits.py` | `effective_limit` |
| Reserve and settle | [03-3](03-3-quota-and-sso.md) | `packages/quota/src/ap_quota/ledger.py` | `reserve`, `settle`, `release` |
| Expired reservation reaper | [03-3](03-3-quota-and-sso.md) | `services/jobs/src/ap_jobs/reservation_reaper.py` | `reap_expired` |
| OIDC verification | [03-3](03-3-quota-and-sso.md) | `packages/identity/src/ap_identity/oidc.py` | `OidcIdentityProvider` |
| Team mapping | [03-3](03-3-quota-and-sso.md) | `packages/identity/src/ap_identity/teams.py` | `map_groups` |
| CLI login (Device Code) | [03-3](03-3-quota-and-sso.md) | `cli/src/agentctl/auth.py` | `login` |
| Audit writes | [03-2](03-2-observability-and-events.md) | `packages/core/src/ap_core/audit.py` | `audit.record` |
| Trace attribute constants | [03-2](03-2-observability-and-events.md) | `packages/core/src/ap_core/telemetry.py` | `Attr` |
| Event publishing | [03-2](03-2-observability-and-events.md) | `packages/core/src/ap_core/events.py` | `publish` |
| Monthly reconciliation | [03-1](03-1-model-access-and-billing.md) | `services/jobs/src/ap_jobs/reconcile.py` | `reconcile_month` |

## Table Ownership

Each table has exactly one writing service. Services listed under "Readers" only read.

| Table | Schema | Writer | Readers | Notes |
| --- | --- | --- | --- | --- |
| `sessions` · `turns` | core | api | — | Sessions and turns |
| `idempotency_keys` | core | api | — | Kept for 24 hours |
| `runs` | core | api creates; worker updates status through `write_status` | api | Locked version, connections, model, budget; status carries a sequence number |
| `outbox` | core | Each writer, in the same transaction as its business data | dispatcher | Empty `dispatched_at` means not yet delivered |
| `agents` · `agent_versions` · `release_pointers` | core | api | worker, tool-gateway, model-gateway | Agent catalog |
| `connector_types` | core | jobs (`catalog-sync`) | api, tool-gateway | From `catalog/connector-types/` |
| `connections` · `acl_grants` | core | api | tool-gateway | Connection metadata; secrets live in the CredentialStore |
| `team_mappings` · `service_identities` | core | api | All services | SSO group to team and cost center |
| `reports` | core | worker | api | Reports |
| `evidence` | core | tool-gateway | api, worker | Evidence summaries; raw content in object storage |
| `models` · `rate_cards` | billing | jobs (`catalog-sync`) | model-gateway, api | From `catalog/`, append-only |
| `fx_rates` | billing | jobs (`fx-sync`); manual entries by admins through api | model-gateway, api | One row per day |
| `usage_events` | billing | model-gateway; adjustment events by jobs | api, jobs | Append-only |
| `quota_rules` | quota | api | model-gateway | Team budgets, member defaults, group and member overrides |
| `quota_ledger` | quota | model-gateway; release records by jobs | api | Reservations, settlements, releases, adjustments |
| `audit_log` | audit | Every service through `ap_core.audit`, insert only | Security and compliance roles | Separate database role |

## Event Index

| Event type | Publisher | Subscribers |
| --- | --- | --- |
| `platform.session.created` | api | Analytics |
| `platform.run.started` · `completed` · `failed` · `cancelled` | worker (through the outbox) | api (pushes to the chat UI), external webhooks |
| `platform.approval.requested` · `decided` | worker, api | Notification service |
| `platform.model.call.completed` | model-gateway | Cost dashboards |
| `platform.tool.call.denied` | tool-gateway | Security alerts |
| `platform.quota.threshold_reached` | model-gateway | Notification service, team admins |
| `platform.connection.created` · `expiring` · `revoked` | api, jobs | Notification service |
| `platform.agent.published` · `rolled_back` | api | Owning agent team |
| `platform.fx.sync_failed` | jobs | Platform team |
| `platform.provider.credential_expiring` | jobs | Platform team |

Event data schemas live in `schemas/events/<event type>.json`.

## Configuration

| Variable | Services | Default | Description |
| --- | --- | --- | --- |
| `AP_DATABASE_URL` | All | — | PostgreSQL connection string, read from a Secret file |
| `AP_TEMPORAL_ADDRESS` · `AP_TEMPORAL_NAMESPACE` | dispatcher, worker, api | `localhost:7233` · `agent-platform` | |
| `AP_NATS_URL` | api, dispatcher, worker | `nats://localhost:4222` | |
| `AP_OBJECT_STORE_URL` | worker, tool-gateway | — | S3-compatible endpoint |
| `AP_OIDC_ISSUER` · `AP_OIDC_AUDIENCE` | api, cli | — | Corporate SSO |
| `AP_OIDC_GROUPS_CLAIM` | api | `groups` | Token claim that holds SSO groups |
| `AP_CREDENTIAL_BACKEND` | api, tool-gateway | `local` | `local`, `kms-envelope`, `openbao` |
| `AP_MODEL_ROUTING` | model-gateway | `mock` | `mock` routes to mock-llm, `real` to real providers |
| `AP_PROVIDER_<NAME>_API_KEY_FILE` | model-gateway | — | One per external provider, for example `AP_PROVIDER_DEEPSEEK_API_KEY_FILE` |
| `AP_PROVIDER_CORP_LLM_BASE_URL` · `AP_PROVIDER_CORP_LLM_TOKEN_URL` | model-gateway | — | Internal model service and its OAuth2 token URL; set only in deployment config |
| `AP_PROVIDER_CORP_LLM_CLIENT_ID_FILE` · `AP_PROVIDER_CORP_LLM_CLIENT_SECRET_FILE` · `AP_PROVIDER_CORP_LLM_APP_KEY_FILE` | model-gateway | — | Client credentials and app key for the internal model service, read from Secret files |
| `AP_PROVIDER_CORP_LLM_CREDENTIAL_EXPIRES_AT` | jobs | — | Expiry date of the client credentials, used for renewal reminders |
| `AP_FX_SOURCE` | jobs | `ecb` | `ecb`, `cfets`, `manual` |
| `AP_FX_SYNC_CRON` | jobs | `0 2 * * *` | UTC |
| `AP_FX_STALE_DAYS` | jobs, model-gateway | `3` | Days without an update before alerting and marking stale |
| `AP_QUOTA_RESERVATION_TTL` | model-gateway, jobs | `600` | Seconds |
| `AP_QUOTA_OVERDRAFT_MICRO_USD` | model-gateway | `500000` | Overdraft allowed when a run hits its limit mid-way, to produce a `PARTIAL` report |
| `AP_IDEMPOTENCY_TTL` | api | `86400` | Seconds |
| `AP_PROMPT_LOG_LEVEL` | model-gateway, worker | `metadata` | `metadata`, `redacted`, `full` |
| `AP_OTEL_EXPORTER_OTLP_ENDPOINT` | All | `http://localhost:4317` | |

## Error Codes

| code | HTTP | Meaning | Raised in | What the user sees or does |
| --- | --- | --- | --- | --- |
| `AUTH_INVALID_TOKEN` | 401 | Token invalid or expired | `ap_identity.oidc` | Sign in again |
| `AGENT_NOT_VISIBLE` | 403 | The user's SSO groups are not in the agent's `visibility` | `ap_api.service.catalog` | Contact the owning agent team |
| `INPUT_SCHEMA_INVALID` | 422 | Input does not match the Manifest schema | `ap_api.api.runs` | Fix the input as indicated |
| `IDEMPOTENCY_CONFLICT` | 409 | The same idempotency key was used with different content | `ap_api.service.idempotency` | Use a new idempotency key |
| `CONNECTION_MISSING` | 409 | A connection required by the Manifest is missing | `ap_api.service.actions` | An add-connection card appears in the chat |
| `SCOPE_DENIED` | 403 | The effective intersection lacks a required scope | `ap_toolgw.service.authz` | Check the three scope sets in the audit record |
| `TARGET_OUT_OF_SCOPE` | 403 | The tool call target is outside the scope locked for this run | `ap_toolgw.service.authz` | Start a new turn with that target |
| `IDENTITY_MODE_UNSUPPORTED` | 501 | The connection needs delegated identity, not implemented in the first release | `ap_toolgw.service.credentials` | Use a team connection instead |
| `QUOTA_EXCEEDED` | 429 | The reservation exceeds the effective limit | `ap_quota.ledger` | An insufficient-budget card appears in the chat |
| `RATE_LIMITED` | 429 | Model RPM or TPM exceeded | `ap_modelgw.service.routing` | Retried automatically |
| `RATE_CARD_MISSING` | 500 | No rate card is in effect at the call time, so the call is refused | `ap_billing.pricing` | Platform team adds the rate card |
| `FX_RATE_UNAVAILABLE` | 503 | No usable exchange rate for a CNY rate card | `ap_billing.fx` | Platform team enters a rate manually |
| `PROVIDER_ERROR` | 502 | The provider returned an error or timed out | `ap_modelgw.adapters` | Retried automatically, switching endpoints if needed |
| `PROVIDER_AUTH_FAILED` | 502 | Provider authentication failed: the internal model service token exchange failed, or it still returned 401 after a refresh | `ap_modelgw.adapters.corp_llm` | Platform team checks whether the client credentials expired |

`RATE_CARD_MISSING` and `FX_RATE_UNAVAILABLE` both fail closed: a call that cannot be priced is not allowed to happen, so no cost goes unattributed.

## Troubleshooting by run_id

Given a `run_id`, everything about that run can be found here:

| To find | Where | How |
| --- | --- | --- |
| Locked version, connections, model, budget | `runs` table | `select * from core.runs where id = 'run_...'` |
| Execution history and the stuck step | Temporal UI | The Workflow ID is the `run_id` |
| Duration and attributes of each step | Tracing backend | `runs.trace_id`, or search by attribute `platform.run_id` |
| Service logs | Log backend | Filter by field `run_id` |
| Cost of each model call | `usage_events` table | `where run_id = 'run_...'` |
| Quota reservations and settlements | `quota_ledger` table | `where run_id = 'run_...'` |
| Tool call authorization results | `audit_log` table | `where context->>'run_id' = 'run_...'` |
| Evidence | `evidence` table and object storage | `where run_id = 'run_...'` |

The CLI has a summary command, `agentctl admin run explain run_...`, which prints the above in order.

## Troubleshooting Index

| Symptom | Look first at | Common causes | Related code |
| --- | --- | --- | --- |
| Run stays `QUEUED` | The record's `dispatched_at` in `outbox`; task queue pollers in the Temporal UI | Dispatcher not running; workers for that version not deployed or already retired | `ap_dispatcher`, `deploy/helm` |
| Run stuck in `RUNNING` | The retrying Activity in the Temporal history | Model gateway or tool gateway keeps failing; status projection lagging (confirm with a Temporal Query) | `ap_worker.activities` |
| Stream drops or repeats content | Whether the browser's SSE reconnect sends `Last-Event-ID`; the turn's NATS subject | Persisted events not replayed before resuming on reconnect | `ap_api.service.streaming` |
| Tool call denied | `audit_log.authz`: user permission, Manifest limit, connection scopes, and the intersection | Platform ACL lacks the environment; connection `grantedScopes` too narrow | `ap_toolgw.service.authz` |
| User cannot see an agent | SSO groups in the user's token; the agent's `visibility`; `team_mappings` | SSO group not mapped to a platform team | `ap_identity.teams`, `ap_api.service.catalog` |
| A call costs something unexpected | The usage event's `rate_card`, `tier`, `modifiers_applied`, `fx_rate_id` | Wrong rate card effective time; tier condition misjudged; normalization mapping wrong | `ap_billing.pricing`, `ap_billing.normalize` |
| Monthly reconciliation beyond threshold | Events with `usage_source = estimated`; rate card `effectiveFrom`; unmetered items on the bill | Inaccurate estimates after interrupted streams; rate card updated after the provider changed prices | `ap_jobs.reconcile` |
| Budget looks sufficient but calls are rejected | Unsettled reservations in `quota_ledger`; the rule the effective limit matched | Concurrent reservations filled the limit; a lower member override matched | `ap_quota.limits`, `ap_quota.ledger` |
| Reservations never released | `reservation-reaper` logs | Reaper not running; settlement failed without retry | `ap_jobs.reservation_reaper` |
| Every call to the internal model service fails | `PROVIDER_AUTH_FAILED` in model-gateway logs; token service responses; `AP_PROVIDER_CORP_LLM_CREDENTIAL_EXPIRES_AT` | Client credentials expired without renewal; wrong app key; wrong token URL | `ap_modelgw.adapters.corp_llm` |
| Frequent 429s from the internal model service | Current RPM and TPM versus `limits` in the catalog | Platform rate limits set above the internal service's fair-use limits | `ap_modelgw.service.routing` |
| Exchange rate not updating | Date of the latest `fx_rates` row; `fx-sync` logs; `platform.fx.sync_failed` events | Source API changed or unreachable; sources do not publish on weekends and holidays anyway | `ap_jobs.fx_sync`, `ap_billing.fx.sources` |
| SSO sign-in fails | Token verification errors in api logs | Wrong issuer or audience; server clock skew; no groups claim in the token | `ap_identity.oidc` |
| CLI login keeps waiting | Whether the device code expired | The user did not finish browser sign-in in time | `agentctl.auth` |
| New sessions still use the old version after release | `release_pointers`; readiness of the new version's workers | Workers not ready, so the release controller did not switch the pointer | `ap_api.service.catalog` |
| Old tasks fail after rollback | Whether the old task queue still has workers | Old-version workers retired after the retention period | `deploy/helm` |
