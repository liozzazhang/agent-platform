# 01 End-User Layer: Chat Entry and Connections

[Back to overview](00-overview.md) · [中文](../zh/01-end-user.md)

## Goals and Non-Goals

**Goals**

- On-call engineers use agents through the web chat or the CLI, with no need to learn the API.
- Credentials that agents need to reach operations systems are stored, injected, and audited by the platform. Neither agent code nor the model ever sees a secret.
- Connections and permissions use one platform-defined format. No agent can define its own.

**Non-Goals**

- The first release has no chat-bot entry in instant messaging tools. It can be added later as another client of the Session API.
- The first release integrates only corporate SSO, for platform sign-in and cost attribution. Delegated user identity (OIDC Token Exchange) and directory sync (SCIM) get reserved interfaces but no implementation. See [05 Development Guide](05-development.md#extension-points).

## Part 1: Chat Entry

### Session Model

```mermaid
flowchart LR
    Session["Session"] -->|"contains many"| Turn["Turn"]
    Turn -->|"triggers one or more"| Run["Run"]
    Run -->|"produces"| Steps["Step: model call / tool call"]
    Run -->|"outputs"| Report["Report and evidence"]
```

- A **Session** binds one agent and one user, and keeps the conversation history.
- A **Turn** is one question and answer. When the user switches the model or a connection, the change applies from the next turn.
- A **Run** is the durable execution unit. At start it locks the agent version, connections, model, and budget. See [04 Runtime](04-runtime.md).

### Entry Points

| Entry | Description |
| --- | --- |
| Web chat | The main entry. Session list on the left, conversation in the middle, evidence, connections, and usage for this turn on the right. |
| CLI | For on-call engineers who prefer the terminal. `agentctl login` signs in with the OIDC Device Code flow, and `agentctl chat dns-diagnosis` opens an interactive chat. |
| Session API | Both the web chat and the CLI are clients of this public API. Integrations such as the alerting system use it too, but it is not the main entry. |

### Session API

| Endpoint | Description |
| --- | --- |
| `POST /v1/sessions` | Create a session with an `agent_id`, optionally with an initial model and connections. |
| `POST /v1/sessions/{id}/turns` | Send one message and get a `turn_id` back. Requires an `Idempotency-Key`. |
| `GET /v1/sessions/{id}/turns/{turn_id}/stream` | Stream tokens, step progress, action cards, and the final report over SSE. |
| `POST /v1/sessions/{id}/actions/{action_id}` | Respond to an in-chat action card: approve, add a connection, or confirm an overage. |
| `GET /v1/sessions` · `GET /v1/sessions/{id}` | Session list and details. |

### Streaming

Model tokens do not go through Temporal history, which would otherwise grow too large. The runtime writes tokens to a side channel (NATS JetStream, one subject per run, retained for only 10 minutes), and the session service subscribes and pushes them to the client over SSE. Final results and key steps are still written to Temporal and PostgreSQL. When a client reconnects, it first catches up on persisted content and then resumes the live stream.

```mermaid
sequenceDiagram
    autonumber
    actor User as On-call engineer
    participant UI as Web chat
    participant API as Session service
    participant RT as Runtime worker
    participant Bus as Side channel
    participant DB as PostgreSQL

    User->>UI: Ask a question
    UI->>API: POST /turns
    API->>DB: Save the turn, write to the outbox
    API-->>UI: 202 + turn_id
    UI->>API: GET /stream (SSE)
    API->>DB: Read persisted events
    API-->>UI: Replay past events
    RT->>Bus: Publish tokens and step progress
    Bus-->>API: Forward subscription
    API-->>UI: Live push
    RT->>DB: Persist step results and the final report
    API-->>UI: Push report.completed, close the stream
```

### In-Chat Action Cards

In the following cases the user does not leave the conversation. A card is inserted into the chat instead:

| Card | Trigger | User action |
| --- | --- | --- |
| Missing connection | No usable Connection exists for a Connector Type the Manifest requires | Pick a team connection or create a personal one |
| Write approval | A T1 agent is about to perform a write | The approver approves or rejects. See [04 Runtime](04-runtime.md) |
| Insufficient budget | The reservation exceeds the remaining budget | Switch to a cheaper model or request a quota increase. See [03-3](03-3-quota-and-sso.md) |

## Part 2: Connections and Credentials

### Decision: the platform owns credentials and defines their format

An agent only declares which kinds of connections it needs and how much scope it needs. Storing, selecting, injecting, and auditing credentials are all done by the platform, for three reasons:

1. **Permission math needs one vocabulary.** The platform intersects user permission, the agent's declaration, and the connection's permission, so all three must use the same scope names.
2. **Audit needs one structure.** Each tool call records which connection, which scopes, and which target it used. Without a shared format there is no central audit.
3. **User experience needs one page.** The connection page renders forms from the schema, so no agent has to build its own configuration UI.

This matches the approach of the [Airbyte connector spec](https://docs.airbyte.com/connector-development/connector-specification-reference), [n8n credential types](https://docs.n8n.io/integrations/creating-nodes/build/reference/credentials-files/), and [Terraform provider schemas](https://developer.hashicorp.com/terraform/plugin/framework/handling-data/schemas): the platform defines how systems are connected, and consumers only reference it.

### Three-Part Model

```mermaid
flowchart LR
    subgraph platform [Maintained by the platform]
        CT["Connector Type<br/>auth methods, config schema, scope vocabulary"]
    end
    subgraph owner [Filled in by a user or team]
        CN["Connection<br/>concrete instance and credentials"]
    end
    subgraph dev [Declared by the agent developer]
        MF["Manifest<br/>references Connector Types and scopes"]
    end
    CT -->|"instantiated by schema"| CN
    CT -->|"referenced by"| MF
    MF -.->|"matched at runtime"| CN
```

**Connector Type example** (maintained by the platform, one per kind of system):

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
      cluster:   { type: string, description: Cluster identifier }
      apiServer: { type: string, format: uri }
      namespaces:
        type: array
        items: { type: string }
        description: Namespaces allowed; empty means all
  secretFields: [token, caCert]
  scopes:
    - name: k8s:read:events
      description: Read Events
    - name: k8s:read:pods
      description: Read Pod metadata and status, excluding env and values referenced from Secrets
    - name: k8s:read:logs
      description: Read container logs; results are redacted
  deniedAlways: [secrets, pods/exec, pods/attach]
```

**Connection example** (filled in by a team admin on the connection page, following the schema above):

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

**Reference in the Manifest** (written by the agent developer, contains no credentials):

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

`targetFrom` means the connection target comes from user input. The platform uses it to pick Connections whose target matches, and at runtime it blocks tool calls that reach any other target.

### Adding a New System

When an agent needs a system the platform does not support yet, the developer submits a new Connector Type (schema, scope vocabulary, and the matching MCP tool implementation) for review by the platform team. The review focuses on whether scopes are fine-grained enough and whether `deniedAlways` covers the dangerous operations. Once approved, every agent can reference it.

### Three Identity Modes

| Mode | When to use | Pros | Cons | Phase |
| --- | --- | --- | --- | --- |
| Delegated user identity | The target system supports corporate SSO (for example Kubernetes, Argo CD, or Grafana with OIDC) | The target system sees the actual user, so permissions and audit are accurate by design | Requires OIDC and Token Exchange support in the target system | Interface reserved in the first release, implemented in phase 2 |
| User- or team-provided credentials | The target system supports only static tokens or accounts | Works almost everywhere; permissions can be split per team | Credentials need rotation and secure storage on the platform | Phase 1 |
| Platform service identity | Read-only, low-sensitivity data that every team needs | Least configuration | The target system cannot see the real user, so platform ACLs must fill the gap | Phase 1, read-only only |

Resolution order for a tool call: delegated user identity first (not implemented in the first release, so the tool gateway skips this step); otherwise the user's personal connection; otherwise a connection of the user's team. Platform service identity is used only for read-only scopes that the Connector Type explicitly allows.

### Effective Permission Is an Intersection

![Credential resolution and permission intersection](../../assets/diagrams/en/03-credential-resolution.gif)

The effective permission of a tool call is:

```math
\text{Effective} = \text{User permission} \cap \text{Manifest scope limit} \cap \text{Connection scopes}
```

- **User permission**: decided by the target system under delegated identity; otherwise decided by platform ACLs, for example "team-dns may access the kube-system and dns namespaces in prod-east".
- **Manifest scope limit**: the reviewed upper bound of the agent, which keeps a prompt-injected agent from exceeding it.
- **Connection scopes**: the scopes configured on the connection itself.

The intersection prevents the confused deputy problem, where the platform holds a powerful credential and a user gets the agent to do something the user could not do directly.

```mermaid
sequenceDiagram
    autonumber
    participant W as Agent worker
    participant G as Tool gateway
    participant DB as Run records
    participant ACL as Platform ACL
    participant V as Credential store
    participant S as Target system

    W->>G: call_tool(run_id, k8s.list_events, cluster=prod-east)
    G->>DB: Look up user, team, agent version, locked connections by run_id
    DB-->>G: Run context (identity passed by the worker is not trusted)
    G->>G: Check the target is within this run's scope
    G->>ACL: Query the user's permission on prod-east
    ACL-->>G: Read-only on kube-system and dns namespaces
    G->>G: Intersect user permission, Manifest limit, connection scopes
    alt Intersection covers the required scopes
        G->>V: Read connection credential (short-lived cache)
        V-->>G: token
        G->>S: Call as the connection, parameters limited to the intersection
        S-->>G: Result
        G->>G: Redact, assign evidence_id, write audit
        G-->>W: Structured evidence
    else Intersection is insufficient
        G->>G: Write audit (denial reason)
        G-->>W: Denied, returns the missing scopes
    end
```

### Credential Storage

The only existing infrastructure for the first release is corporate SSO. There is no secret management system yet, and the storage backend has not been chosen. Platform code therefore depends only on a `CredentialStore` interface, and a Connection's `secretRef` uses a backend-neutral `secret://` address. Once a backend is chosen, only one new implementation is needed.

| Backend | Description | Pros | Cons | Status |
| --- | --- | --- | --- | --- |
| `local` | Ciphertext in PostgreSQL, master key from a local file or environment variable | No dependencies | Weak master key protection; for development and testing only | Used in development |
| `kms-envelope` | Each credential is encrypted with its own data key; the data key is encrypted by a cloud KMS master key; ciphertext lives in PostgreSQL | Few dependencies, fast to ship | Rotation, access audit, and leases must be built in-house | Candidate |
| `openbao` | Credentials live in OpenBao's KV engine; the tool gateway authenticates with Kubernetes workload identity | Mature audit, leases, dynamic credentials | One more stateful system to operate | Candidate |

[OpenBao](https://openbao.org/) is an open-source fork of HashiCorp Vault. After HashiCorp moved Vault to the BSL license in 2023, the community forked the last MPL 2.0 release as OpenBao, now hosted by the Linux Foundation. Its API is largely compatible with Vault, and it offers KV storage, encryption as a service (Transit), dynamic credentials, PKI, Kubernetes auth, and audit logs.

Whichever backend is chosen, one rule holds: **only the tool gateway can read credential plaintext.** The session service can only write when a user creates a connection, and workers and agent code have no read path at all.

### First-Release Rollout

1. The platform team provides three Connector Types: Kubernetes, Prometheus, and Argo.
2. Team admins create read-only connections per environment for their team, and declare in the platform ACL which environments and namespaces the team can access.
3. Personal connections are used only for the few systems that need a personal identity, such as a personal Jira token.
4. A NetworkPolicy prevents workers from reaching operations systems directly. They can reach only the tool gateway and the model gateway.

## Prompt Injection Defense

Kubernetes Events, logs, Argo errors, and alert descriptions can all contain externally controlled text. The platform limits the impact at three levels:

- **Permission level**: effective permission is an intersection, and the target scope is locked at session start. Even a manipulated model cannot reach resources outside that scope.
- **Data level**: tool results are marked as untrusted data in the prompt, separate from system instructions.
- **Output level**: reports and ticket drafts are redacted before they are shown or submitted for approval.

## References

- [MCP Authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization): explicitly forbids passing user tokens through to downstream services.
- [RFC 8693 OAuth 2.0 Token Exchange](https://www.rfc-editor.org/rfc/rfc8693)
- [RFC 8628 OAuth 2.0 Device Authorization Grant](https://www.rfc-editor.org/rfc/rfc8628)
- [Amazon Bedrock AgentCore Identity](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/identity.html)
- [OWASP Top 10 for LLM Applications](https://genai.owasp.org/llm-top-10/): Excessive Agency and Prompt Injection.

## Open Questions

- Where the initial platform ACL data comes from: maintained by hand, or synced from an existing CMDB or service catalog.
- Whether the credential backend is `kms-envelope` or `openbao`, and who owns the deployment. This must be decided before production.
