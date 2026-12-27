# How a request moves through Tomato

```mermaid
flowchart LR
  Console[React console] --> Admin[Hono control API]
  Client[OpenAI client] --> Gateway[Hono data plane]
  Admin --> Refund[Refund agent]
  Admin --> Jobs[Eval jobs]
  Refund --> Gateway
  Jobs --> Gateway
  Gateway --> Policy[(Team policy and usage)]
  Gateway --> Guards[Mask and check]
  Guards --> Cache[Team FAQ index]
  Cache --> Router[Policy and breaker]
  Router --> Adapters[Selected transport]
  Gateway -. metadata .-> Queue
  Queue --> Store[(Trace store)]
  Store --> Console
```

These services share a process on the laptop. SQLite WAL stores the control plane, usage ledger, jobs, mock orders and traces in .local/tomato.sqlite. Operator actions require the private 256-bit owner capability exchanged for an expiring, revocable HttpOnly SameSite Strict session. The local console creates the key under .local. The Worker expects a preconfigured TOMATO_OWNER_HASH and fails closed if missing. Admin routes also check host, origin and a custom local header. Team keys cannot administer any workspace. The owner administers all non-judge teams and the shared prompt registry. The evidence view intentionally contains only synthetic records. Never expose the loopback console or accept a key upload on an untrusted host.

## Data model and trade-offs

The [SQLite schema](server/repository.ts) links each key digest to a team. RPM events use that digest. Usage holds reserve tokens and INR per attempt against team limits. Prompt versions have an active flag, and evaluation jobs snapshot the compared versions and cases. Traces use request IDs.

Mock orders hold eligibility and amount. Refunds use the pair of team and order ID as their primary key, so a replay returns the existing reference. This design supports one refund per order per team and excludes partial refunds.

Keeping admission and refunds in SQLite simplifies atomic updates but concentrates writes. Queueing hosted control traces reduces request latency at the cost of delayed dashboard updates. Guest previews keep traces in isolated temporary storage.

## Hot path

1. Parse up to 32 KiB of JSON. Match a bearer key by SHA-256 digest. Only a suffix and digest are stored. Console and job requests use a separate in-process key for each team. A rolling 60-second window applies per key.
2. Validate a text-message subset of the OpenAI contract. Mask PII in nested values, messages and tool inputs. Normalize Unicode and Hindi digits for detection. Evaluate the blocked-topic list before touching the cache or providers. Trace events retain counts by category only.
3. Use the cache only for a single deterministic, public FAQ in an allowed intent. Require the same team, policy generation, mode, request settings and intent. Exclude streams, tools, schemas, detected PII, named users, chaos, fallback answers, numbers and unrecognized words. The encoder uses a quantized 100-dimensional GloVe subset from wink-embeddings-sg-100d. The npm package includes the pretrained corpus for reproducible extraction via npm run vectors. Only a small vocabulary ships in the server. Compute a weighted mean of canonical terms and the original words, then rank candidates by cosine similarity within hard subject and intent boundaries. Require the team's threshold and TTL, and keep at most 500 entries. English policy intents and technical definitions are supported. Negation, order references, unrecognized topics and uncertain context bypass the index. Receipts expose a reason and the best similarity when applicable. No external query embedding request is necessary. See THIRD_PARTY_LICENSE.txt.
4. Prefer a named model, otherwise sort by reference tariff, latency EWMA or provisional quality rank. Groq and Cloudflare have initial latency priors of 100 and 200 ms for sorting only. These are tunable assumptions. The larger Cloudflare model receives the quality preference. Exact model comparisons pin one provider and disable cache. A synthetic chaos failure skips that provider without contaminating its breaker.
5. Synchronously reserve a conservative prompt byte estimate plus output cap against both team budgets before network I/O. Hold it until settlement or failure. Re-read the persisted team for each attempt and settle reported prompt and completion counts. Repairs are billed separately in the trace aggregate. Cache hits have zero additional usage. Atomic SQL transactions govern rate windows, budget holds and idempotent settlement. Node uses BEGIN IMMEDIATE and Durable Objects use transactionSync. RPM and reservations survive reopening a persistent database. Unreported usage on a successful stream retains the conservative hold. Overview shows unsettled totals. Crashes can leave holds requiring manual reconciliation. The cache and breaker reset on restart. Token estimates are conservative heuristics, and ambiguous network failures can still cause a discrepancy. Upstream account caps remain essential.
6. Each provider gets two attempts by default for 429, 5xx and timeout, with exponential delay and jitter. Three consecutive qualifying failures open a 30 s circuit. Only one probe enters half-open. Success resets the breaker. A failed probe extends cooldown. The isolated free smoke entry uses one attempt per provider. The default deadline is 15 s per attempt. Before the first valid chunk a failure can route elsewhere. After a chunk is committed the gateway emits a stream error on failure and never mixes models. Client cancellation and missing usage are separate from a successful completion.
7. Buffered JSON requests validate using an interpreted JSON Schema subset. Unsupported keywords, regex and external references are refused. One malformed answer gets one repair request. A second invalid answer returns 422. Schema validation with tools or streams returns 400 because validation needs the whole answer.
8. Usage settlement is synchronous. Trace persistence is off the response path. Local metadata enters a bounded queue and flushes in one deferred SQLite transaction. Saturation or failed persistence increments the visible drop count. A crash can lose queued records. Keep 10,000 records locally, read the most recent 1,000, then filter for dashboard teams. Team spend on Overview comes from the ledger. Latency and error metrics use the recent trace window.

## Cloudflare rehearsal

The same Hono app and repository run in a local SQLite Durable Object named CONTROL. Its per-instance state serializes admission and settlement between awaits. A TRACE_QUEUE producer uses waitUntil, the queue consumer writes idempotently into TRACES (D1) and updates a bounded local read projection. The local test creates the schema from edge/schema.sql in an ephemeral emulator. The default worker.ts uses local-only host checks and simulation. The wrangler config uses static assets, a dummy database identifier and no remote bindings. The tests use Miniflare directly, without reading account credentials. No hosted D1, Vectorize, Queues, Pages, Workers or AI bindings were provisioned. AI would be the native Workers AI binding if selected later. The live adapter today uses the documented OpenAI REST endpoint.

### Separate release profile

edge/release.ts checks one configured HTTPS origin at ingress and again inside the object. The Studio uses static assets, a strict HttpOnly cookie and isolated SQLite Preview objects. Proof runs get a fresh object. An alarm removes preview storage. Preview receipts flush to the guest database, outside the operator queue. The sandbox Control object provides the owner console, synthetic evaluator, team MCP and admission counters. Evaluator keys expire after an hour. Expired teams are reclaimed on subsequent creation.

The separate lab Control object has no owner UI, evaluator hooks or MCP. An expiring operator capability, provider configuration, fixed allowed inputs and an atomic dispatch journal protect both real REST adapters. Simulation and live traces enter a shared queue and D1 archive. Projection selects the Control object by mode. Public chat explicitly returns X-Tomato-Mode. The integration test replaces all network destinations with local handlers and fake credentials. See [release checklist](RELEASE.md) for limits.

## Reference app and evals

Only the gateway owns the model transport. The refund app sends the promoted prompt and the selected mock order. It accepts exactly one resolve_refund tool call with the selected order ID and no extra arguments. Eligibility and the ₹1,000 cap are checked against the database. A unique team/order row enforces a single mock refund even under concurrent retries. The summary call receives only decision facts and no tools. The app checks its reply against approved wording and renders the amount, currency and reason from the ledger. A model-generated monetary sentence is never displayed as an authoritative refund. A summary error never rolls back the recorded decision. The synthetic console has no real payments.

Comparison jobs snapshot the dataset and two immutable prompt versions, use literal {{case}} substitution, and run each case against both pinned models. Results include exact normalized label accuracy, errors, mean latency, INR reference cost and trace IDs. The active prompt changes atomically with one SQL update. The simulated classifier uses deterministic rules. Real comparisons pin each model with no cache or cross-model fallback. The batch CLI and optional live console use the same gateway and eval runner. Jobs interrupted by restart are marked interrupted for explicit rerun.

## At ten times the traffic

Provider quotas and queue backlog deserve monitoring first. A single coordination object, sync SQLite writes, repeated dashboard polling and the bounded index limit throughput. Before a public launch, measure actual Worker CPU and free quota, partition coordinators by team, share per-provider health, make jobs durable, reconcile unknown usage with provider records, move queries to indexed D1 rollups, and validate public authentication and secure cookie behavior on the chosen host. Never route untrusted evaluator traffic into the local credential harness.

## Independent replay evidence

The normal loopback profile mounts POST /api/demo/proof through installDemo. It accepts an empty body and the local console header. Two concurrent checks are allowed. No user input, owner store, provider credentials or live transport enters this path. The Node judge profile, live lab and default Worker omit it. The separate release profile uses the same scenario inside a fresh SQLite Preview object. A new in-memory database is created for each browser check. The CLI uses a new file under .local and opens it again before replay.

The scenario calls the existing refund agent twice with a synthetic contact and injected failure in simulation mode. Both the tool call and the text-only summary go through Gateway.handle. The gateway passes a request identifier to the in-process transport separately from the provider payload. At this boundary the scenario rejects a leaked contact, captures the masked request or summary facts, and records the simulated response usage. The verifier joins those observations to the persisted traces and both agent results. Only the disposable database installs SQL triggers observing INSERT, UPDATE and DELETE on refunds. The verifier requires a single committed insert, matching first and replay snapshots, and no modifications. The CLI independently reads the tables after closure. This tests mock order accounting, with no payment processor involved. It does not authenticate historical provider origin or measure hosted concurrency.
