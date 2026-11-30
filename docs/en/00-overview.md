# Overview: Three-Layer Architecture

[Home](../../README.md) · [中文](../zh/00-overview.md)

This platform serves internal operations teams. Its primary goal is to **centrally manage LLM quota and cost for agents**. Its secondary goal is to let teams develop, release, and maintain their own agents under one shared standard. On-call engineers mainly use agents through the web chat or the CLI. The API is open as well, but it is not the main entry point.

![Three-layer architecture](../../assets/diagrams/en/01-architecture.gif)

## Document Index

| Layer | Document | Question it answers |
| --- | --- | --- |
| End-user layer | [01 Chat Entry and Connections](01-end-user.md) | How do users work with agents? How are the credentials agents use to reach operations systems managed? |
| Agent management layer | [02 Agent Development, Registration, and Release](02-agent-management.md) | Where is the boundary between the platform and an agent? How does an agent declare what it needs? |
| Platform capability layer | [03-1 Model Access and Billing](03-1-model-access-and-billing.md) | Every model has its own pricing rules. How are they converted into one platform cost? |
| Platform capability layer | [03-2 Logs, Monitoring, and Events](03-2-observability-and-events.md) | How is a conversation traced and audited from the entry point to every model and tool call? |
| Platform capability layer | [03-3 Quota and SSO](03-3-quota-and-sso.md) | How is budget allocated to teams and members? Who is a cost attributed to? |
| Runtime | [04 Runtime](04-runtime.md) | How are tasks executed, recovered, approved, and rolled back reliably? |
| Development | [05 Development Guide: Project Layout and Framework](05-development.md) | Where does code live? How do modules depend on each other? What conventions apply everywhere? |
| Development | [06 Code and Troubleshooting Index](06-code-index.md) | Where is the code for a feature? Where do I look first when something breaks? |

## Responsibilities by Layer

| Layer | Owner | Provides | Depends on |
| --- | --- | --- | --- |
| End-user layer | Platform team | Web chat, CLI, Session API, connection management, in-chat approvals | SSO identity, agent catalog, runtime |
| Agent management layer | Platform team sets the standard; agent teams deliver against it | Manifest spec, Connector Type catalog, registration review, release and rollback, evaluation gates | Runtime, model catalog |
| Platform capability layer | Platform team | Model gateway, rate cards and metering, quota, SSO, tracing, events, audit | External model providers, corporate SSO |
| Runtime | Platform team | Durable execution, version isolation, tool gateway, approved writes | PostgreSQL, Temporal, Kubernetes |

## Design Principles

1. **Credentials and model access go through the platform only.** Agent code holds no secrets and never calls model providers or operations systems directly. Every model call goes through the model gateway, and every tool call goes through the tool gateway.
2. **The platform defines one configuration format.** Connections, permission scopes, model slots, and budgets all use platform-defined schemas. Agents can reference them but cannot invent their own formats.
3. **Effective permission is an intersection.** The permission a tool call actually has equals the intersection of the user's own permission, the upper limit declared by the agent, and the connection's own permission.
4. **Every unit of usage is attributable to a person and a team.** Each model call records user, team, agent, version, session, and run. The amount is computed with the rate card in effect at the time of the call.
5. **Agents contain only domain logic.** Identity, credentials, model routing, quota, audit, observability, and durable execution are all provided by the platform.

## End-to-End User Journey

![End-to-end user journey](../../assets/diagrams/en/02-user-journey.gif)

```mermaid
sequenceDiagram
    autonumber
    actor User as On-call engineer
    participant UI as Web chat / CLI
    participant Catalog as Agent catalog
    participant Conn as Connections
    participant Quota as Quota service
    participant RT as Runtime

    User->>UI: Sign in with SSO, pick the "DNS diagnosis" agent
    UI->>Catalog: Read the Manifest of the agent's current version
    Catalog-->>UI: Required Connector Types, scopes, model slots
    UI->>Conn: Look up the user's and team's existing connections
    alt A required connection is missing
        Conn-->>UI: Missing a read-only kubernetes connection
        UI-->>User: Offer a team connection or create a personal one
    end
    UI->>Quota: Query selectable models and remaining budget
    Quota-->>UI: Slot options intersected with platform catalog and quota
    User->>UI: Choose a model, ask a question
    UI->>RT: Create a session turn, lock version, connections, model
    RT-->>UI: Stream the analysis and the diagnosis report
```

## Glossary

| Term | Meaning |
| --- | --- |
| Session | One conversation between a user and an agent, with multiple turns. |
| Turn | One question and answer within a session. A turn can trigger one or more runs. |
| Run | One durable execution. It locks the agent version, connections, and model, and it is resumable and auditable. |
| Connector Type | The platform's unified schema for one kind of external system: auth methods, config fields, and scope vocabulary. |
| Connection | A concrete instance filled in by a user or team according to a Connector Type, including credentials. |
| Manifest | The agent's definition file, written by the agent developer. It declares identity, required connections, scope limits, model slots, and more, and is submitted for review with each version. |
| Model slot | A model position the agent defines by purpose, such as `reasoning` or `summarize`. Each slot has a default model and a list of allowed models. |
| Rate Card | The pricing rules for one model: unit prices per meter and conditional multipliers, versioned with an effective time. |
| Usage Event | One metering record produced by each model call. |
| Showback / Chargeback | FinOps terms. Showback displays cost without billing anyone; chargeback settles cost to cost centers. The first release does showback only. |
| MCP | Model Context Protocol, an open protocol for connecting agents to tools and data sources. |
| A2A | Agent2Agent protocol, an open protocol for agents to discover and call each other. An Agent Card is each agent's public self-description. |

## Phased Roadmap

| Phase | Scope |
| --- | --- |
| Phase 1 | Chat entry (web and CLI), SSO login, platform-hosted read-only diagnosis agents, team connections, external model access (OpenAI, DeepSeek, Qwen), the internal model service (priced at reference prices), rate-card metering with daily FX rates, team and member budgets, showback reports. Delegated user identity, directory sync, and the credential backend get reserved interfaces only. |
| Phase 2 | Approved write operations (validated against a mock Jira first), delegated user identity (OIDC Token Exchange), real unit prices for the internal model service, quota increase approvals. |
| Phase 3 | Externally hosted agents onboarded through A2A, chargeback settlement, cross-agent collaboration. |

## References

- [CNCF Platforms White Paper](https://tag-app-delivery.cncf.io/whitepapers/platforms/)
- [Team Topologies](https://teamtopologies.com/key-concepts)
- [Model Context Protocol](https://modelcontextprotocol.io/)
- [A2A Protocol](https://a2a-protocol.org/)
- [FinOps Foundation: FOCUS](https://focus.finops.org/)
- [OpenTelemetry GenAI Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
