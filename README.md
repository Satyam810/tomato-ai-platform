# Tomato AI Platform · V1

Send a synthetic request, break its primary route and inspect the resulting receipt. Follow the same request path through a mock refund, prompt comparison and team controls.

**[Open the public demo](https://tomato-gateway.satyamvatsa810.workers.dev/)** and select **Prompts & evals → Try demo controls**. Edit a prompt as a new version, retain `{{case}}`, save it and compare it with a baseline. Promote the candidate in your temporary workspace. Under **Teams & keys**, save a routing or budget change and test it in Request studio. The workspace lasts 30 minutes and supports three comparisons of up to four synthetic cases each. The simulated models use fixed rules. Owner authentication protects key management.

Open [local Studio](http://127.0.0.1:8787) and choose **View evidence**. Choose **Run refund check** for a new local simulation, or inspect the recorded results of 29 actual gateway requests. This view uses [recorded synthetic evidence](evidence/providers.json) and spends no provider quota. The separate operator workspace starts in simulation.

| Prompt | Groq GPT-OSS 20B | Cloudflare Llama 3.3 70B |
| --- | ---: | ---: |
| v1 | 3/4 | 4/4 |
| v2 | 1/4 | 0/4 |
| v3 candidate | 4/4 | 4/4 |

Each cell used the same four synthetic cases. We scored exact labels after trimming and case folding. We developed v3 after observing v1/v2 failures. These results are a small regression check, with no held-out accuracy estimate. No version was automatically promoted. See [case outcomes and limitations](TEST_RESULTS.md).

The first real refund and its replay used the same mock order and resulted in one ₹649 entry. Both model summaries returned HTTP 200. The second used dollars. The current implementation renders the INR ledger decision with a controlled sentence and flags deviations from approved wording. The updated guard was tested locally. The forced outage recorded in the UI skipped Groq deliberately and used a real Cloudflare reply.

## Start on Windows

Node 24.12+ and npm are required. Dependencies are already installed on the build laptop. From a fresh checkout run `npm.cmd ci` first.

```powershell
Set-Location D:\Project\Tomato
npm.cmd run dev
```

Open [Tomato on this laptop](http://127.0.0.1:8787). The dev command builds production assets and serves them alongside the API. To restart a built copy, run `npm.cmd start`. Stop with Ctrl+C. The server listens on loopback. No provider account is needed for the offline console.

## Verify a refund in two minutes

No login, provider credentials or network access beyond localhost required. The default Studio is a temporary simulation. **View evidence → Run refund check** starts a separate, fixed scenario. Follow TM-1042 through the two tool requests and two summary requests. Inspect all four receipts. Both tool inputs should show `[EMAIL]` at the simulated adapter, all four requests should recover from the injected Groq outage via simulated Cloudflare, and the two ₹649 decisions must share one reference. Only the first decision inserts a row. Replay adds ₹0.

Choose **Download JSON** and check the file from the project directory. Replace the sample path with your download location. Run the second command to reproduce from scratch without a browser or running server.

```powershell
npm.cmd run proof -- "D:\path\to\tomato-xxxxxxxx.json"
npm.cmd run proof
```

The first command checks the exported observations, IDs, trace order, decisions, write history, tokens and reference charges. Edit a **copy** to change the replay reference or remove a route attempt, and the command should exit unsuccessfully. The second uses a fresh SQLite file, closes and reopens it between attempts, then verifies four stored traces and settled usage directly through a read-only connection. IDs change each run. The run ID is the first tool trace ID. Inspect `run.sqlite` inside the printed, Git-ignored `.local/proof-*` directory with these queries.

```sql
SELECT action, team, order_id, reference FROM refund_writes ORDER BY rowid;
SELECT team, order_id, reference, amount FROM refunds JOIN orders ON order_id = id;
SELECT id, json_extract(data,'$.provider'), json_extract(data,'$.attempts') FROM traces ORDER BY rowid;
SELECT COUNT(*) FROM holds;
```

Expect one INSERT, one matching ₹649 row, four paired attempts and zero holds. Amount comes from the mock order. [The verifier](server/check.ts) has no runtime dependency on gateway or refund logic. A consistent export alone cannot authenticate its origin. Both commands separately cross-check [29 earlier real-provider records](evidence/providers.json), including the original replay currency error. The historic outage and refund were separate experiments. No command here repeats those requests.

**Owner login** uses a randomly generated local file. Select `D:\Project\Tomato\.local\owner.key` on the loopback page using **Choose owner file**. Do not share this file or use .dev.vars here. The server issues a one-hour HttpOnly session. Lock revokes it. Restart invalidates all sessions. The recorded evidence view requires no login.

- **Request studio** · Send the initial example for PII masking and fallback. Select Cache test and then Paraphrase to inspect cosine similarity. Compare an order-specific question and a negated one.
- **Refund agent** · Resolve TM-1042 twice, then TM-1058. Inspect both tool and summary receipts.
- **Overview and Traces** · Review recent per-team metrics, error responses, reference spend and trace IDs. The local ledger persists under .local/.
- **Prompts & evals** · Compare v1 and v2, inspect the four model/version cells, then promote a version without deploying.
- **Teams & keys** · Create a team, copy the one-time key and select the team in the workspace menu. Change budgets, blocked topics, routing and cache policy. Keys can be revoked.

## API

Use `POST /v1/chat/completions` with `Authorization: Bearer <team key>`. Never use a provider credential here. Supported inputs include text chat messages, function tools, SSE, optional streaming usage, deterministic temperature by default and a bounded JSON Schema subset for buffered text. Unknown models including auto route by policy. Known aliases are groq and cloudflare. Read X-Request-Id, X-Tomato-Provider and X-Tomato-Cache on successful responses. A policy rejection returns 403. Rate and budget errors return 429 with an explanatory error code. Admission reserves the requested maximum completion, so set max_tokens explicitly for tight budgets.

### Isolated evaluator

Run the loopback judge profile in a separate terminal. It uses a fresh in-memory store and simulated providers, with no persistent owner credential or outbound model transport.

```powershell
npm.cmd run judge
```

From another PowerShell window, this example keeps the issued key in memory.

```powershell
$base = 'http://127.0.0.1:8789'
Invoke-RestMethod "$base/api/eval/providers"
$team = Invoke-RestMethod "$base/api/eval/team" -Method Post -ContentType application/json -Body '{"rpm":30,"budget_inr":2,"blocked_topics":["phishing"]}'
$headers = @{ Authorization = "Bearer $($team.api_key)"; 'X-Tomato-Chaos' = 'fail-provider=groq' }
$payload = '{"model":"auto","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"What is your refund policy?"}]}'
Invoke-RestMethod "$base/v1/chat/completions" -Method Post -Headers $headers -ContentType application/json -Body $payload
```

GET /api/eval/providers returns both accepted names. POST /api/eval/team accepts an empty body or the optional fields above and returns api_key. The sandbox caps creation at 100 teams and clamps RPM to 120 and reference budget to ₹25. Chaos headers work for sandbox keys when hooks are enabled. Sandbox teams are separate from console teams. The ordinary loopback console leaves the hooks disabled. The judge command turns them on in the isolated profile. The equivalent Node flags are TOMATO_EVAL=1 and TOMATO_TEST=1.

### Bonus verification

- **A/B routing** · Overview → Send 12 simulated requests. Inspect the two assignment rows and individual traces. In an owner workspace, start a 50/50 test under Overview. API clients opt in with model `auto` and a stable opaque UUID v4 in `X-Tomato-Subject`. Use a random identifier unrelated to PII. The gateway hashes the team, experiment ID and subject, forwards no subject to the model and stores no subject in its trace. A prefers Groq and B prefers Cloudflare. Each request has one primary. Normal retries, fallback, limits and metering still apply. Responses identify `X-Tomato-Variant`, `X-Tomato-Experiment` and the actual `X-Tomato-Provider`. Explicit models, missing subjects, evaluator keys, eval and chaos traffic are excluded. Cache is bypassed for assigned requests. A policy save stops the experiment. Starting again creates a fresh run.
- **Online metrics** · Counts reflect observed assigned requests in recent retained traces, including recovered and failed requests. The denominator includes repeated subjects. The short sample is illustrative. It does not measure quality or establish a winner. A recovered B request stays under B. Simulation and provider traffic are separated.
- **MCP** · Run `npm.cmd run test:mcp` for the official SDK against a separate process. To use the normal local server with MCP, set `$env:TOMATO_MCP='1'` in the starting shell before `npm.cmd start`. Use Streamable HTTP at `http://127.0.0.1:8787/mcp` with an ordinary team bearer key entered through the client's secure configuration. The only tool, `team_metrics`, accepts `{}` or `{"window":"yesterday_ist"}`. It returns own-team aggregates from retained traces only. Other teams, writes and judge keys are excluded.
- **Hindi privacy** · Try Hindi PII and Hinglish PII on the default simulation. Each should show one phone removed. The dictated-number matcher requires a label such as mobile, phone or Aadhaar and a complete digit-by-digit run. It does not cover arbitrary spoken numbers or names.

**Hosted rehearsal.** Run `npm.cmd run build`, `npm.cmd run test:hosted` and `npm.cmd run release:check`. The release Worker serves Studio guests, evaluator API and scoped MCP. Public traffic uses simulation. Only the separately authorized operator path can reach live models. Rehearsal intercepts both provider hosts inside Miniflare. Read [the release gate](RELEASE.md) before sharing any link.

## Verification

```powershell
npm.cmd run verify
```

Runs TypeScript, production build, Node tests, local workerd integration, headless Chrome against the built app and the benchmark. Chrome must be present. Set BROWSER_CHANNEL to msedge for Edge if necessary. This command never loads .dev.vars or calls a live model. The Workers test uses local Miniflare, a SQLite-backed Durable Object, Queues and D1. The default config is loopback-only. A separate release template needs an explicit HTTPS hostname and D1 ID. The hosted rehearsal requires Chrome.

### Challenge the result offline

All three commands are part of verify. See [the measured results, pair numbers and caveats](evidence/QUALITY.md). The holdout is entirely separate from the older provider evidence. The HTTP checks run the real application router on temporary local ports with controlled upstreams.

| Command | Inspect | Expected evidence |
| --- | --- | --- |
| `npm.cmd run holdout` | .local/holdout.json | 24 new examples × two frozen prompts × two simulated routes. No live H1 score. |
| `npm.cmd run cache:safety` | .local/cache-safety.json | 44 labeled pairs, including 28 cases where reuse is unsafe. |
| `npm.cmd run reliability` | .local/reliability.json | 54 HTTP receipts across 12 scenarios. Allow the full 30-second breaker cooldown. |

### 50 concurrent streams

Measured on this Windows laptop with Node v24.20.0, in-memory SQLite and controlled in-process upstream, 10 warm-ups followed by 50 simultaneous loopback HTTP streams. Peak waiting 50. All 50 returned HTTP 200 with usage and [DONE]. Reproduce with `npm.cmd run bench`.

| Milliseconds | p50 | p95 | max |
| --- | ---: | ---: | ---: |
| Gateway overhead | 4.99 | 6.70 | 7.64 |
| End-to-end client | 932.64 | 960.01 | 960.97 |

Overhead is measured from HTTP handler entry through gateway stream completion minus elapsed provider acquisition and stream-reader waits. It includes parsing, route selection, SSE transformation and usage settlement. It excludes socket setup, downstream drain and deferred trace writes. Reader waits can include scheduling time. The p95 target was met in this controlled run. **Real-provider concurrency and hosted latency are untested** because the free smoke budget does not authorize 50-way live traffic.

## Private provider setup

Only explicitly invoked real-provider commands load .dev.vars. The default console and Workers tests do not load it. Keep the file outside Git and never put provider values in frontend variables. Copy .dev.vars.example only if .dev.vars does not already exist. Fill in GROQ_API_KEY, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN privately. Use a token scoped to the intended account with Workers AI Read and Edit. Confirm the Free plans, current usage, model availability and a fresh authorized request allowance before another live run. No billing changes.

```powershell
git check-ignore -v .dev.vars
git ls-files -- .dev.vars
```

The first command must show the ignore rule. The second must return nothing.

### Optional bounded operator profile

After confirming free-only status, available quota and authorization for another batch, the invocation is `npm.cmd run lab -- <batch-name> --confirmed-free`. Replace the placeholder with a unique lowercase alphanumeric or hyphenated name of 5–36 characters. This is a separate loopback listener on 8788 by default. It uses its own database and the same owner file. The live console limits inputs to synthetic presets, mock orders and fixed eval cases. Live HTTP chat accepts text presets only. The full evaluator contract runs in the isolated synthetic profile. A live comparison needs eight calls on each provider, so reserve a fresh batch for that task.

The app reserves each call before dispatch and permits up to eight Groq and ten Cloudflare requests per named batch. A previous failed or uncertain dispatch blocks that provider in the batch. After the first Groq response, missing or insufficient quota headers also block further Groq requests. Reopening the same batch preserves the journal. A different name creates a separate cap. This is not an account-wide quota check. Cloudflare does not return a remaining-neuron balance here. Only use a confirmed Workers Free account, with no paid plan, credits or billing change. Do not run multiple batches in parallel.

The archived live experiment used separate operator-invoked scripts under tests for the baseline, follow-up and replay. They are excluded from verify. The original and follow-up runs have completed. No automatic repeat is scheduled.

Reference cost uses a fixed illustrative conversion of ₹85/USD. Catalog rates per million input/output tokens are $0.17/$0.36 for Groq openai/gpt-oss-20b and $0.293/$2.253 for Cloudflare @cf/meta/llama-3.3-70b-instruct-fp8-fast. ₹0 denotes offline or confirmed Free operation. Reference rates are for comparison only. No billing dashboard or invoice was inspected. See [Groq catalog](https://console.groq.com/docs/models), [Groq limits](https://console.groq.com/docs/rate-limits), [Cloudflare pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) and [Cloudflare REST setup](https://developers.cloudflare.com/workers-ai/get-started/rest-api/).

## Handoff

Read [status](PROJECT_STATUS.md), [test evidence](TEST_RESULTS.md), [architecture](ARCHITECTURE.md), [decisions](DECISIONS.md) and the [walkthrough](WALKTHROUGH.md). Owner authentication and an isolated judge profile were exercised locally. Public access, external identity integration, hosted storage, deployment, publication and submission remain unapproved.
