# 03-1 Platform Capability Layer: Model Access and Billing

[Back to overview](00-overview.md) · [中文](../zh/03-1-model-access-and-billing.md)

## Goals and Non-Goals

**Goals**

- Every agent model call goes through one model gateway, so the platform has a central view of usage and cost.
- Every model has its own pricing rules. The platform expresses them in one structure and converts them into one amount.
- The first release onboards three external providers (OpenAI, DeepSeek, Qwen) and one internal model service (code name `corp-llm`), all with the same structure.

**Non-Goals**

- The model gateway serves only agents on the platform. It is not offered as a general-purpose internal LLM gateway.
- The first release does showback (displaying cost) only, not chargeback (settling cost to cost centers).

## Key Decision: Bill by Amount, Not by Token

Models tokenize differently, so the same text produces different token counts on different models. Unit prices differ even more: a million tokens on a cheap model and on a flagship model can differ by more than a hundred times. **Token counts are therefore not comparable across models and cannot serve as a common budget unit.** The platform uses money as the common unit. Tokens are only each model's own metering basis and a rate-limiting basis.

This matches [Cursor's pricing approach](https://cursor.com/docs/models-and-pricing): third-party models are charged at the provider's public list price, itemized by input, cache write, cache read, and output; special cases are expressed as multipliers; team and member limits are all in US dollars.

![Model call metering and quota settlement](../../assets/diagrams/en/04-metering-quota.gif)

## Part 1: Model Gateway

```mermaid
flowchart LR
    W["Agent worker<br/>ctx.call_model(slot)"] --> GW["Model gateway"]
    subgraph gateway [Inside the model gateway]
        Auth["Identity check<br/>worker workload identity + run_id"]
        Route["Routing<br/>slot to model snapshot to endpoint"]
        Quota["Quota reserve and settle"]
        Norm["Usage normalization"]
        Meter["Rate card pricing"]
    end
    GW --> Auth --> Quota --> Route
    Route --> P1["External provider A"]
    Route --> P2["External provider B"]
    Route --> P3["Internal model service"]
    Route --> Norm --> Meter --> UE[("Usage events")]
```

Responsibilities:

| Responsibility | Description |
| --- | --- |
| Identity | Accepts calls only from platform workers, which authenticate with Kubernetes workload identity and attach a `run_id`. The gateway looks up user, team, agent, and the locked model by `run_id`. |
| Protocol unification | Exposes one internal interface (compatible with the OpenAI Chat Completions format) and adapts to each provider: message format, tool calls, structured output, streaming events. |
| Credentials | Provider credentials live only in the gateway: API keys for external providers, and client credentials plus access tokens for the internal model service. Agents and workers cannot read them. |
| Metering and quota | Reserves an amount before the call, settles with the rate card after it, and writes a usage event. |
| Retries | Retries only within the same model snapshot, or switches to another endpoint of the same model (for example provider direct versus cloud-hosted), each with its own rate card. The first release does no automatic cross-model fallback, because that changes both result quality and cost. |

### Model Catalog

```yaml
kind: Model
metadata:
  alias: gpt-frontier
spec:
  provider: openai
  snapshot: gpt-frontier-yyyy-mm-dd
  endpoints:
    - name: openai
      rateCard: gpt-frontier/openai
    - name: cloud-regional
      rateCard: gpt-frontier/cloud-regional
  contextWindow: 400000
  capabilities: [tools, json_schema, vision, prompt_cache, reasoning]
  maxDataClassification: internal
  limits: { rpm: 500, tpm: 400000 }
  status: active
```

- An agent Manifest references only the `alias`. The alias points to a fixed snapshot, never to a provider's `latest`-style alias, so the model cannot be swapped without anyone knowing.
- Moving an alias to a new snapshot is a platform change: the affected agents must pass their evaluations again.
- `maxDataClassification` enforces data classification. Levels from low to high are `public`, `internal`, `confidential`, `restricted`. External models default to at most `internal`, the internal model service can go up to `confidential`, and `restricted` data is not sent to any model by default and needs a separate assessment.

### First Providers

| Provider | Access | Protocol | Pricing currency | Pricing traits |
| --- | --- | --- | --- | --- |
| OpenAI | OpenAI API | Native | USD | Separate prices for input, cached input, and output; Batch discount; long-context and priority tiers on some models |
| DeepSeek | DeepSeek Open Platform | OpenAI-compatible | CNY on the China site, USD on the international site | Input priced separately for cache hits and misses; reasoning tokens in thinking mode count as output |
| Qwen | Alibaba Cloud Model Studio, with separate China mainland and international sites | OpenAI-compatible | CNY in China mainland, USD internationally | Tiered by the input length of each request; on some models thinking and non-thinking output have different prices; cache hits billed at a fraction of the input price |
| Internal model service (`corp-llm`) | The company's internal model service, hosting OpenAI-family models | Azure OpenAI-compatible | No bill; reference prices in USD | Fair-use tier with no per-token charge; the platform prices it at the public list price of the same model. See below |

- ChatGPT is OpenAI's consumer product and subscription. The platform uses the OpenAI API, billed per token, which has nothing to do with ChatGPT subscriptions.
- All four are compatible with the OpenAI or Azure OpenAI interface, so protocol adaptation is small. But **a compatible protocol does not mean compatible usage fields**; usage normalization is still implemented per provider. See the next section.
- Different sites of the same model (for example Qwen's China mainland and international sites) differ in price and currency, so they are two endpoints with two rate cards.

### Internal Model Service

The internal model service differs from external providers mainly in authentication and pricing. The protocol itself matches Azure OpenAI.

| Item | Approach |
| --- | --- |
| Protocol | Azure OpenAI format: `POST <base_url>/openai/deployments/<deployment>/chat/completions?api-version=<version>`. Usage fields match OpenAI, so normalization reuses the OpenAI mapping. |
| Authentication | Two steps. First exchange client credentials (client ID and secret) for an access token at the company's OAuth2 service (client credentials grant), then call the model with the token in the `api-key` header. |
| Caller identifier | Each application has an app key, sent in the request body's `user` field as JSON, like `{"appkey": "<app key>"}`. The platform applies as one application, so all agents share one app key; attribution to user, team, and agent comes from the platform's own usage events. |
| Token caching | The gateway caches the access token and refreshes it 60 seconds before expiry; concurrent requests that find it expired trigger only one refresh. On a 401 it forces a refresh and retries once, then returns `PROVIDER_AUTH_FAILED` if it still fails. |
| Credential lifetime | Client credentials require an application and approval, and have a fixed expiry date (usually a few months). The expiry date is set in deployment config; `jobs` checks it daily and publishes `platform.provider.credential_expiring` 30 and 7 days before expiry so the owner renews in time. |
| Data classification | `maxDataClassification` follows the classification approved in the application, usually `confidential`. |
| Rate limits | `rpm` and `tpm` follow the fair-use limits published by the internal service. |
| Configuration | Service URL, token URL, client credentials, and app key are injected through deployment config and **never committed**. The model catalog records only the deployment name and API version. |

```mermaid
sequenceDiagram
    autonumber
    participant GW as Model gateway
    participant Cache as Token cache
    participant IdP as Company OAuth2 service
    participant Svc as Internal model service

    GW->>Cache: Get access token
    alt No token cached, or it expires within 60 seconds
        Cache->>IdP: client_credentials (client ID and secret)
        IdP-->>Cache: access_token, expires_in
    end
    Cache-->>GW: access_token
    GW->>Svc: chat/completions, api-key header, app key in the user field
    alt Returns 401
        GW->>Cache: Force token refresh
        GW->>Svc: Retry once
    end
    Svc-->>GW: Response and usage
```

Model catalog example:

```yaml
kind: Model
metadata:
  alias: corp-gpt-mini
spec:
  provider: corp-llm
  snapshot: gpt-mini-yyyy-mm-dd
  endpoints:
    - name: corp-llm
      deployment: gpt-mini
      apiVersion: yyyy-mm-dd
      rateCard: corp-gpt-mini/corp-llm
  contextWindow: 128000
  capabilities: [tools, json_schema]
  maxDataClassification: confidential
  limits: { rpm: 60, tpm: 100000 }
  status: active
```

## Part 2: Converting Prices

### Step 1: Normalize Usage

Providers report usage fields with different meanings. Adding them up directly would double-count or miss charges. Each provider adapter in the model gateway maps raw usage to the platform's common meters.

| Platform meter | OpenAI | DeepSeek | Qwen | Anthropic (later) |
| --- | --- | --- | --- | --- |
| `input` (input not served from cache) | `prompt_tokens` − `cached_tokens` | `prompt_cache_miss_tokens` | `prompt_tokens` − `cached_tokens`; with explicit caching, also subtract cache creation | `input_tokens` |
| `cache_read` | `prompt_tokens_details.cached_tokens` | `prompt_cache_hit_tokens` | `prompt_tokens_details.cached_tokens` | `cache_read_input_tokens` |
| `cache_write` | Not billed separately | Not billed separately | Explicit cache creation tokens priced separately | `cache_creation_input_tokens`, split into 5-minute and 1-hour tiers |
| `output` | `completion_tokens` (already includes reasoning tokens) | `completion_tokens` (already includes thinking-mode reasoning tokens) | `completion_tokens`; recorded as `output_thinking` in thinking mode | `output_tokens` |
| `reasoning` (recorded only, not billed separately) | `completion_tokens_details.reasoning_tokens` | `completion_tokens_details.reasoning_tokens` | `completion_tokens_details.reasoning_tokens` | Already included in `output_tokens` |

> Field meanings follow each provider's current documentation. Each adapter ships with unit tests that pin the mapping to real response samples, so tests fail first when a provider changes its fields.

Besides tokens, meters also cover images, audio duration, and tool call counts (such as web search). The gateway also records the **conditions** that affect price: total input length of the request, whether thinking mode is on, service tier (standard, batch, priority), and endpoint (direct, regional).

### Step 2: Rate Card

Each endpoint of each model has one rate card, versioned with an effective time. It records that model's own pricing rules. Rate cards use the provider's **original currency** and are never pre-converted.

**Example: USD pricing with a long-context multiplier**

```yaml
kind: RateCard
metadata:
  name: gpt-frontier/openai
  version: 3
  effectiveFrom: 2026-12-01T00:00:00Z
  currency: USD
  source: https://<provider pricing page>
spec:
  unit: per_million_tokens
  meters:
    input: 3.00
    cache_read: 0.30
    output: 15.00
  modifiers:
    - name: long-context
      when: { inputTotalTokens: { gt: 200000 } }
      multiply: { input: 2.0, cache_read: 2.0, output: 1.5 }
    - name: batch
      when: { serviceTier: batch }
      multiply: { "*": 0.5 }
  fees:
    web_search: { per: 1000, price: 10.00 }
  platformFee:
    perMillionTokens: 0.00
```

**Example: CNY pricing tiered by input length**

```yaml
kind: RateCard
metadata:
  name: qwen-plus/cn-mainland
  version: 1
  effectiveFrom: 2026-12-01T00:00:00Z
  currency: CNY
  source: https://<provider pricing page>
spec:
  unit: per_million_tokens
  tiers:
    by: inputTotalTokens
    ranges:
      - upTo: 128000
        meters: { input: 0.80, cache_read: 0.16, output: 2.00, output_thinking: 8.00 }
      - upTo: 256000
        meters: { input: 2.40, cache_read: 0.48, output: 20.00, output_thinking: 24.00 }
      - upTo: 1000000
        meters: { input: 4.80, cache_read: 0.96, output: 48.00, output_thinking: 64.00 }
  platformFee:
    perMillionTokens: 0.00
```

> These numbers only illustrate the structure and are not any provider's actual prices.

- **meters**: unit price per meter.
- **tiers**: picks one complete price set per request based on a condition (usually total input length). The whole request uses that tier; it is not progressive. Use either `tiers` or `meters`.
- **modifiers**: conditional multipliers. Conditions are evaluated per request and, when matched, apply to the whole request. Multiple multipliers are multiplied together.
- **fees**: per-call or per-quantity extra charges, such as tool call fees.
- **platformFee**: platform service fee per million tokens, the equivalent of Cursor's Token Rate. It is 0 in the first release; the field is kept to cover the platform's own infrastructure cost later. The platform fee is always in USD.
- When thinking mode has its own price, normalization records output as `output_thinking` and the rate card gives it a separate price. No extra rule type is needed.

**Example: reference prices (internal model service with no actual bill)**

```yaml
kind: RateCard
metadata:
  name: corp-gpt-mini/corp-llm
  version: 1
  effectiveFrom: 2026-12-01T00:00:00Z
  currency: USD
  basis: reference
  source: https://<public pricing page of the same model>
spec:
  unit: per_million_tokens
  meters:
    input: 0.40
    cache_read: 0.10
    output: 1.60
  effectiveCost: zero
  platformFee:
    perMillionTokens: 0.00
```

- **basis**: `list` means the provider's list price and is the default; `reference` means a reference price for a model with no actual bill, taken from the public list price of the same model.
- **effectiveCost**: `zero` records the effective cost as 0.

The internal model service does not charge per token today, so it uses reference prices: list cost is computed and deducted from quota as usual, and showback shows "what this would cost on an external model". That puts internal and external usage on the same scale, and quota keeps any single agent from using up the internal service's fair-use limits. When the internal team publishes real prices, add a new version with `basis: list`.

### Step 3: Compute

```math
\text{Original cost} = \sum_{m \in \text{meters}} q_m \times p_m^{(\text{tier})} \times \prod_{k \in \text{matched modifiers}} r_{k,m} \;+\; \sum \text{fees}
```

```math
\text{Cost (USD)} = \frac{\text{Original cost}}{\text{FX rate of the day}} \;+\; q_{\text{total tokens}} \times p_{\text{platform fee}}
```

Here $q_m$ is the quantity of a meter, $p_m^{(\text{tier})}$ is the unit price of the matched tier (or the `meters` price when there are no `tiers`), and $r_{k,m}$ is a multiplier. The FX rate is 1 when the original currency is USD.

**Example 1: a normal call with cache hits**

10,000 input tokens in total, 8,000 of them served from cache; 1,000 output tokens; no modifiers matched.

| Meter | Quantity | Unit price (per million) | Cost |
| --- | --- | --- | --- |
| input | 2,000 | \$3.00 | \$0.0060 |
| cache_read | 8,000 | \$0.30 | \$0.0024 |
| output | 1,000 | \$15.00 | \$0.0150 |
| Total | | | **\$0.0234** |

**Example 2: long-context modifier plus a platform fee**

250,000 input tokens (no cache hits) and 4,000 output tokens. The input exceeds 200,000, so the `long-context` modifier applies. Assume a platform fee of \$0.25 per million tokens.

| Meter | Quantity | Unit price | Multiplier | Cost |
| --- | --- | --- | --- | --- |
| input | 250,000 | \$3.00 | ×2.0 | \$1.5000 |
| output | 4,000 | \$15.00 | ×1.5 | \$0.0900 |
| Platform fee | 254,000 | \$0.25 | | \$0.0635 |
| Total | | | | **\$1.6535** |

**Example 3: CNY rate card, tiered by input length, thinking mode on**

Using `qwen-plus/cn-mainland` above: 150,000 input tokens (no cache hits), thinking mode on, 2,000 output tokens. The input falls in the 128,000 to 256,000 tier. Assume the day's rate is 1 USD = 7.1000 CNY.

| Meter | Quantity | Unit price (per million, tier 2) | Cost |
| --- | --- | --- | --- |
| input | 150,000 | ¥2.40 | ¥0.3600 |
| output_thinking | 2,000 | ¥24.00 | ¥0.0480 |
| Original total | | | ¥0.4080 |
| Converted to USD | | ÷ 7.1000 | **\$0.057465** |

### Precision, Currency, and Exchange Rates

- **Accounting currency is USD.** Quota deduction and showback reports use USD. Amounts are stored as **integer micro-units** (1 USD = 1,000,000 micro-USD, same for CNY) to avoid floating-point error. Per-call cost is computed in decimal and rounded half-to-even to the micro-unit at the end.
- **Rate cards keep the original currency.** A CNY rate card is converted to USD on every call, using the exchange rate of the day the call happened. The usage event stores the original amount, its currency, and the ID of the FX record used.
- **Exchange rates sync once a day.** A scheduled `fx-sync` job pulls the USD/CNY rate from a public source every day and writes it to the `fx_rates` table (date, base, quote, rate, source, fetch time). A call uses the rate for its UTC date; if today's rate has not been synced yet, it uses the most recent day.
- **On sync failure, the latest rate keeps being used.** Every failure raises an alert. After 3 days without an update, a `platform.fx.sync_failed` event is published and reports are marked "FX rate stale". A platform admin can enter a rate manually, which is audited.
- **CNY in reports.** USD-priced costs are converted to CNY at the rate of the event's day; costs whose original currency is CNY are shown in their original amount, without converting back and forth.
- **Reconciliation uses the original currency.** A provider bill in CNY is compared with the CNY totals in usage events, so exchange rate movements do not create differences.
- **The source is configurable.** Candidates include a public API based on the European Central Bank reference rates (free, updated on working days, CNY derived through a cross rate via EUR) and the RMB central parity rate published by the China Foreign Exchange Trade System (updated on working days, the most authoritative, but requires page parsing). The default is the former; if finance requires the central parity rate, switching the source changes no other code.
- Rate cards only get new versions; historical versions are never edited. Each usage event records the rate card version and FX record it used, so historical cost can be recomputed at any time.

## Part 3: Coverage

Rate cards unify the **pricing structure**, not the prices. Here is how each pricing pattern is handled:

| Pricing pattern | Example | Handling |
| --- | --- | --- |
| Itemized per-token pricing | Separate prices for input, output, cache read, cache write | `meters` |
| Per-request tiers: multipliers | Once input exceeds a length, each price is multiplied by a fixed factor | `modifiers` |
| Per-request tiers: full price sets | Qwen tiers by input length, each tier with its own set of prices | `tiers` |
| Separate thinking-mode price | Some models charge more for output in thinking mode | Split into an `output_thinking` meter |
| Different pricing currency | DeepSeek and Qwen China sites price in CNY | Rate card keeps the original currency; converted at the day's rate per call |
| Cache retention differences | 5-minute and 1-hour cache writes priced differently | Split into two meters |
| Service tiers | Batch discount, priority surcharge, fast mode | `modifiers` |
| Regions and endpoints | Surcharge on a cloud provider's regional endpoint | One rate card per endpoint, or `modifiers` |
| Non-token metering | Images, audio duration | Add a meter |
| Tool call fees | Web search billed per thousand calls | `fees` |
| Time-based storage | Explicit context caching billed by tokens and hours | Not tied to a single call; allocated periodically to the session or agent that created the cache |
| Internal model with no bill | Fair-use tier with no per-token charge | Reference prices: `basis: reference`, `effectiveCost: zero` |
| Reserved throughput | Azure PTU or Bedrock Provisioned Throughput billed hourly at a fixed fee | Set an internal unit price and meter per call; the gap between the real bill and metering shows up in reconciliation |
| Contract discounts, committed usage | Enterprise agreement discounts | Do not affect per-call metering; only affect effective cost |

## Part 4: List Cost and Effective Cost

| Basis | Meaning | Use |
| --- | --- | --- |
| List cost (ListCost) | Amount computed with the rate card | Showback reports and quota deduction. Stable, and users can verify it against public prices. |
| Effective cost (EffectiveCost) | Amount after contract discounts and allocated reservation fees | Financial reconciliation and overall platform cost. |

For the internal model service, list cost is the reference price and effective cost is 0. Reports label reference prices separately and never sum them with real spend.

Both names follow the [FinOps FOCUS](https://focus.finops.org/) specification, and exported reports use FOCUS column names (`ListCost`, `EffectiveCost`, `BilledCost`, `ConsumedQuantity`, `ConsumedUnit`, `ChargePeriodStart`, and so on) so they plug into existing FinOps tools.

## Part 5: Usage Events

Each model call writes one usage event. Events are append-only and never modified; corrections are made by appending an adjustment event.

```json
{
  "event_id": "ue_01JF...",
  "occurred_at": "2026-12-03T08:15:22.481Z",
  "team_id": "team-dns",
  "user_id": "alice@example.com",
  "agent_id": "dns-diagnosis",
  "agent_version": "1.4.0",
  "session_id": "ses_...",
  "run_id": "run_...",
  "slot": "reasoning",
  "model_alias": "gpt-frontier",
  "model_snapshot": "gpt-frontier-yyyy-mm-dd",
  "endpoint": "openai",
  "rate_card": "gpt-frontier/openai@3",
  "usage": { "input": 2000, "cache_read": 8000, "output": 1000, "reasoning": 0 },
  "conditions": { "input_total_tokens": 10000, "thinking": false, "service_tier": "standard" },
  "tier": null,
  "modifiers_applied": [],
  "original_currency": "USD",
  "list_cost_original_micro": 23400,
  "fx_rate_id": null,
  "list_cost_micro_usd": 23400,
  "usage_source": "provider",
  "latency_ms": 4120
}
```

- When the original currency is CNY, `list_cost_original_micro` is in micro-CNY, `fx_rate_id` points to the `fx_rates` record used for conversion, and `list_cost_micro_usd` is the converted result.
- `usage_source` is `provider` when usage comes from the provider's response, and `estimated` when it is estimated with a tokenizer, for example after an interrupted stream. Monthly reconciliation corrects these events first.
- For streaming calls, the usage in the last event is authoritative (for example OpenAI requires `stream_options.include_usage`, and Anthropic returns it in `message_delta`).

## Part 6: Flows

### Model Call and Metering

```mermaid
sequenceDiagram
    autonumber
    participant W as Agent worker
    participant GW as Model gateway
    participant Q as Quota service
    participant P as Model provider
    participant DB as Usage store

    W->>GW: call_model(run_id, slot=reasoning, messages, max_tokens)
    GW->>GW: Resolve user, team, agent, locked model by run_id
    GW->>Q: Reserve = estimated input × input price + max_tokens × output price
    alt Insufficient budget
        Q-->>GW: Rejected, returns remaining amount
        GW-->>W: QuotaExceeded
    else Reservation succeeds
        Q-->>GW: reservation_id
        GW->>P: Convert to provider format and call
        P-->>GW: Response and raw usage
        GW->>GW: Normalize usage
        GW->>GW: Compute original cost with rate card, tier, modifiers, convert to USD at the day's rate
        GW->>DB: Write usage event
        GW->>Q: Settle the actual amount, release the excess
        GW-->>W: Unified response and the cost of this call
    end
```

### Rate Card Change

```mermaid
sequenceDiagram
    autonumber
    actor Owner as Platform operations
    participant Git as Rate card repository
    participant CI as CI
    actor Rev as Reviewer
    participant GW as Model gateway

    Owner->>Git: Submit a new rate card version with the provider pricing link, effectiveFrom in the future
    Git->>CI: Validate schema, compare old and new cost on fixed samples
    CI-->>Rev: Diff report
    Rev-->>Git: Approve and merge
    Git->>GW: Sync, the new version takes effect after effectiveFrom
    Note over GW: Old versions are kept, past events are recomputed with their original version
```

### Monthly Reconciliation

```mermaid
flowchart LR
    A["Sum this month's list cost per provider<br/>in the bill's currency"] --> C{"Compare with provider bill"}
    B["Provider monthly bill"] --> C
    C -->|"Within threshold"| D["Compute effective cost factor<br/>produce EffectiveCost"]
    C -->|"Beyond threshold"| E["Investigate: estimated events,<br/>rate card effective times, unmetered charges"]
    E --> F["Append adjustment events"] --> D
    D --> G["Publish showback report<br/>USD and CNY"]
```

The internal model service has no bill, so it is not reconciled; its effective cost is simply 0.

## Part 7: Build or Adopt

| Option | Strengths | Gaps |
| --- | --- | --- |
| [LiteLLM Proxy](https://docs.litellm.ai/) | Protocol conversion for over a hundred providers, built-in budgets per key and team | Its built-in price table is not suitable as a billing source; it knows nothing about platform dimensions such as `run_id`, session, or agent version |
| [Envoy AI Gateway](https://aigateway.envoyproxy.io/) | Built on Envoy, a good fit for teams already on Envoy; token-based rate limiting | Billing and quota still have to be built |
| Build the gateway, with official SDKs in the adapters | Full control; few dependencies | Every provider adapter must be maintained in-house |

Recommendation: build the gateway, and implement metering, rate cards, quota, and usage events on the platform. Billing is the platform's primary goal, so its rules must be fully under platform control.

The first providers (OpenAI, DeepSeek, Qwen, and the internal model service) all speak the OpenAI protocol, so the adapters use the official `openai` SDK directly and LiteLLM is not adopted for now:

- One SDK covers all the first providers; most of LiteLLM's code would go unused.
- The model gateway holds every provider key, so fewer dependencies is safer. In 2026, LiteLLM twice had versions on PyPI with credential-stealing code injected (1.82.7 and 1.82.8 in March, 1.107.0 in October).
- When onboarding providers with a substantially different protocol, such as Anthropic, decide then whether to write an adapter on that provider's official SDK or bring in LiteLLM for that adapter only. The upper-layer interface is unaffected.

## Open Questions

- Which models to onboard from each first provider, and whether DeepSeek and Qwen use their China or international sites.
- The highest data classification each provider may process.
- Fair-use limits (RPM, TPM) of the internal model service, and the available deployment names and API versions.
- Whether enterprise discounts exist, and how bills are obtained (API or manual export).
- Whether the FX source must match finance's basis (for example the RMB central parity rate).
