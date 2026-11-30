# 03-2 Platform Capability Layer: Logs, Monitoring, and Events

[Back to overview](00-overview.md) · [中文](../zh/03-2-observability-and-events.md)

## Goals and Non-Goals

**Goals**

- A conversation can be followed with one ID from the entry point through every model call and tool call.
- Platform events use one format, so notifications, alerts, and external systems can subscribe easily.
- Audit records are stored separately and append-only, meeting compliance requirements.
- How prompts and model output are recorded is controlled, and redacted by default.

**Non-Goals**

- No in-house log or metric storage. The platform uses the company's existing observability backends, as long as they accept OTLP.

## Part 1: Telemetry Types

| Type | Content | Storage | Suggested retention |
| --- | --- | --- | --- |
| Trace | Duration and attributes of sessions, runs, steps, model calls, tool calls | Existing tracing backend | 14 days |
| Metric | Latency, error rate, queue time, tokens, and cost | Existing metrics backend | 13 months |
| Log | Service logs, without prompt text | Existing log backend | 30 days |
| Event | Business state changes: run completed, approval requested, quota threshold | Event bus + PostgreSQL | 90 days |
| Audit | Who did what to which resource, when, and with what permission | Separate append-only store | Per compliance; at least 1 year suggested |
| Usage | Metering and cost of each model call | PostgreSQL, see [03-1](03-1-model-access-and-billing.md) | Long term |

## Part 2: Tracing

The platform follows the [OpenTelemetry GenAI semantic conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/), so backends recognize model call attributes directly.

### Hierarchy

```mermaid
flowchart TB
    S["session<br/>gen_ai.conversation.id"] --> T["turn"]
    T --> R["run: invoke_agent<br/>gen_ai.agent.name"]
    R --> St1["step 1"]
    R --> St2["step 2"]
    St1 --> M1["chat<br/>gen_ai.request.model<br/>gen_ai.usage.*"]
    St2 --> TL["execute_tool<br/>gen_ai.tool.name"]
    TL --> GW["Tool gateway: authz and credential resolution"]
    GW --> EXT["Target system call"]
```

### Key Attributes

| Attribute | Source | Description |
| --- | --- | --- |
| `gen_ai.operation.name` | OTel standard | `invoke_agent`, `chat`, `execute_tool` |
| `gen_ai.agent.name` · `gen_ai.agent.id` | OTel standard | Agent name and version |
| `gen_ai.conversation.id` | OTel standard | Session ID |
| `gen_ai.request.model` · `gen_ai.response.model` | OTel standard | Requested model and the snapshot that actually responded |
| `gen_ai.usage.input_tokens` · `gen_ai.usage.output_tokens` | OTel standard | Token counts |
| `gen_ai.tool.name` · `gen_ai.tool.call.id` | OTel standard | Tool name and call ID |
| `platform.run_id` · `platform.turn_id` | Platform extension | Run and turn |
| `platform.team_id` · `platform.user_id` | Platform extension | Cost attribution |
| `platform.cost.list_micro_usd` | Platform extension | List cost of this model call |
| `platform.evidence_id` | Platform extension | Evidence ID produced by a tool call |
| `platform.authz.decision` | Platform extension | Tool gateway authorization result: allow or deny |

Temporal Workflows and Activities produce spans automatically through the OpenTelemetry interceptor, sharing the same trace as the spans above. `run_id` is also the Temporal Workflow ID, so a trace links straight to the Temporal execution history.

## Part 3: Events

### Format

All platform events use the [CloudEvents](https://cloudevents.io/) format:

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

### Event Catalog

| Type | When | Main subscribers |
| --- | --- | --- |
| `platform.session.created` | A session is created | Analytics |
| `platform.run.started` · `platform.run.completed` · `platform.run.failed` · `platform.run.cancelled` | Run status changes | Chat UI, alerting system callbacks |
| `platform.approval.requested` · `platform.approval.decided` | Write approvals | Notification service (IM, email) |
| `platform.model.call.completed` | Each model call finishes | Usage store, cost dashboards |
| `platform.tool.call.denied` | A tool call is denied | Security alerts |
| `platform.quota.threshold_reached` | Budget usage reaches 80% and 100% | Notification service, team admins |
| `platform.connection.created` · `platform.connection.expiring` · `platform.connection.revoked` | Connection changes and upcoming credential expiry | Notification service, connection owners |
| `platform.agent.published` · `platform.agent.rolled_back` | Agent release and rollback | Owning agent team |
| `platform.fx.sync_failed` | The exchange rate has not updated for 3 days | Platform team |
| `platform.provider.credential_expiring` | A model provider credential expires within 30 or 7 days | Platform team |

Events are first written to an outbox table in the same transaction as the business data, then published to the event bus (NATS JetStream) by a relay. Nothing is lost and delivery is at least once. The relay puts the event `id` in the `Nats-Msg-Id` header so JetStream drops duplicates within its deduplication window; duplicates outside the window can still arrive, so subscribers deduplicate by `id`.

```mermaid
flowchart LR
    Svc["Platform service"] -->|"same transaction"| OB[("outbox")]
    OB --> Relay["Relay"]
    Relay --> Bus["Event bus"]
    Bus --> Notify["Notification service<br/>IM / email"]
    Bus --> Dash["Cost and quality dashboards"]
    Bus --> Sec["Security alerts"]
    Bus --> Hook["External webhook subscribers"]
```

## Part 4: Audit

### What Is Recorded

| Field | Description |
| --- | --- |
| `who` | User or service identity, and team |
| `on_behalf_of` | When a service identity such as the alerting system triggers the action, the related alert or rule |
| `what` | Action: invoke agent, tool call, approval, create connection, change quota, publish agent |
| `target` | Resource: cluster, namespace, Jira project, connection ID |
| `authz` | Authorization result, user permission, Manifest limit, connection scopes, and their intersection |
| `context` | `run_id`, `agent_version`, `connection_id`, `evidence_id` |
| `when` | Timestamp |

### Storage Requirements

- Append-only: the application account can write but cannot update or delete.
- Separate access: only security and compliance roles can query audit data, separate from business database permissions.
- Tamper evidence: compute a hash chain per batch, or mirror a copy to the company SIEM.

## Part 5: Recording Prompts and Model Output

Prompts and tool results can contain sensitive content such as logs and configuration, so recording is controlled by level:

| Level | What is recorded | Default |
| --- | --- | --- |
| `metadata` | Token counts, model, and duration only; no text | Default in production |
| `redacted` | Redacted text (tokens, passwords, IPs, emails masked) | Default in staging |
| `full` | Full text, for investigating a specific issue | Requires approval, at most 24 hours, access is audited |

Reports and evidence are stored under session permissions and are not affected by this policy.

## Part 6: Metrics, Dashboards, and SLOs

### Platform SLOs

| Indicator | Target (initial suggestion) |
| --- | --- |
| Session time to first token (P95, excluding model time) | < 1.5 s |
| Run queue time (P95) | < 10 s |
| Run failure rate caused by the platform | < 1% |
| Tool gateway authorization latency (P95) | < 100 ms |
| Usage event write latency (P99) | < 5 s |

### Dashboards

| Dashboard | Audience | Content |
| --- | --- | --- |
| Platform health | Platform team | SLOs, latency and errors per component, Temporal queue backlog, provider error rate |
| Cost showback | Team admins, management | List cost and trends by team, user, agent, and model, in USD and CNY |
| Agent quality | Agent developers | Run success rate, outcome distribution (conclusive, insufficient evidence, partial), user feedback, average steps and cost |
| Security | Security team | Tool call denials, unusual permission requests, connection changes |

Agent quality depends on user feedback: below each report the chat UI offers "Correct / Incorrect / Not sure", linked to the `run_id`.

## References

- [OpenTelemetry GenAI Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [CloudEvents Specification](https://github.com/cloudevents/spec)
- [Temporal OpenTelemetry Interceptor](https://docs.temporal.io/develop/python/observability)

## Open Questions

- Which observability backends exist today and how they accept OTLP.
- Compliance retention period for audit data.
- Notification channels: which IM platform to use.
