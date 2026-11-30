# 05 Development Guide: Project Layout and Framework

[Back to overview](00-overview.md) · [中文](../zh/05-development.md)

This document sets the ground rules before coding starts: where code lives, how modules depend on each other, where interfaces are reserved, and the rules all code follows. Design documents 00–04 answer "what to build", this document answers "how the code is organized", and [06 Code and Troubleshooting Index](06-code-index.md) answers "where is it".

## Technology Choices

| Area | Choice | Why |
| --- | --- | --- |
| Backend, SDK, and CLI language | Python 3.12 | Temporal, OpenAI, and MCP all have mature official Python SDKs, and agent developers know Python best. |
| Package management | uv workspace | Many packages in one repository with one lock file (with hashes), and fast installs; `exclude-newer` delays freshly published versions to reduce supply-chain risk. |
| Web framework | FastAPI + Pydantic v2 | OpenAPI is generated from types, and both the web and CLI clients are generated from OpenAPI. |
| Durable execution | Temporal (Python SDK) | See [04](04-runtime.md). |
| Database | PostgreSQL 16, SQLAlchemy 2 (async), Alembic migrations | Business data, outbox, and ledger share one database so transactions can span them. |
| Messaging | NATS JetStream | Serves as both the token side channel (short retention) and the event bus (durable, replayable), so there is one less system to operate. Task distribution is handled by Temporal task queues, so no separate task queue is needed. |
| Object storage | S3-compatible storage; SeaweedFS locally; code accesses it only through the S3 API (boto3) | Holds raw evidence and prompt snapshots. MinIO's open-source edition is no longer maintained, so it is not used. |
| Model calls | Official `openai` SDK, wrapped in `ProviderAdapter` | The first providers all speak the OpenAI protocol, so LiteLLM is not adopted; see [03-1](03-1-model-access-and-billing.md#part-7-build-or-adopt). Metering, rate cards, and quota are implemented by the platform. |
| Tool protocol | Official MCP Python SDK | Each Connector Type has one MCP tool server. |
| Observability | OpenTelemetry SDK, structlog (JSON logs) | See [03-2](03-2-observability-and-events.md). |
| Web frontend | React + Vite + TypeScript, TanStack Query | Client code is generated from OpenAPI. |
| CLI | Typer + httpx | Shares data models with the backend. |
| Quality tools | ruff, mypy (strict in `packages/`), pytest, import-linter; eslint, vitest, Playwright for the frontend | Dependency rules are enforced by import-linter in CI. |
| Deployment | Helm; Docker Compose locally | One image per service. |

## Directory Structure

```text
agent-platform/
├── README.md
├── Makefile                      # Common entry points: bootstrap, up, migrate, dev, test, lint
├── pyproject.toml                # uv workspace root; shared ruff, mypy, pytest config
├── uv.lock
├── .importlinter                 # Module dependency rules, see below
├── .github/
│   ├── workflows/                # ci.yml, evals.yml, release.yml
│   └── pull_request_template.md
├── docs/
│   ├── zh/ · en/                 # Design docs 00–04, development docs 05–06
│   ├── adr/                      # Architecture decision records: 0001-temporal-runtime.md ...
│   └── runbooks/                 # Operations runbooks: rollback, reconciliation, manual FX entry
├── assets/diagrams/              # Rendered GIFs and stills
├── schemas/                      # Single source of truth for platform contracts (JSON Schema)
│   ├── agent-manifest.v1.json
│   ├── connector-type.v1.json
│   ├── connection.v1.json
│   ├── model.v1.json
│   ├── rate-card.v1.json
│   ├── report.diagnosis.v1.json
│   └── events/                   # One data schema per CloudEvents type
├── catalog/                      # Platform data managed with GitOps; validated in CI, synced to the DB by jobs
│   ├── models/                   # gpt-frontier.yaml, deepseek-reasoner.yaml, qwen-max.yaml, corp-gpt-mini.yaml ...
│   ├── rate-cards/               # <model>/<endpoint>/v<version>.yaml, append-only
│   ├── connector-types/          # kubernetes.yaml, prometheus.yaml, argo.yaml
│   └── team-mappings/            # SSO group → platform team → cost center
├── packages/                     # Shared libraries, never deployed on their own
│   ├── core/                     # ap_core: config, DB sessions, IDs, Money, errors, logging, tracing, outbox, audit
│   ├── identity/                 # ap_identity: OIDC verification, team mapping; TokenExchanger, DirectoryProvider interfaces
│   ├── credentials/              # ap_credentials: CredentialStore interface and local implementation
│   ├── billing/                  # ap_billing: usage normalization, rate card engine, FX conversion
│   ├── quota/                    # ap_quota: effective limits, reserve and settle ledger
│   └── sdk/                      # platform_sdk: agent development SDK and determinism checks
├── services/                     # One deployable unit per directory, each with its own Dockerfile
│   ├── api/                      # ap_api: Session API, Run API, admin API, SSE
│   ├── dispatcher/               # ap_dispatcher: dispatch workflows from the outbox, relay events
│   ├── worker/                   # ap_worker: Temporal worker host that loads one agent version
│   ├── tool-gateway/             # ap_toolgw: permission intersection, credential injection, redaction, evidence, audit
│   ├── model-gateway/            # ap_modelgw: protocol adapters, metering, quota
│   └── jobs/                     # ap_jobs: FX sync, reservation reaper, catalog sync, monthly reconciliation, credential expiry check
├── connectors/                   # One MCP tool server per kind of system
│   ├── kubernetes/
│   ├── prometheus/
│   └── argo/
├── agents/                       # Platform-hosted agents, each its own package
│   ├── dns-diagnosis/
│   │   ├── manifest.yaml
│   │   ├── src/dns_diagnosis/
│   │   ├── evals/                # Evaluation cases and pass thresholds
│   │   └── tests/
│   └── release-failure-analysis/
├── web/                          # Chat UI
├── cli/                          # agentctl
├── mocks/                        # Simulated services for local and CI use
│   ├── llm/                      # OpenAI-compatible; returns canned content and provider-style usage
│   └── jira/                     # No idempotency key, eventually consistent search; see 04
├── migrations/                   # Alembic, one migration history for the whole platform
├── deploy/
│   ├── compose/                  # Local dependencies: PostgreSQL, Temporal, NATS, SeaweedFS, Dex, OTel Collector, Jaeger
│   └── helm/agent-platform/      # Production deployment, one subchart per service
├── tests/
│   ├── e2e/                      # End-to-end cases on top of compose
│   └── contract/                 # Contract tests for service APIs and event schemas
└── tools/
    ├── diagrams/                 # GIF rendering
    └── scripts/                  # Development helper scripts
```

### Inside a Service

Every service uses the same layering, so code is easy to find when moving between services:

```text
services/model-gateway/
├── Dockerfile
├── pyproject.toml
├── src/ap_modelgw/
│   ├── main.py          # Process entry: read config, wire dependencies, start the server
│   ├── settings.py      # This service's configuration
│   ├── api/             # HTTP routes: only validate input and call the service layer
│   ├── service/         # Business flows: one module per use case
│   ├── adapters/        # External system adapters: openai.py, deepseek.py, qwen.py, corp_llm.py
│   └── repo/            # Database access: SQL lives only here
└── tests/
    ├── unit/
    └── integration/
```

- `api` may only call `service`, and `service` reaches the outside world through `repo` and `adapters`. The reverse direction is not allowed.
- Split a file once it exceeds 400 lines, or once a module serves two use cases.

## Module Dependency Rules

```mermaid
flowchart TB
    subgraph svc [services: deployable]
        API["api"]
        DSP["dispatcher"]
        WK["worker"]
        TG["tool-gateway"]
        MG["model-gateway"]
        JOB["jobs"]
    end
    subgraph pkg [packages: shared libraries]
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

1. **`agents/*` may depend only on `platform_sdk`.** Agents cannot import any `ap_*` package or use network libraries directly. This guarantees agents cannot bypass the gateways.
2. **Services never import each other's code.** They talk only over HTTP, MCP, Temporal, or events.
3. **`packages/` never depends on `services/`.** Shared libraries may depend only on `core`, never on each other.
4. **Each table has exactly one writing service.** Other services get the data through APIs or events. See [06](06-code-index.md#table-ownership) for ownership.
5. **Quota is a library in the first release, not a service.** `ap_quota` is shared by the model gateway (reserve and settle), the API (query and admin), and jobs (reclaiming expired reservations). Atomicity comes from conditional updates in PostgreSQL. The "quota service" in the design docs is this library in the first release.

These rules live in `.importlinter`, and CI fails on any violation.

## Services

| Service | Responsibility | Interface | Depends on |
| --- | --- | --- | --- |
| `api` | Sessions, turns, SSE, Run API, connection management, quota queries and admin, agent catalog | HTTP `:8080`; OpenAPI in `services/api/openapi.json` | PostgreSQL, NATS, OIDC, CredentialStore (write only) |
| `dispatcher` | Reads the outbox, starts workflows, relays CloudEvents | None | PostgreSQL, Temporal, NATS |
| `worker` | Runs the workflows and activities of one agent version | None; listens on its own task queue | Temporal, model gateway, tool gateway, NATS, object storage |
| `tool-gateway` | Authorization, credential injection, redaction, evidence, and audit for tool calls | MCP (Streamable HTTP) `:8082` | PostgreSQL, CredentialStore (read), MCP tool servers |
| `model-gateway` | Routing, protocol adaptation, metering, and quota for model calls | OpenAI-compatible HTTP `:8081` | PostgreSQL, model providers |
| `jobs` | Scheduled jobs: `fx-sync`, `reservation-reaper`, `catalog-sync`, `monthly-reconcile` | None | PostgreSQL, FX source |
| `connectors/*` | MCP tool implementation for one kind of system; the tool gateway injects credentials per call | MCP, reachable only from the tool gateway | Target system |

## Extension Points

Every capability that is undecided or not implemented in the first release gets an interface first, and code depends only on the interface. Adding an implementation never changes the callers.

| Interface | Location | First-release implementation | Reserved |
| --- | --- | --- | --- |
| `IdentityProvider` | `packages/identity/src/ap_identity/interfaces.py` | `oidc`: verifies tokens issued by corporate SSO | None |
| `TokenExchanger` | Same as above | None. The tool gateway returns `IDENTITY_MODE_UNSUPPORTED` for connections that need delegated identity | `oidc-token-exchange` (RFC 8693) |
| `DirectoryProvider` | Same as above | None. Team information comes only from the sign-in token | `scim` |
| `CredentialStore` | `packages/credentials/src/ap_credentials/interfaces.py` | `local` (development and testing only) | `kms-envelope`, `openbao` |
| `ProviderAdapter` | `services/model-gateway/src/ap_modelgw/adapters/base.py` | `openai`, `deepseek`, `qwen`, `corp_llm` (Azure OpenAI-compatible, with token caching) | `anthropic` |
| `UsageNormalizer` | `packages/billing/src/ap_billing/normalize/base.py` | `openai` (reused by `corp_llm`), `deepseek`, `qwen` | Matches the adapters |
| `FxRateSource` | `packages/billing/src/ap_billing/fx/sources/base.py` | `ecb` (public API based on European Central Bank reference rates), `manual` | `cfets` (RMB central parity rate) |
| `EventBus` · `StreamChannel` | `packages/core/src/ap_core/messaging.py` | `nats` | None |
| `Notifier` | `packages/core/src/ap_core/notify.py` | `webhook` | IM platform |

The three identity interfaces:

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

The credential store interface. `resolve` may be called only in the tool gateway; other services' dependency wiring does not expose it:

```python
class CredentialStore(Protocol):
    async def put(self, ref: SecretRef, fields: Mapping[str, str], actor: Principal) -> SecretVersion: ...
    async def rotate(self, ref: SecretRef, fields: Mapping[str, str], actor: Principal) -> SecretVersion: ...
    async def revoke(self, ref: SecretRef, actor: Principal) -> None: ...
    async def resolve(self, ref: SecretRef, run_id: RunId) -> Secret: ...
```

Model providers and exchange rates:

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

Implementations are selected by configuration, for example `AP_CREDENTIAL_BACKEND=local` or `AP_FX_SOURCE=ecb`, and wired by each service's `main.py` at startup.

## Conventions

### IDs

All IDs are prefixed ULIDs. They sort by time, and the prefix tells you what the object is:

| Prefix | Object | Prefix | Object |
| --- | --- | --- | --- |
| `ses_` | Session | `ev_` | Evidence |
| `turn_` | Turn | `ue_` | Usage event |
| `run_` | Run, also the Temporal Workflow ID | `evt_` | CloudEvent |
| `step_` | Step | `res_` | Quota reservation |
| `act_` | Action that needs approval | `fx_` | FX rate record |

### Money

- Use `ap_core.money.Money(amount_micro: int, currency: Currency)`. Never represent money as `float`.
- Only amounts in the same currency can be added. Crossing currencies requires `ap_billing.fx.convert(money, to=..., on=day)`, which returns the converted amount and the `fx_rate_id`.
- Rounding happens only at the last step, half-to-even (`ROUND_HALF_EVEN`).

### Time

- Always use timezone-aware UTC; database columns use `timestamptz`.
- Workflow code gets the time through `ctx.now()` and never calls `datetime.now()`.
- Day-based concepts such as budget periods and FX dates use the UTC date; time zones are applied only for display.

### Errors

- HTTP errors use [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) `application/problem+json`, with `code`, `trace_id`, and `run_id` when relevant.
- `code` is UPPER_SNAKE_CASE, for example `QUOTA_EXCEEDED`. The full list is in [06](06-code-index.md#error-codes); update it whenever a code is added.
- Gateway errors are either retryable or non-retryable, and Temporal Activity retry policies apply only to the former.

### Logging

- structlog emits JSON. Every line carries `service`, `trace_id`, and `span_id`, plus `run_id`, `session_id`, and `team_id` when available.
- Logs must never contain prompt text, tool result text, or any credential. `ap_core.logging` has a built-in redaction filter with tests in CI.

### Configuration

- pydantic-settings with the `AP_` environment prefix. Each service keeps its configuration in `settings.py`; the full list is in [06](06-code-index.md#configuration).
- Sensitive values (provider API keys, database passwords) are read only from mounted Secret files, never baked into images or committed.
- Internal system addresses (for example the internal model service and its token URL) also appear only in deployment config. The repository is public, so code, docs, `catalog/`, and test samples must never contain internal hostnames, real names of internal systems, or app keys. Local config goes in `.env.local`; `.env.*` is in `.gitignore`, and only an `.env.example` with no real values is committed.

### API

- Paths are versioned: `/v1/...`. Breaking changes only appear in a new version.
- Every write endpoint supports `Idempotency-Key`.
- `services/api/openapi.json` is generated from code and committed; CI checks it matches the code. The web and CLI clients are generated from it.

### Database

- One PostgreSQL instance with one schema per domain: `core`, `billing`, `quota`, `audit`. The `audit` schema uses a separate database role, and the application account can only insert.
- Alembic migrations follow expand then contract: add the new column and write both, then drop the old column only after all old code is gone, so rolling releases never break.

### Temporal

- Namespace: `agent-platform`. Workflow type: `AgentRun`.
- Task queue naming: `<agent>-v<major>-<minor>-<patch>`, for example `dns-diagnosis-v1-4-0`.
- Activities: `call_model`, `call_tool`, `write_status`, `save_report`, `emit_progress`, each with its own timeout and retry policy.

## Local Development

```bash
make bootstrap   # Install uv and pnpm dependencies, install pre-commit
make up          # Start the dependencies in deploy/compose
make migrate     # Upgrade the database with Alembic
make seed        # Load catalog/, test teams, and test users alice and bob in Dex
make dev         # Run every service locally with auto-reload
make test        # Unit and integration tests
make e2e         # End-to-end tests
```

| Local dependency | Address | Purpose |
| --- | --- | --- |
| PostgreSQL | `localhost:5432` | Business data |
| Temporal | `localhost:7233`, UI `localhost:8233` | Durable execution |
| NATS | `localhost:4222` | Events and token streams |
| SeaweedFS | S3 API `localhost:8333` | Object storage |
| Dex | `localhost:5556` | Simulated corporate SSO with test users and SSO groups |
| OTel Collector + Jaeger | `localhost:4317`, UI `localhost:16686` | Local trace viewing |
| mock-llm | `localhost:8090` | Simulated OpenAI, DeepSeek, Qwen, and internal model service responses and usage, including the token endpoint |
| mock-jira | `localhost:8091` | Write validation for phase 2 |

Locally, every model routes to mock-llm by default and spends no real quota. To call real models, put provider API keys in `.env.local` and set `AP_MODEL_ROUTING=real`.

## Test Layers

| Layer | Scope | Location | When |
| --- | --- | --- | --- |
| Unit | Pure functions and single classes: rate card pricing, effective limits, permission intersection, redaction | `tests/unit/` in each package or service | Every commit |
| Provider samples | Real response samples that pin the usage mapping | `packages/billing/tests/fixtures/<provider>/` | Every commit |
| Integration | Real PostgreSQL and NATS; Temporal test environment with time skipping | `tests/integration/` in each service | Every commit |
| Contract | Compatibility of OpenAPI and event schemas | `tests/contract/` | Every commit |
| End-to-end | From CLI submission to report, including duplicate submissions, worker restarts, out-of-scope denials | `tests/e2e/` | Before merging to main |
| Agent evals | Several runs per allowed model, judged by pass rate | `agents/*/evals/` | On agent, model, prompt, or tool changes |

Billing code (normalization, rate cards, FX, ledger) requires 100% branch coverage, because a bug directly affects every team's budget.

## CI Pipeline

```mermaid
flowchart LR
    A["Lint and format<br/>ruff, eslint"] --> B["Type check<br/>mypy, tsc"]
    B --> C["Dependency rules<br/>import-linter"]
    C --> D["Schema validation<br/>schemas/, catalog/"]
    D --> E["Unit, sample, contract tests"]
    E --> F["Integration tests"]
    F --> G["Build images"]
    G --> H{"Agent or model<br/>catalog changed?"}
    H -->|"yes"| I["Agent evals"]
    H -->|"no"| J["helm lint"]
    I --> J
```

## Workflow

- Trunk-based development with short branches. Commit messages follow Conventional Commits, for example `feat(billing): support tiered rate cards`.
- The PR template has a checklist. The following changes must update these in the same PR:

| Change | Also update |
| --- | --- |
| Add or change a table | Alembic migration, [06 Table Ownership](06-code-index.md#table-ownership) |
| Add an event type | `schemas/events/`, [03-2 Event Catalog](03-2-observability-and-events.md), [06 Event Index](06-code-index.md#event-index) |
| Add a configuration key | The service's `settings.py`, [06 Configuration](06-code-index.md#configuration) |
| Add an error code | [06 Error Codes](06-code-index.md#error-codes) |
| Add a module or move code | [06 Concept to Code](06-code-index.md#concept-to-code) |
| Reverse or change an existing design decision | A new ADR, and the affected design document |

- ADRs live in `docs/adr/` as `NNNN-title.md`, covering context, decision, alternatives, and consequences. Decisions already made in design documents 00–04 (for example Temporal, billing by amount, the unified connection format, official SDKs for model calls instead of LiteLLM) each get an ADR when coding starts.

## Open Questions

- Whether the frontend must use an existing company component library or design system.
- Who provides the production Kubernetes cluster, PostgreSQL, and object storage.
- Where the image registry and Helm chart repository live.
