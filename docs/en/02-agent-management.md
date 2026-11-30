# 02 Agent Management Layer: Development, Registration, and Release

[Back to overview](00-overview.md) · [中文](../zh/02-agent-management.md)

## Goals and Non-Goals

**Goals**

- Draw the boundary between the platform and agents with a reusable method, instead of deciding item by item.
- Define what agent developers deliver: a Manifest, code, and an evaluation suite.
- Provide the full lifecycle: registration, review, release, rollback, and retirement.

**Non-Goals**

- The first release does not support externally hosted agents. The interface is reserved for phase 3.
- The first release does not support autonomous writes without approval.

## Part 1: Boundary Method

### Foundations

| Source | Idea adopted |
| --- | --- |
| Cloud providers' shared responsibility model | The platform is responsible for the security *of* the platform; users are responsible for what they build *on* it. The boundary follows who has control, not who finds it convenient. |
| [CNCF Platforms White Paper](https://tag-app-delivery.cncf.io/whitepapers/platforms/) | Platforms provide golden paths: cross-cutting concerns become self-service capabilities so users can focus on their domain. |
| [Team Topologies](https://teamtopologies.com/key-concepts) | Platform teams serve stream-aligned teams "as a service" and reduce their cognitive load. |

### Decision Rule

> If a failure in a capability causes **security, cost, or compliance impact across agents**, the platform owns it. If it **only affects the quality of this agent's conclusions**, the agent owns it.

This rule gives a consistent answer for any new capability:

| Capability | Impact of failure | Owner |
| --- | --- | --- |
| Credential storage and injection | A leak affects every agent and team using that connection | Platform |
| Model routing and billing | Billing errors affect every team's budget | Platform |
| Quota enforcement | One runaway agent can drain a whole team's budget | Platform |
| Audit and redaction | Compliance risk | Platform |
| Durable execution and recovery | All agents share the runtime | Platform |
| Prompts and reasoning logic | Only affects this agent's conclusions | Agent |
| Which tools to call, and in what order | Only affects this agent's conclusions (the platform enforces the scope limit) | Agent |
| Report structure and wording | Only affects this agent | Agent |
| Evaluation suite content | Only affects this agent, but the platform requires a suite that meets a threshold | Written by the agent team, gated by the platform |

## Part 2: Agent Manifest

The Manifest is **the definition file written by the agent developer**. It is submitted and reviewed with every version; end users never write one. It plays the same role as Android's `AndroidManifest.xml`: it tells the platform who the agent is, what it needs, and the most it can do. The platform uses it to:

- guide users to bind the required Connections;
- compute which models a user can choose;
- block tool calls that exceed the scope limit at runtime;
- decide who can see and use the agent.

### Full Example

```yaml
apiVersion: platform/v1
kind: Agent
metadata:
  name: dns-diagnosis
  version: 1.4.0
  owner: team-dns
  oncall: dns-oncall
  description: Diagnose slow, timed-out, and intermittent DNS resolution in clusters
spec:
  riskTier: T0
  dataClassification: internal
  visibility:
    groups: [sre-all, dns-oncall]
    environments: [prod, staging]
  input:
    schema:
      type: object
      required: [cluster, domain]
      properties:
        cluster: { type: string }
        domain:  { type: string, format: hostname }
        window:  { type: string, default: 30m }
  report:
    schemaRef: platform/report/diagnosis/v1
  connections:
    - connectorType: kubernetes
      scopes: [k8s:read:events, k8s:read:pods, k8s:read:logs]
      targetFrom: input.cluster
    - connectorType: prometheus
      scopes: [prom:read:query]
      targetFrom: input.cluster
  tools:
    - mcp: platform/kubernetes-readonly@2
    - mcp: platform/prometheus@1
  models:
    reasoning:
      default: gpt-frontier
      allowed: [gpt-frontier, deepseek-reasoner, qwen-max]
    summarize:
      default: corp-gpt-mini
      allowed: [corp-gpt-mini, qwen-plus, deepseek-chat]
  budget:
    maxSteps: 30
    maxCostUsd: 2.00
    maxWallTime: 10m
  evaluation:
    suite: evals/dns-diagnosis
    minPassRate: 0.85
```

### Fields

| Field | Purpose |
| --- | --- |
| `riskTier` | Risk tier. Decides review requirements and which connection types are available. See below. |
| `dataClassification` | The highest sensitivity of data this agent handles. The platform filters models by it; for example, external models cannot process `restricted` data. |
| `visibility` | **Who can use this agent.** Declared by SSO group and environment; unrelated to backend credentials. |
| `connections` | **The most this agent can do.** References Connector Types and their scope vocabulary. See [01](01-end-user.md). |
| `tools` | References MCP tool servers registered on the platform, with versions. |
| `models` | Model slots. Model names are aliases from the platform model catalog. See [03-1](03-1-model-access-and-billing.md). |
| `budget` | Per-run budget limit. The platform also has team and member quotas; the stricter one applies. |
| `evaluation` | Location of the evaluation suite and the release gate threshold. |

### Two Kinds of Authorization

| Question | Decided by | Configured by |
| --- | --- | --- |
| Who can use this agent? | The Manifest's `visibility`, which a platform admin can narrow at release | Proposed by the agent developer, reviewed by the platform |
| What is the most this agent can do? | The Manifest's `connections.scopes` | Declared by the agent developer, reviewed by the platform |
| Whose credential does this run actually use, and for what? | The user's or team's Connection, intersected with the two above | The user or team admin |

## Part 3: Model Selection

Three parties decide the model together:

```mermaid
flowchart LR
    A["Agent slot allow list<br/>declared by developer, passed evals"] --> I{"Intersect"}
    P["Platform models<br/>listed in catalog, allowed by data class"] --> I
    Q["Quota allows<br/>enough budget left"] --> I
    I --> U["Models the user can pick"]
    U -->|"user picks"| R["Run locks the model"]
```

- Agent code only calls `ctx.call_model("reasoning", ...)` and depends on no provider SDK. The model gateway routes the call and unifies tool calling and structured output across providers.
- The allow list contains only models that passed this agent's evaluation suite. Models differ a lot in how they handle prompts, tool calls, and long context, and an unevaluated model can noticeably degrade diagnosis quality.
- The model is locked when a run starts. Switching models mid-conversation takes effect from the next turn.

## Part 4: Risk Tiers

| Tier | Capability | Review requirements | First release |
| --- | --- | --- | --- |
| T0 | Read-only | Platform reviews scopes and evaluation results | Supported |
| T1 | Writes, each approved by a human before execution | T0 requirements, plus a list of writes, rollback notes, and approver rules | Phase 2 |
| T2 | Autonomous writes without approval | Not offered | Not supported |

## Part 5: Development Contract (SDK)

The reasoning loop runs inside a Temporal Workflow, and each model call and tool call is an Activity. The developer implements one entry function:

```python
from platform_sdk import agent, Context

@agent(name="dns-diagnosis")
async def run(ctx: Context, input: DnsInput) -> DiagnosisReport:
    ctx.progress("Collecting CoreDNS metrics")
    metrics = await ctx.call_tool("prometheus.query", query=..., cluster=input.cluster)

    while not ctx.budget.exhausted:
        decision = await ctx.call_model("reasoning", messages=[...], tools=ctx.tools)
        if decision.is_final:
            break
        result = await ctx.call_tool(decision.tool, **decision.arguments)
        ...

    return await ctx.finalize(conclusion=..., evidence=[...])
```

| Interface | Description |
| --- | --- |
| `ctx.call_model(slot, ...)` | Calls the model locked for this slot through the model gateway, with automatic metering and budget deduction. |
| `ctx.call_tool(name, **args)` | Calls through the tool gateway and returns a structured result with an `evidence_id`. |
| `ctx.budget` | Remaining steps, cost, and time. The platform reserves part of the budget for the final summary call. |
| `ctx.progress(text)` | Pushes progress to the chat UI. |
| `ctx.finalize(...)` | Builds the report with the platform report schema. Conclusions can only cite existing `evidence_id`s. |

**Determinism constraints**: Workflow code is replayed on recovery, so it cannot do network or file I/O directly, and it cannot read system time or random numbers. All of these must go through the `ctx` interfaces. The SDK checks this statically in CI. Changing reasoning logic requires a new version; in-flight runs keep using the old version's workers.

## Part 6: Hosting Modes

| Mode | Description | Phase |
| --- | --- | --- |
| Platform-hosted | Agent code is packaged as an image and runs on platform workers with the platform SDK | Phase 1 |
| Externally hosted | The agent runs in the team's own environment and registers with an [A2A](https://a2a-protocol.org/) Agent Card. Model and tool calls must still go through platform gateways, using credentials dedicated to that agent | Phase 3 |

## Part 7: Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Draft: create
    Draft --> Registered: submit Manifest
    Registered --> Reviewed: scope review and evals pass
    Registered --> Draft: review rejected
    Reviewed --> Published: release to an environment
    Published --> Published: release new version or roll back
    Published --> Deprecated: mark deprecated
    Deprecated --> Retired: no unfinished runs
    Retired --> [*]
```

### Registration and Review

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Agent developer
    participant Git as Git repository
    participant CI as CI
    participant Rev as Platform reviewer
    participant Cat as Agent catalog

    Dev->>Git: Commit Manifest, code, evaluation suite
    Git->>CI: Trigger pipeline
    CI->>CI: Validate Manifest schema and Connector Type references
    CI->>CI: SDK static determinism check
    CI->>CI: Run evals, several runs per allowed model, compute pass rate
    alt New scopes or risk tier change
        CI->>Rev: Request review: scope diff, eval report
        Rev-->>Git: Approve or reject
    end
    CI->>Cat: Register immutable version (image digest, Manifest digest, eval results)
```

### Release and Rollback

![Agent release and rollback](../../assets/diagrams/en/05-release-rollback.gif)

Each agent version uses its own Temporal task queue, for example `dns-diagnosis-v1-4-0`. The release pointer switches only after the new version's workers are ready; a rollback just moves the pointer back to the old version. In-flight runs are always executed by workers of the version they locked.

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Agent developer
    participant Git as GitOps repository
    participant Rel as Release controller
    participant K8s as Kubernetes
    participant Cat as Agent catalog

    Dev->>Git: Change the target version for an environment
    Git->>Rel: Sync
    Rel->>K8s: Deploy workers listening on the new version's task queue
    K8s-->>Rel: Workers ready
    Rel->>Cat: Switch release pointer, new sessions use the new version
    opt Rollback
        Dev->>Git: Set the target version back to the old one
        Git->>Rel: Sync
        Rel->>K8s: Confirm old workers are still running, redeploy if needed
        Rel->>Cat: Switch the release pointer back
    end
    loop Periodic check
        Rel->>Cat: Count unfinished runs on non-current versions
        alt Zero and past the retention period
            Rel->>K8s: Retire that version's workers
        end
    end
```

## References

- [Android App Manifest](https://developer.android.com/guide/topics/manifest/manifest-intro)
- [A2A Agent Card](https://a2a-protocol.org/latest/specification/)
- [Backstage Software Catalog](https://backstage.io/docs/features/software-catalog/descriptor-format)
- [Temporal Workflow Determinism](https://docs.temporal.io/workflow-definition#deterministic-constraints)

## Open Questions

- Who the platform reviewers are, and the expected review turnaround.
- Where evaluation cases come from: redacted historical incidents or hand-built simulated cases.
- Retention period for old-version workers.
