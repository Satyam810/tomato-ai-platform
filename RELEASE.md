# Release checklist · December 27, 2026

**Local rehearsal only.** No resources, public repository or deployment exist from this sprint. The reported cutoff is **11:59 PM IST today**. Reserve time for the entrant's [walkthrough](WALKTHROUGH.md). Keep any approved link working through January 31.

## 1. Local gate

From the project root on Node 24.12+ with Chrome installed, run `npm.cmd ci` on a fresh checkout. Then run these local commands.

```powershell
npm.cmd run verify
npm.cmd run release:check
```

- Require both exits 0. The suite includes `npm.cmd run test:hosted`, which serves the built Studio via an emulated asset binding, exercises HTTPS routing, SQLite objects, queues and D1, and intercepts all provider requests with synthetic responses. No login or provider access needed.
- Inventory checks file paths in reachable history, ignore rules, a clean checkout, source and built text patterns, allowed asset types and empty example values. It cannot certify every secret format, font contents or private commit metadata. Review the snapshot manually. Keep local Git history private.
- Only `edge/release.template.json` describes the release profile. Keep `edge/wrangler.jsonc` loopback-only. Static assets alone cannot serve the API. Never share `.dev.vars`, owner files, SQLite data, Wrangler state or local test reports.

## 2. After separate approval for free resources

Confirm the correct account, a workers.dev subdomain and available **Free** quotas. Stop on any billing prompt, paid plan, insufficient quota or conflicting resource name. Use the pinned local CLI from the repository root and the operator's own authorized session. Sign in interactively only with approval. Never paste credentials into chat. The following commands have **not** been run here.

```powershell
$env:WRANGLER_SEND_METRICS='false'
npx.cmd --no-install wrangler whoami
npx.cmd --no-install wrangler d1 create tomato-traces
npx.cmd --no-install wrangler queues create tomato-trace-events
$label=Read-Host 'workers.dev account label only'
$db=Read-Host 'D1 UUID from the creation result'
npm.cmd run release:config -- $label $db
$cfg='edge/wrangler.release.jsonc'
npx.cmd --no-install wrangler d1 execute tomato-traces --remote --file edge/schema.sql --config $cfg
npx.cmd --no-install wrangler deploy --dry-run --config $cfg
```

Stop after any failure. The generator writes a new ignored file and refuses overwrite. Inspect the exact origin `https://tomato-gateway.<label>.workers.dev`, TRACES database, TRACE_QUEUE producer and consumer, SQLite CONTROL and PREVIEW migrations, and ASSETS pointing only to dist. No wildcard hosts or preview URLs. No other Worker may already use that name.

## 3. After explicit deployment approval

```powershell
npx.cmd --no-install wrangler deploy --config $cfg
```

The default public surface runs **simulation**. No secrets are required. `TOMATO_EVAL=1` enables isolated synthetic teams (one hour, 100 active, 24 creations/minute). The gateway admits up to 1,200 public chat attempts per UTC day. `TOMATO_MCP=1` requires a non-evaluator team key. Guests have isolated 30-minute workspaces. Proofs use fresh objects. Guest creation and proofs share a cap of 250/day, with 850 weighted demo operations/day. Limits cannot guarantee availability under abuse. Disable ingress and investigate unexpected traffic or quota pressure. Roll back to a verified version if available.

- From a fresh signed-out browser test Studio → Send request → Recovered, masked email, View evidence → Run refund check, one ₹649 entry and ₹0 extra. Check a second guest has a separate refund ledger. Check mobile. Admin must return 403. Check the exact allowed host and cross-origin denial.
- Exercise `GET /api/eval/providers`, `POST /api/eval/team` and `POST /v1/chat/completions` with the issued bearer, auto, SSE and `X-Tomato-Chaos: fail-provider=groq`. Check Cloudflare selection, `X-Tomato-Mode: simulation`, [DONE], tool calls and a low-RPM 429. Never publish keys or log payloads.
- Inspect queue delivery, redaction, D1 and the projection, CPU, errors and retained usage before sharing. Monitor limits through the retention window. A passing local rehearsal does not establish hosted capacity.

## 4. Optional private access requires its own approval

Owner login stays disabled unless configured. Generate a dedicated 32-byte random value as 64 lowercase hex characters in an ignored `.local/release.key` with exclusive creation. Set only SHA-256 of the ASCII hex text (no newline) through `npx.cmd --no-install wrangler secret put TOMATO_OWNER_HASH --config $cfg`. Use the dedicated file only on the exact trusted release origin. Never reuse the local owner file. Check creation, A/B metrics, team-only MCP, key revocation and Lock. A release owner cannot enable live requests through the UI.

**Private live window** requires separately confirmed current Free allowances for both accounts and approval to transfer secrets and test. Otherwise skip it. Use the same secret command with each name separately through protected input. Set `GROQ_API_KEY`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (account-scoped Workers AI only) and `TOMATO_LIVE_HASH` (SHA-256 of a different random 64-hex operator bearer). Set `TOMATO_LIVE_UNTIL` last, an absolute Unix millisecond deadline within one hour. Never send the bearer to the browser or embed it in shell history.

The private chat path requires that operator bearer and `X-Tomato-Transport: live`. Send one approved single-user preset from server/prompts.ts with model groq or cloudflare, at most 128 tokens. Inspect the responding provider and actual usage. The operator-only `POST /api/operator/refund` takes an empty body and runs fixed TM-1042 through Cloudflare first. Verify both tool and summary receipts and the single ledger entry on replay. D1 traces distinguish real and simulated modes. A dedicated object allows 8 Groq and 10 Cloudflare dispatches total across restarts, counting failed attempts. It does not verify account quota. Keep other batches off. Close the window immediately with `npx.cmd --no-install wrangler secret delete TOMATO_LIVE_UNTIL --config $cfg`, remove unused secrets and verify denial. An untested transport must be disclosed.

## 5. Publication and submission are separate decisions

After publication approval only, create a new public repository within the allowed window. Import the reviewed source snapshot from `git archive HEAD` into a fresh Git history with an approved no-reply identity. Never push this laptop's Git history. Verify a fresh checkout and both public links signed out. The entrant performs the AI walkthrough. Submit only with explicit approval and save the acknowledgment.

## Free-tier review

Rechecked official plan pages on December 27. Plan allowances do not establish this account's remaining quota. Check the dashboard for account plan, other projects and current usage before any approved action. Stop if a paid plan, billing change or credits are required.

| Component | Published free boundary and release implication |
| --- | --- |
| [Workers](https://developers.cloudflare.com/workers/platform/pricing/) | 100,000 requests/day and 10 ms CPU per invocation. Measure CPU in the hosted environment. Local latency is a different measurement. |
| [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) | Use SQLite-backed Control and Preview objects. Review request, duration and row limits. |
| [Queues](https://developers.cloudflare.com/queues/platform/pricing/) | 10,000 operations/day. A normal small message typically costs three operations plus retries. Reserve headroom and bound ingress. |
| [D1](https://developers.cloudflare.com/d1/platform/pricing/) | 100,000 rows written/day. Count index updates, reads and retained storage. |
| [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) and [Groq](https://console.groq.com/docs/rate-limits) | Workers Free lists 10,000 neurons/day. Verify both plans and actual available limits before approving synthetic live tests. No H1 quota verified. |
