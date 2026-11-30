# 04 Runtime

[Back to overview](00-overview.md) · [中文](../zh/04-runtime.md)

The runtime turns a conversation turn or an API call into reliable execution: deduplicated, recoverable, auditable, and reversible. The first two agents are read-only: **DNS incident diagnosis** and **release failure analysis**. Phase 2 validates approved writes against a mock Jira.

## Components

| Component | Implementation and data ownership |
| --- | --- |
| Session service and Run API | FastAPI. Accepts conversation turns and integration API calls; handles authentication, authorization, and idempotency; stores acceptance records and the outbox. |
| Dispatcher | Reads the outbox and starts a Temporal Workflow with `run_id` as the Workflow ID, on the task queue dedicated to that agent version. |
| Temporal and agent workers | Temporal stores the execution history. The reasoning loop runs inside the Workflow; each model call and tool call is an Activity with its own timeout and retry settings. Each agent version has its own set of workers listening on its own task queue. |
| Tool gateway | A separate workload that holds connection credentials and applies the [01](01-end-user.md) rules: permission intersection, credential injection, redaction, and audit. |
| Model gateway | A separate workload that holds provider credentials and handles routing, metering, and quota. See [03-1](03-1-model-access-and-billing.md). |
| PostgreSQL | Agent catalog and release pointers, acceptance records, outbox, run status projection, reports, evidence, usage events, quota ledger. |
| Object storage | Large evidence payloads and prompt snapshots; Temporal history holds only references. |

A NetworkPolicy limits worker egress to Temporal, the tool gateway, the model gateway, and the side channel. Workers cannot reach operations systems or model providers directly.

## Locked at Acceptance

A run locks the following when it is accepted, and recovery and retries keep using them:

- `agent_id`, `agent_version`, image digest, Manifest digest;
- the model snapshot for each model slot;
- the Connections and target scope used (for example cluster and namespace);
- the team the cost is attributed to;
- the per-run budget.

Tool permissions and quota are checked against the **current** policy on every call. Revoking a permission or freezing a budget affects queued and running tasks.

## Run API

In chat, the session service creates runs internally for each turn. Integrations such as the alerting system can also call the Run API directly:

| Endpoint | Description |
| --- | --- |
| `POST /v1/agents/{agent_id}/runs` | Submit a task with an `Idempotency-Key`. Input is validated against the version's Manifest schema; failures return `422`. After persisting, returns `202 Accepted`, `run_id`, and `QUEUED`. |
| `GET /v1/runs/{run_id}` | Returns the locked version, status, outcome, and report. Authorized by the caller's current permission on the team and target resources. |
| `GET /v1/runs` | Filter by agent, status, and time. |
| `POST /v1/runs/{run_id}/cancel` | Cancel a run. |
| Completion callback | A webhook can be given at submission; the `platform.run.completed` event is pushed on completion. |

### Idempotency

- An idempotency key is scoped to team, caller, `agent_id`, and the key itself, and is kept for 24 hours.
- Comparison uses a hash of the original request body: same content returns the original task, different content returns `409 Conflict`.
- Relative times such as "last 30 minutes" are resolved to absolute times at acceptance and stored, so a later retry of the same request still gets the same task.
- The alerting system builds the idempotency key from the alert fingerprint plus a time window, so one alert triggers only one diagnosis within the window.

### Outbox and Dispatch

PostgreSQL saves the acceptance record and the outbox in one transaction, and `202` is returned only after commit. The dispatcher uses `run_id` as the Workflow ID with an ID reuse policy that rejects IDs of finished workflows. If Temporal answers "already started", the dispatcher treats delivery as successful. This covers the case where Temporal accepted the start but the acknowledgment was lost. Tasks still unconfirmed past Temporal's history retention go to manual review.

## States

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> RUNNING: worker starts
    QUEUED --> CANCELLED: user cancels
    RUNNING --> WAITING_APPROVAL: write needs approval
    WAITING_APPROVAL --> RUNNING: approved, rejected, or expired
    RUNNING --> NEEDS_RECONCILIATION: write result cannot be confirmed
    NEEDS_RECONCILIATION --> SUCCEEDED: confirmed by a human
    NEEDS_RECONCILIATION --> FAILED: confirmed by a human
    RUNNING --> SUCCEEDED
    RUNNING --> FAILED
    RUNNING --> CANCELLED: user cancels
```

Execution status and business outcome are recorded separately. `SUCCEEDED` means execution ended normally, and the conclusion is recorded in `outcome`:

| outcome | Meaning |
| --- | --- |
| `CONCLUSIVE` | Enough evidence for a clear conclusion |
| `INSUFFICIENT_EVIDENCE` | Execution was normal, but the evidence does not support a conclusion |
| `PARTIAL` | A partial report produced before the budget ran out or the run was cancelled, stating the evidence gathered and its limits |

**Status projection**: the Workflow writes `RUNNING` through an Activity at start, and every later status change carries a monotonically increasing sequence number. PostgreSQL accepts only updates with a higher sequence number and drops stale states that arrive through retries or out of order. The projection can lag Temporal's real progress briefly; the query API can use a Temporal Query for live status when needed.

## Asynchronous Execution and Read-Only Diagnosis

```mermaid
sequenceDiagram
    autonumber
    actor User as Caller
    participant API as Session service / Run API
    participant DB as PostgreSQL
    participant D as Dispatcher
    participant T as Temporal
    participant W as Agent worker (v1.4.0)
    participant M as Model gateway
    participant G as Tool gateway

    User->>API: Submit a turn, or POST /runs + Idempotency-Key
    API->>API: Authenticate, check agent visibility and target scope
    API->>DB: Save acceptance record and outbox in one transaction
    API-->>User: 202 + run_id
    D->>DB: Claim pending records
    D->>T: Start Workflow (ID = run_id, task queue = dns-diagnosis-v1-4-0)
    T-->>D: Started or already exists
    D->>DB: Mark delivered
    T->>W: Schedule
    W->>DB: Activity: write RUNNING (seq=1)
    loop Reasoning loop until a conclusion or the budget runs out
        W->>M: Activity: call_model(reasoning)
        M-->>W: Next decision and the cost of this call
        W->>G: Activity: call_tool(run_id, tool, arguments)
        G-->>W: Evidence with evidence_id, or the denial reason
    end
    W->>DB: Activity: save report and final status
    User->>API: GET /runs/{run_id} or receive the stream
    API-->>User: Status and report
```

## Temporal Engineering Constraints

| Constraint | Approach |
| --- | --- |
| Determinism | Workflow code does no I/O and reads no system time or random numbers; everything goes through the SDK's `ctx` interfaces. The SDK checks this statically in CI. |
| Version isolation | One task queue per agent version. Changing reasoning logic requires a new version; in-flight tasks finish on the old version's workers. |
| History size | A single payload is limited to about 2MB by default, and a single history to about 50MB or 50,000 events. Evidence payloads and prompt snapshots go to object storage, and history carries only references. |
| Sensitive data | A Payload Codec encrypts data in history; the Temporal UI decrypts through a Codec Server with restricted access. |
| Long loops | The Manifest limits the maximum number of steps; overly long loops use continue-as-new to truncate history. |
| Budget | The Workflow tracks steps, cost, and duration, and reserves budget for the final summary call, so a `PARTIAL` report is still produced when the budget runs out. |

## Evidence and Reports

- The tool gateway assigns an `evidence_id` to every successful tool call, recording the tool name, query parameters, time range, result summary, a reference to the raw result, and a link back to the source system (for example a metrics dashboard).
- Reports use the platform's common schema: conclusion, evidence references, recommendations, open questions, `outcome`.
- Every conclusion in a report must cite at least one existing `evidence_id`. Links are generated by the platform, not written by the model. Both CI evals and production can check this automatically.

## Approved Writes (Phase 2)

```mermaid
sequenceDiagram
    autonumber
    actor Approver as Approver
    participant UI as Web chat
    participant API as Session service
    participant T as Temporal Workflow
    participant G as Tool gateway
    participant J as Jira

    T->>T: Draft the ticket and action_id, store the parameter digest, enter WAITING_APPROVAL
    T-->>UI: Push an approval card
    Approver->>UI: Approve the specific action and parameter digest
    UI->>API: Submit the approval
    API->>T: Workflow Update (validator checks approver identity, expiry, parameter digest)
    alt Validation fails
        T-->>API: Rejected, with reason
    else Validation passes
        T-->>API: State transition confirmed
        T->>G: Activity: execute action_id
        G->>G: Recheck current permission, expiry, parameter digest
        G->>J: Search by the action_id label for an existing ticket
        alt Already exists
            J-->>G: Existing issue_id
        else Does not exist
            G->>J: Create the ticket with the action_id label
            J-->>G: issue_id
        end
        G-->>T: Record the ticket reference
    end
    opt Response lost after the write and search cannot confirm
        G-->>T: Enter NEEDS_RECONCILIATION, keep the same action_id
    end
```

- An approval is bound to `run_id`, step, target, a digest of the normalized parameters, and an expiry. Any parameter change requires a new approval.
- The approver cannot be the person who started the run.
- Temporal Workflow Update is used instead of Signal: an Update has a validator and can return synchronously whether the approval was accepted.
- **Real Jira has no native idempotency key.** The only option is to write `action_id` into a label or custom field and search with JQL before creating. JQL search has index lag, so concurrent requests can still create duplicates. The mock Jira must therefore implement the same semantics, with no idempotency key and eventually consistent search, or the acceptance results will be overly optimistic.

## Delivery Order and Acceptance

| Stage | Delivery and acceptance |
| --- | --- |
| DNS diagnosis | Submit through the web chat or CLI and get a report with evidence. Duplicate submissions produce one task; runs recover after a worker restart; out-of-scope tasks and tool calls are denied; a `PARTIAL` report is produced when the budget runs out. |
| Release failure analysis | Reuses the existing session, runtime, authorization, metering, and audit, adding only agent code, a Manifest, and an evaluation suite. Verifies that old-version tasks finish and that new tasks use the target version after a rollback. |
| Mock ticketing | Verifies approval, rejection, timeout, and permission revocation. Simulates "write succeeded but the response was lost" and "search index lag", and confirms there is exactly one ticket in the end or the run goes to manual reconciliation. |

## Evaluation

- Changes to models, prompts, tools, and Manifests all trigger CI evals on redacted or simulated cases.
- Model output is nondeterministic, so each case runs several times and is judged by a pass-rate threshold, not by exact text comparison.
- Reports are checked automatically to make sure every conclusion cites a valid `evidence_id`.
- Production tracks platform latency, queue time, and task failure rate, plus diagnosis success rate (from user feedback), evidence accuracy, and cost per successful diagnosis.

## References

- [Temporal Workflow ID and starting workflows](https://docs.temporal.io/develop/python/client/temporal-client)
- [Temporal Workflow Message Passing](https://docs.temporal.io/encyclopedia/workflow-message-passing)
- [Temporal Payload Codec](https://docs.temporal.io/payload-codec)
- [Transactional Outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)
- [Demystifying Evals for AI Agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)
