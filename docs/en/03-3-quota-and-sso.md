# 03-3 Platform Capability Layer: Quota and SSO

[Back to overview](00-overview.md) · [中文](../zh/03-3-quota-and-sso.md)

## Goals and Non-Goals

**Goals**

- Allocate model budget in money to teams and members, and stop calls promptly when it runs out.
- Attribute every cost clearly to a team.
- Users sign in with corporate SSO, and team and cost center come from SSO information.

**Non-Goals**

- The first release does no financial settlement (chargeback), only showback.

## Part 1: Quota Model

### Hierarchy

Modeled on [Cursor's Teams and Enterprise limits](https://cursor.com/docs/account/teams/pricing): a team has a total budget, members have a default limit, and limits can be adjusted per member or per group.

```mermaid
flowchart TB
    Org["Organization budget<br/>optional"] --> Team["Team monthly budget<br/>e.g. team-dns: 2000 USD"]
    Team --> Default["Member default limit<br/>e.g. 100 USD each"]
    Team --> Group["SSO group override<br/>e.g. dns-oncall: 300 USD"]
    Team --> Member["Member override<br/>e.g. alice: 500 USD"]
    Team --> AgentCap["Agent cap<br/>optional"]
    Run["Per-run budget<br/>from the Manifest"]
```

### Computing the Effective Limit

A user can match several rules at once. Cursor Enterprise takes the highest one so that users are not blocked by mistake. For an internal platform whose first goal is cost control, the suggested rule is:

1. If there is a member override, use it.
2. Otherwise, if the user belongs to one or more SSO groups with an override, use the highest of those.
3. Otherwise, use the team's member default limit.
4. None of the above can exceed the team's remaining budget.

| Approach | Pros | Cons |
| --- | --- | --- |
| Highest wins (Cursor) | A rule set too low never blocks a user by mistake | Joining a high-limit group bypasses a personal limit |
| Lowest wins | Most cost control | With many rules, users struggle to understand why they are limited |
| Priority order (suggested) | Personal override is the clearest; highest among groups; everything capped by the team budget | The UI must show which rule is currently in effect |

### Quota Dimensions

| Dimension | Unit | Purpose |
| --- | --- | --- |
| Budget | Money (USD, CNY for display) | The main cost control; deducted at list cost |
| RPM / TPM | Requests and tokens per minute | Per-model rate limiting to protect provider capacity; not used for billing |
| Concurrent runs | Count | Prevents mass simultaneous runs, for example during an alert storm |
| Per-run budget | Money, steps, duration | From the Manifest; keeps a single task from running away |

The budget period defaults to the calendar month, with a configurable time zone. The internal model service deducts quota at reference prices but has no real spend, so each member can receive a weekly included allowance for it, similar to Cursor's weekly usage pool; after it runs out, usage is deducted from the team budget.

## Part 2: Reserve First, Settle Later

The actual cost of a model call is known only after the call finishes. To keep concurrent calls from overdrawing together, the platform reserves first and settles later:

```mermaid
sequenceDiagram
    autonumber
    participant GW as Model gateway
    participant Q as Quota service
    participant L as Quota ledger
    participant P as Model provider

    GW->>Q: reserve(run_id, user, team, estimated amount)
    Q->>Q: Compute effective limit: member override, group override, default, team remaining
    Q->>L: Atomically deduct available: available = limit − settled − reserved
    alt Enough available
        L-->>Q: reservation_id, TTL 10 minutes
        Q-->>GW: Reserved
        GW->>P: Call the model
        P-->>GW: Response and usage
        GW->>Q: settle(reservation_id, actual amount)
        Q->>L: Append settlement record, release the reservation
        Q->>Q: Check whether 80% or 100% was crossed
    else Not enough available
        Q-->>GW: Rejected, returns the rule in effect and the remaining amount
    end
    Note over Q,L: Reservations not settled before the TTL are released automatically, with a release record appended
```

- **Estimated amount** = estimated input tokens × input price + `max_tokens` × output price, with prices from the model's current rate card.
- **The ledger is append-only**: reservations, settlements, releases, and adjustments are each a record, and balances are derived from the records, so everything is traceable.
- **Implementation**: the first release does atomic deduction with a conditional update in PostgreSQL (`UPDATE ... WHERE available >= estimate`), which is enough for internal volumes. As concurrency grows, hot counters can move to Redis while PostgreSQL remains the ledger.

### Behavior When Over Budget

| Situation | Behavior |
| --- | --- |
| Soft limit (80%) | Usage continues; the user and team admin are notified |
| Hard limit (100%) | New model calls are rejected. Only that user or team is paused; others are unaffected |
| Hard limit reached mid-run | A small overdraft (for example 0.5 USD) is allowed to produce a "partial" report, so the user is not left with nothing |
| In-chat notice | An insufficient-budget card shows the rule in effect and the remaining amount, and lets the user switch to a cheaper model or request an increase |

## Part 3: Cost Attribution

| Scenario | Charged to | Notes |
| --- | --- | --- |
| A user uses an agent in chat | The user's team (from SSO) | The agent dimension is recorded too, so the owning agent team can see its agent's total cost |
| The user belongs to several teams | The team the user picks in the session; defaults to the primary team | Locked at session start |
| A run triggered by the alerting system | The team that owns the service identity | A service identity must name its owning team when registered |
| Agent development, testing, CI evals | The owning agent team's development budget | Tracked separately from the production budget |

## Part 4: Quota Increase Requests

```mermaid
sequenceDiagram
    autonumber
    actor User as User
    participant UI as Web chat
    participant Q as Quota service
    actor Admin as Team budget owner
    participant N as Notification service

    User->>UI: Request a temporary increase from the budget card, with amount and reason
    UI->>Q: Create the increase request
    Q->>N: Publish approval.requested
    N-->>Admin: IM notification
    Admin->>Q: Approve, set amount and expiry
    Q->>Q: Append a temporary member override, write audit
    Q-->>UI: Push the updated limit
    Note over Q: The temporary override expires automatically
```

Changes to a team's total budget are approved by the organization-level budget owner through the same flow.

## Part 5: SSO

### Sign-In Methods

| Client | Method | Notes |
| --- | --- | --- |
| Web chat | OIDC authorization code + PKCE | Standard browser sign-in |
| CLI | OIDC Device Code ([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)) | `agentctl login` shows a code; the user completes sign-in in a browser |
| Services such as the alerting system | OAuth Client Credentials | Service identities are registered on the platform and can trigger only T0 read-only agents |

### Team Mapping

```mermaid
sequenceDiagram
    autonumber
    actor User as User
    participant UI as Web or CLI
    participant IdP as Corporate SSO
    participant API as Platform API
    participant Map as Team mapping table

    User->>UI: Sign in
    UI->>IdP: OIDC authorization request
    IdP-->>UI: ID Token (email, groups)
    UI->>API: Call with the token
    API->>API: Verify signature, audience, expiry
    API->>Map: Map groups to platform teams and cost centers
    Map-->>API: Primary team, team list, cost center
    API-->>UI: Session established, show available agents and remaining budget
```

- The team mapping table holds "SSO group → platform team → cost center". Platform admins maintain it, and changes are audited.
- When a user leaves or is removed from an SSO group, the next token check removes that team's access; personal connections are disabled and queued for cleanup. The first release relies only on the sign-in token. Directory sync has a reserved `DirectoryProvider` interface, and real-time deactivation events can be wired in once the corporate SSO supports SCIM.
- An agent's `visibility` is also evaluated by SSO group. See [02](02-agent-management.md).

### Service Identities

| Field | Description |
| --- | --- |
| `client_id` | Client registered in corporate SSO |
| `owner_team` | Owning team; costs are charged here |
| `allowed_agents` | Agents it may trigger; T0 only |
| `max_concurrency` | Maximum concurrent runs |
| `dedup_key` | Idempotency key from alert fingerprint plus time window, so alert storms do not trigger duplicates. See [04](04-runtime.md) |

## References

- [Cursor Team Pricing](https://cursor.com/docs/account/teams/pricing) · [Cursor Spend Limits](https://cursor.com/help/account-and-billing/spend-limits)
- [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html)
- [RFC 7636 PKCE](https://www.rfc-editor.org/rfc/rfc7636)
- [FinOps Foundation: Chargeback and Showback](https://www.finops.org/framework/capabilities/invoicing-chargeback/)

## Open Questions

- Source of the SSO group to team and cost center mapping: SSO groups or the HR system.
- Time zone of the budget period, and how each team's initial budget is set.
