# Tomato AI Platform

**[Open Request Studio](https://tomato-gateway.satyamvatsa810.workers.dev/)** · [Run locally](#run-locally) · [Inspect a refund](#prove-a-refund) · [Read the results](#what-we-measured) · [Interview refresher](#interview-refresher)

## What is Tomato AI?

Tomato AI is an OpenAI-compatible gateway that gives product teams one place to control model access, protect customer data and explain what happened on each request.

**The problem.** In the assignment, 40 teams integrate directly with five providers. One outage takes support offline for three hours. Bills are unpredictable, customer phone numbers reach logs, and nobody knows which prompt is live.

**The design.** Teams keep their chat API. Tomato applies policy before a model sees the request, switches routes when a provider fails and records the result in a **Request Receipt**. V1 connects Groq and Cloudflare Workers AI. The refund agent shows where model authority ends. A model may request a refund check, but application code decides eligibility and the ledger prevents a second payout.

![Public Request Studio showing a synthetic email masked, Groq offline, a recovered Cloudflare response and zero actual outlay.](tomato-studio.png)

*Captured in an anonymous demo workspace. Both providers are simulated. [Recorded real-model results](#recorded-provider-traffic) are reported separately.*

![A simulated request masks an email, skips Groq after an injected failure and succeeds on Cloudflare. The receipt shows both attempts.](tomato-route.svg)

## Try it in three minutes

The public app uses synthetic orders and simulated models. It runs real gateway, policy and storage code. No account or provider key is needed. Use synthetic inputs only.

| In Studio | Try this | What to look for |
| --- | --- | --- |
| **Request studio** | Send the initial request. Then try Hindi PII and Hinglish PII. | One email masked, injected Groq failure, Cloudflare recovery and a trace ID. The language examples each mask a phone. |
| **Request studio → View evidence** | Select **Run refund check** and download the JSON. | Four linked gateway calls across the first resolution and its replay. The recorded provider runs are a separate view. |
| **Refund agent** | Resolve `TM-1042` twice, then `TM-1058`. | A ₹649 approval, the original reference on replay, then a decline outside the refund window. |
| **Prompts & evals** | Choose **Try demo controls**. Edit a prompt, keep `{{case}}`, **Save version**, select baseline and candidate, then **Run comparison**. | Inspect each answer and trace. **Promote** changes the active guidance for the next refund in this workspace. |
| **Teams & keys** | Save a routing policy or a blocked topic. Send a matching request in Studio. | The receipt reflects the new policy. Key issuance and revocation stay owner-only. |
| **Overview** and **Traces** | Send 12 simulated requests and open an individual trace. | Compare assigned traffic with the provider that actually replied. |

A temporary workspace lasts **30 minutes**. It allows ten prompt versions including seeds and three comparisons of up to four cases each. Open a separate browser profile to see an independent workspace. Tabs sharing the same cookie share changes.

## How the system fits together

![Gateway request flow through guardrails, cache, routing and usage settlement to the response, with separate agent tools, trace storage and read-only MCP.](tomato-architecture.svg)

Read across the top row and back along the middle. A cache hit skips the model. The lower row separates the optional refund action from the trace pipeline and the read-only metrics interface.

TypeScript runs on both targets. React, Vite and Tailwind build the UI. Hono handles HTTP, Zod validates input, and SQLite holds transactional state. The same gateway takes a store and transport as dependencies. Switching to a controlled upstream exercises routing and accounting without spending provider quota.

| Boundary | Local Node | Hosted Cloudflare Worker |
| --- | --- | --- |
| Entry | Loopback HTTP serves the built UI and API. | Static assets, configured HTTPS host, origin checks and content security policy. |
| Control plane | SQLite in WAL mode for normal use. The judge process has an in-memory database. | A SQLite-backed `CONTROL` Durable Object coordinates admission, team state, usage holds, jobs and the ledger. Evaluator teams have separate scopes. |
| Guest demo | Synthetic preview and proof routes. | Each guest gets a `PREVIEW` Durable Object with its own SQLite state, expiry alarm and up to 100 recent traces. A proof uses a fresh isolated object. |
| Traces | Deferred local writes. | Control requests schedule `TRACE_QUEUE` delivery with `waitUntil`. The consumer inserts into D1 `TRACES` idempotently and updates the recent trace projection. Guest traces stay inside their preview. |

**Where the hot path ends.** Admission, budget reservation and settlement belong with the request. A refund write must commit before the agent describes it. Trace delivery can finish later. The dashboard can lag, and failed enqueues can leave gaps. Usage enforcement reads authoritative state independently of trace delivery.

**Where this design would strain.** A single control object simplifies consistent limits and ledger updates. At higher throughput, watch object contention, queue backlog and trace freshness. Partition by team before scaling the control writer. Background comparisons use bounded application jobs and can be interrupted by a process restart.

## Anatomy of a request

1. **Authenticate and admit.** Resolve the team from the bearer key. Per-key RPM admission happens before cache lookup. A rejected request returns `429` with a reason. RPM responses include `Retry-After`.
2. **Protect the input.** Validate text messages and function schemas. Mask recognized phone, email, Aadhaar and PAN patterns before dispatch. Receipts record redaction counts. Blocked topics in messages or tools return `403` before reuse. Hindi and Hinglish support includes labeled digit-by-digit sequences. Names, arbitrary speech and every possible identifier are outside this pattern matcher.
3. **Check for safe reuse.** Try **Cache test** followed by **Paraphrase**. A constrained FAQ vocabulary and intent gate precede cosine similarity over local 100-dimensional word vectors. Team, policy epoch, request options, encoder, threshold and TTL constrain reuse. Personal context, negations, order details, tools, streams, redactions and experiments can force a bypass. A hit returns zero new tokens. The receipt explains the decision. Hit rate uses eligible lookups.
4. **Choose a route.** An exact provider alias or catalog model selects a preferred route. Unknown names, including `auto`, follow team policy. Cheapest compares a fixed input/output rate mix, fastest uses smoothed latency, and quality uses a configured ranking. The ranking is a routing preference, independent of eval results.
5. **Reserve before dispatch.** Check the team's token and reference-INR ceilings against an input bound and the requested output maximum (default 256). Reserve per attempt. Settle against returned token counts, including streamed usage. Missing final usage leaves a conservative hold and an unknown marker. Tight budgets may reject a request before any tokens are generated.
6. **Recover before emitting text.** The default gateway allows two attempts per route with a 15-second attempt timeout, exponential backoff and jitter on transient failures. A 429, server failure or timeout can lead to fallback. Three counted failures open the circuit for 30 seconds. After cooldown one probe may proceed. Success resets it, failure reopens it. Circuit state is local to the gateway instance. Once streaming begins, an interruption is recorded without splicing in another answer.
7. **Return and trace.** Buffered JSON Schema requests support a bounded subset, one repair attempt and `422` on repeated invalid output. Schema mode requires buffered text without tools. The receipt ties attempts, fallback, cache, timing, redactions, tokens and reference cost to a request ID. Overview aggregates recent traces by team with p50, p95, error rate and spend.

## Prove a refund

The model can request **`resolve_refund`** through chat function calling. The application accepts exactly one call with only the matching `order_id`. The model cannot pick the amount, authorize a different order or write SQL.

1. The agent reads the active prompt and requests a tool call through the gateway.
2. Application code checks the mock order's eligibility and requires an amount above zero and at most ₹1,000. A unique team/order key and `INSERT OR IGNORE` make replay return the original ledger reference.
3. A second, tool-free gateway call summarizes the recorded decision. The app controls the INR amount and approved wording. A summary failure cannot undo a committed refund.

From a local checkout, run either check after installation.

```powershell
npm.cmd run proof -- "path/to/downloaded-proof.json"
npm.cmd run proof
```

The first command checks the export's internal consistency. Change the replay reference in a copy and it should fail. The second creates a fresh database, closes and reopens it between resolutions and inspects it read-only. Expect **one insert, no update or delete, four traces, zero outstanding holds and ₹0 additional refund on replay**. The verifier checks IDs, route attempts, masking, usage and ledger history independently of the decision code. A consistent export alone cannot authenticate its origin.

Inspect the generated proof database directly with these queries.

```sql
SELECT action, team, order_id, reference FROM refund_writes ORDER BY rowid;
SELECT team, order_id, reference, amount FROM refunds JOIN orders ON order_id = id;
SELECT id, json_extract(data,'$.provider'), json_extract(data,'$.attempts') FROM traces ORDER BY rowid;
SELECT COUNT(*) FROM holds;
```

## Run locally

Use Git, Node.js **24.12+** and npm. The commands below use Windows PowerShell. On macOS or Linux use `npm` in place of `npm.cmd`. Install Chrome for the browser checks, or set `$env:BROWSER_CHANNEL='msedge'` if using Edge on Windows.

```powershell
git clone https://github.com/Satyam810/tomato-ai-platform.git
Set-Location tomato-ai-platform
npm.cmd ci
npm.cmd run dev
```

Open `http://127.0.0.1:8787`. The dev command type-checks, builds production assets and starts the loopback server. Use `npm.cmd start` to restart the built app and Ctrl+C to stop it. The default profile requires no provider account. Keep local state private.

### Exercise the evaluator contract

Run `npm.cmd run judge` in a separate terminal. This enables the isolated synthetic profile on port 8789. In another PowerShell window run the following example. It keeps the team key in memory.

```powershell
$base = 'http://127.0.0.1:8789'
Invoke-RestMethod "$base/api/eval/providers"
$team = Invoke-RestMethod "$base/api/eval/team" -Method Post -ContentType application/json -Body '{"rpm":30,"budget_inr":2,"blocked_topics":["phishing"]}'
$headers = @{ Authorization = "Bearer $($team.api_key)"; 'X-Tomato-Chaos' = 'fail-provider=groq' }
$payload = '{"model":"auto","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"What is your refund policy?"}]}'
Invoke-RestMethod "$base/v1/chat/completions" -Method Post -Headers $headers -ContentType application/json -Body $payload
```

| Endpoint | Contract |
| --- | --- |
| `GET /api/eval/providers` | Returns `{"providers":["groq","cloudflare"]}`. These are the accepted chaos names. |
| `POST /api/eval/team` | Empty body or optional `rpm`, `budget_inr` and `blocked_topics`. Returns `api_key`. |
| `POST /v1/chat/completions` | `Authorization: Bearer <team key>`. Supports text chat, function tools, buffered JSON and SSE. Use `stream_options.include_usage` for streamed usage before `[DONE]`. |
| `POST /mcp` | Separate read-only interface requiring an ordinary team key. |

Successful chat responses expose `X-Request-Id`, `X-Tomato-Provider` and `X-Tomato-Cache`. Inspect the trace for the skipped provider. The ordinary local profile leaves evaluator hooks off. The isolated profile enables `TOMATO_EVAL=1` and `TOMATO_TEST=1`. The chaos header applies to evaluator traffic. Never send a provider credential as a team key.

### Access and limits

- **Guests** can edit synthetic prompts and settings in their temporary workspace. The hosted boundary strips incoming authorization and cookies before passing the request into the selected preview. Guests cannot issue keys or select another team.
- **Owners** authenticate separately with a private owner file. The hosted service checks a configured SHA-256 digest and issues a one-hour HttpOnly, SameSite Strict session over HTTPS. **Lock** revokes it. Only the owner creates teams and issues or revokes team keys. Copy a new key once. The store keeps a digest and hint.
- **Evaluators** receive isolated synthetic teams. The sandbox caps teams at 100, RPM at 120 and reference budget at ₹25. Hosted limits include 24 team creations per minute, 1,200 gateway attempts per day and 60 MCP requests per minute.
- **Shared demo limits** allow 250 new preview or proof objects and 850 weighted operations per day. A comparison counts as 16, an experiment as 12, a proof as four and a refund as two. A shared limit can be reached before a workspace limit.

### Model tools and MCP

Chat clients supply function definitions and execute the returned tool calls themselves. The refund app implements `resolve_refund` internally. It is never exposed through MCP.

The MCP server implements stateless Streamable HTTP with JSON-RPC 2.0. It supports `initialize`, `ping`, `tools/list` and `tools/call`. Notifications return 202. The only tool is **`team_metrics`**. Use `{}` or `{"window":"recent"}` for up to 1,000 recent team traces, or `{"window":"yesterday_ist"}` for the preceding Indian calendar day within retained data. Results include sample counts, latency, errors, cache hits and reference cost. The key fixes team scope. Team overrides, writes, revoked keys and evaluator keys are rejected.

Run `npm.cmd run test:mcp` for an external SDK client against a separate server process. To connect your own client, stop the local server, set `$env:TOMATO_MCP='1'` and run `npm.cmd start`. Configure `http://127.0.0.1:8787/mcp` and supply the ordinary team bearer key through the client's secure settings.

## Changing a prompt or route

**Prompt registry.** Saving creates a version. A comparison snapshots two versions and the labeled cases, substitutes `{{case}}` and dispatches each combination to both pinned models through the gateway. Cache and fallback are disabled for comparison. The runner scores exact labels after trimming and case folding. Check errors, latency, tokens and reference cost beside each answer. Promotion updates the active version without a deploy. The public simulator uses fixed classification rules, so arbitrary edits may have no effect.

**A/B routing.** Start a 50/50 experiment in the owner Overview. Opt in with `model: "auto"` and a stable random UUID v4 in `X-Tomato-Subject`. Hashing the team, experiment ID and subject keeps the assignment stable. The subject stays out of provider payloads and traces. A prefers Groq, B prefers Cloudflare. Each request has one primary, bypasses cache and retains normal fallback. Pinned, evaluator, chaos and missing-subject traffic are excluded. Saving policy stops the experiment.

Read `X-Tomato-Variant` and `X-Tomato-Experiment` alongside the actual provider. A recovered B request still counts under B. Online metrics separate modes and include repeated requests, primary successes, recoveries and failures. Twelve simulated requests illustrate attribution. They cannot establish a quality winner.

## What we measured

### Recorded provider traffic

[29 archived gateway records](evidence/providers.json) cover synthetic inputs sent to real models. Twenty-four are the same four development cases across three prompts and two models. The other five cover a forced Groq skip with a real Cloudflare reply and four Cloudflare tool/summary calls across a refund and replay. The outage and refund were separate experiments.

| Exact labels correct | Groq · `openai/gpt-oss-20b` | Workers AI · `@cf/meta/llama-3.3-70b-instruct-fp8-fast` |
| --- | ---: | ---: |
| v1 | 3/4 | 4/4 |
| v2 | 1/4 | 0/4 |
| v3 candidate | 4/4 | 4/4 |

We wrote v3 after seeing the earlier failures. These are development results. No version was automatically promoted. **The replay exposed a real defect.** Both summaries returned HTTP 200 and the ledger contained one ₹649 refund, but the second summary used dollars. The controlled INR rendering passed local checks. A fresh real-provider retest remains outstanding.

### Reproduce the offline checks

Run `npm.cmd run verify` from the project root. It builds, runs the Node tests, proof, holdout, cache, reliability, MCP, Worker emulation, browser checks and benchmark. It does not load provider credentials or call live models. The latest local verification passed **30/30 Node tests**. Use these commands to isolate a result.

| Command after `npm.cmd run` | Scope and observed evidence |
| --- | --- |
| `holdout` | [H1](evidence/HOLDOUT.md) freezes 24 multilingual and ambiguous cases × v1/v3 × two simulated routes. Across 96 calls the shared fixture scored 10/24 per route on v1, missed all 12 review cases and produced invalid text on all v3 cases. Live H1 was skipped because the required quota could not be verified. |
| `cache:safety` | [44 labeled pairs](evidence/cache-pairs.json). 14/16 safe paraphrases reused an answer, 0/28 unsafe pairs did. Includes negation, tenant changes, policy changes and expiry. A small hand-authored set cannot establish universal safety. |
| `reliability` | 12 controlled HTTP scenarios and 54 receipts covering failures, limits and guardrails. Allow the full 30-second breaker cooldown. |
| `test:mcp` | Official SDK client exercises discovery, scoped reads and refusals. |
| `test:edge` and `test:hosted` | Local workerd/Miniflare, SQLite Durable Objects, Queues, D1 and hosted routing with provider hosts intercepted. |
| `test:ui` | Headless browser against the built app. Run `npm.cmd run build` first when testing UI or Worker profiles separately. |
| `bench` | 50 simultaneous HTTP streams against a controlled upstream. See below. |

The Node suite also covers Hindi and Hinglish masking with seven positive and six benign cases. See [quality evidence](evidence/QUALITY.md) for pair numbers, output files and scoring caveats.

**Public smoke checks** used independent desktop and mobile-width browser sessions. Guest settings changed routing, comparison produced 16 traces, promotion stayed scoped and anonymous admin access was denied. Separate hosted checks exercised synthetic SSE, tool responses, 429s and masked trace delivery through Queues to D1. These checks used the public HTTPS entry point with simulated models.

### 50 concurrent streams

Windows, Node v24.20.0, in-memory SQLite, ten warm-ups and 50 simultaneous loopback streams. Peak waiting reached 50. All 50 returned HTTP 200, usage and `[DONE]` in the latest run.

| Elapsed milliseconds | p50 | p95 | Max |
| --- | ---: | ---: | ---: |
| Latest gateway overhead | 0.94 | 1.53 | 1.99 |
| Latest end-to-end client | 215.92 | 223.00 | 223.02 |
| Earlier gateway overhead | 4.99 | 6.70 | 7.64 |
| Earlier end-to-end client | 932.64 | 960.01 | 960.97 |

[The benchmark](tests/bench.ts) measures HTTP handler entry through stream completion minus upstream acquisition and reader waits. It includes parsing, routing, SSE transformation and settlement. Socket setup, downstream drain and deferred trace writes are excluded. Reader waits can include scheduling. Both controlled runs met the 50 ms p95 overhead target. The difference between runs does not establish a speedup. Hosted load and real-provider concurrency remain unmeasured.

## Cost model and optional operator setup

Receipts use **reference INR** at a fixed ₹85/USD. Per million input/output tokens the catalog uses $0.17/$0.36 for Groq and $0.293/$2.253 for Workers AI. The archived calls total about ₹0.127 in reference cost. ₹0 outlay denotes simulation or confirmed free operation. These figures are estimates independent of an invoice.

The public workspace has no live model controls. For a separately authorized local operator run, check current free-only status, model availability and sufficient unused quota first. See [Groq models](https://console.groq.com/docs/models), [Groq limits](https://console.groq.com/docs/rate-limits), [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) and [REST setup](https://developers.cloudflare.com/workers-ai/get-started/rest-api/). Skip live testing if any allowance is uncertain.

1. Confirm `git check-ignore -v .dev.vars` shows an ignore rule and `git ls-files -- .dev.vars` prints nothing. Only create the file from the example if absent. Set `GROQ_API_KEY`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` privately. Scope access to the intended account and Workers AI. Keep credentials out of frontend variables.
2. Only after authorization and quota checks, use `npm.cmd run lab -- <batch-name> --confirmed-free` with a unique 5–36 character lowercase alphanumeric or hyphenated name. Port 8788 serves a separate database and restricted synthetic presets. A full comparison needs eight calls per provider.
3. The journal reserves calls before dispatch, up to eight Groq and ten Cloudflare requests per batch. A failed or uncertain dispatch blocks that provider. Missing or insufficient Groq quota headers stop further calls. Cloudflare does not supply a remaining-neuron balance here. Reopening a batch preserves its journal. A new name creates a separate cap. Never run concurrent batches or rely on this as an account-wide limit.

## Interview refresher

| Concept | Where and how Tomato uses it | Why it matters |
| --- | --- | --- |
| PII masking | The gateway replaces recognized identifiers before dispatch and records counts. | Support can inspect a receipt without seeing the original phone number. |
| Rate limits and budgets | Admission counts requests per key. A team hold reserves tokens and INR before each attempt. | Bursts and cumulative spend need different limits. |
| Semantic cache | The gateway checks team, intent, policy and expiry before comparing vectors. | A close paraphrase can reuse an answer. A changed policy invalidates it. |
| Retries and fallback | Backoff gives a transient failure time to clear. Another provider can take over before streaming starts. | The client receives one coherent answer. |
| Circuit breaker | After three counted failures the gateway skips a route for 30 seconds, then permits one probe. | Other requests avoid repeated timeouts during an outage. |
| SSE | Server-sent events deliver chat chunks and optional final usage over HTTP. | The client can display text as it arrives and account for tokens at the end. |
| Tool calling | The agent checks the model’s `resolve_refund` arguments against the requested order. | A generated action still needs application authorization. |
| Idempotency | A unique team/order ledger entry returns the existing reference on replay. | Retrying after a lost response cannot issue another refund. |
| Async traces | The hosted control path schedules queue delivery to D1 after capturing request facts. | A slow trace store can delay the dashboard without delaying the reply. |
| MCP | Model Context Protocol exposes `team_metrics` to an external client using the caller’s team key. | An assistant can inspect its team's metrics without refund permissions. |
| Evals | Background jobs compare frozen prompts and labeled cases on pinned routes. | A fallback or cache hit would obscure which model produced the answer. |
| A/B routing | A stable subject hash selects an arm. Recovered requests stay attributed to that arm. | Operators can see when fallback hides a weak primary route. |

## Source guide

| Start here | Responsibility |
| --- | --- |
| [Studio](web/main.tsx) · [Refund proof](web/RefundProof.tsx) | Screens, receipts, workspace selection and replay |
| [API](server/api.ts) · [Sessions](server/session.ts) · [Preview](server/preview.ts) | Authorization, evaluator hooks and guest capabilities |
| [Gateway](server/gateway.ts) · [Guards](server/guard.ts) · [Providers](server/providers.ts) | Admission, cache, schema checks, transport and SSE |
| [Applications](server/apps.ts) · [Experiments](server/experiment.ts) · [MCP](server/mcp.ts) | Agent, eval runner, traffic assignment and metrics |
| [Store](server/store.ts) · [Repository](server/repository.ts) · [Verifier](server/check.ts) | Persistence, accounting and independent consistency checks |
| [Node entry](server/main.ts) · [Worker entry](edge/release.ts) · [D1 schema](edge/schema.sql) | Runtime wiring, queue delivery and trace storage |
| [Tests](tests) · [Evidence](evidence) | Reproducible checks, frozen inputs and archived observations |

After building in a clean checkout, `npm.cmd run release:check` runs the local release gate. The [release guide](RELEASE.md) explains the explicit hostname and storage bindings. [Architecture](ARCHITECTURE.md), [decisions](DECISIONS.md), [test notes](TEST_RESULTS.md), [project status](PROJECT_STATUS.md) and [walkthrough](WALKTHROUGH.md) record earlier checkpoints. Their release status may predate the public demo.

The local vector subset uses `wink-embeddings-sg-100d`. See the [third-party MIT notice](THIRD_PARTY_LICENSE.txt) for attribution.
