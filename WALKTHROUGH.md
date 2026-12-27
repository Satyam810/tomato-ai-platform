# Six-minute judge walkthrough

## Set up before recording

Run `npm.cmd run verify` ahead of time. Leave the terminal at the controlled stream results. Start `npm.cmd start` if necessary. Open http://127.0.0.1:8787 in a fresh browser profile. Use a **separate browser profile** for the signed-in simulation workspace. Tabs in one profile share cookies. Keep the private file picker and all keys off camera. Open [the validation notes](evidence/QUALITY.md) for questions. Nothing in the demo requires a live inference request.

| Clock | Show | What to say |
| --- | --- | --- |
| 0:00–0:35 | Request Studio → Send request | “Forty teams need one place to answer three questions. What left our network? What happened during the outage? What did it cost?” Point to Simulation, one email removed, failed Groq route, Cloudflare recovery and the difference between reference INR and outlay. |
| 0:35–1:40 | View evidence → Run refund check | “This is a fresh isolated simulation.” Show the masked adapter input. Select the first and replay tool receipts. Different trace IDs, same refund reference. The order allows ₹649. The second attempt adds ₹0. One insert, zero updates, zero deletes. Offer Download JSON. |
| 1:40–2:15 | Terminal → `npm.cmd run proof` | “This creates a new run. It reopens SQLite between attempts and checks the stored ledger, write history, four traces and usage.” Point out that a consistent export cannot certify provider origin. |
| 2:15–3:10 | Provider evidence → Outage, Refund, Evaluations | “These earlier calls used real providers. The injected Groq outage and the refund were separate experiments.” Show the replay currency error and explain the ledger-based display. Compare v2 Cloudflare 0/4 against v3 4/4 on the same development cases. H1 is frozen. No live holdout accuracy claim. |
| 3:10–4:00 | Back → Cache test → Send → Paraphrase → Send → Blocked topic → Send | Point to similarity, zero tokens on reuse and the blocked receipt. “Fourteen safe hits in sixteen pairs. Zero wrong hits on twenty-eight safety checks.” Explain why the two cautious misses are acceptable. |
| 4:00–4:55 | Overview → View traces, then signed-in Prompts & evals | Select a trace and show sample count, p95, errors and team spend. Show the version and promotion control without changing the active prompt. Explain that traces are deferred while usage settlement is synchronous. |
| 4:55–5:40 | Reliability report and controlled benchmark | Describe the held recovery probe and five peers routed around it. Show one admitted and eleven denied under a shared team budget. Read both p95 timings, including full client latency. Say “controlled upstream” explicitly. |
| 5:40–6:00 | Return to the refund result | “A model can request a tool. Only the order rules can authorize the refund. You can repeat this check with no credentials.” State the limits of the local demo. |

If time slips, cut the prompt-control detour. Keep the independent replay, real-versus-simulated distinction and benchmark scope. In the final 20 seconds, re-open the replay with View evidence → Run refund check or leave its result in a separate guest tab. Do not imply a new run shares a previous run's ID.

## Bonus proof if asked

Use these in place of the control detour or during questions, rather than extending the timed demo.

- **Overview → Send 12 simulated requests.** Show the per-arm counts. The 50/50 rule is a per-subject probability. Explain that recovery stays attributed to the original arm. No duplicate inference and no quality claim from this sample.
- **Studio → Hinglish PII → Send request.** The phone is written as words. The receipt should report one phone removed. Show the masked-adapter and benign checks in tests/hindi.test.ts.
- **Terminal → npm.cmd run test:mcp.** The official SDK talks to a separate process. It demonstrates read-only, own-team aggregates and rejects cross-team overrides. Never show a bearer token or file picker on camera.

## Technical defense

**Where does the hot path end?** Bearer auth, policy, PII filtering, rate admission, cache lookup and reservation precede dispatch. Settlement uses returned counts before the terminal response. Trace metadata enters a bounded deferred queue. A local crash can lose unflushed traces. Workerd tests queue delivery to D1 locally.

**Why does a retry not double-refund?** The model supplies one strictly validated order ID. Application code checks eligibility and the ₹1,000 cap. A unique (team, order) row determines the result, even if the summary fails. Currency and amount come from trusted facts. This is mock accounting, not a payment processor guarantee.

**What opens the breaker?** Three qualifying failures open it for 30 seconds. One half-open probe tests recovery. Success resets it. A failed probe extends cooldown. Injected chaos bypasses the provider without poisoning health. After the first SSE delta an error terminates that stream. Never splice another model's answer into it.

**What stops an incorrect hit?** Team, policy generation, mode, intent and settings must match before similarity matters. TTL and threshold still apply. PII, negation and private context bypass reuse. The cache is limited to approved public English intents. Inspect pairs 35–37, 40 and 44 in [the cache report guide](evidence/QUALITY.md).

**How is spend bounded?** Per-key rolling RPM and per-team atomic reservations prevent overlapping requests spending the same allowance. Repairs consume usage too. Missing final usage leaves a hold for review. An uncertain network failure can still diverge from the provider ledger. Provider account limits remain essential.

**What does the eval prove?** H1 has a policy, frozen labels, one-word scoring and no tuning on the challenge set. The fixture's invalid v3 output demonstrates format rejection. Only the older four-case experiment measured actual models. Quality routing still uses a provisional prior.

**What breaks first at 10×?** Expect provider quota pressure and queue backlog. The single coordinator and synchronous SQLite writes can bottleneck next. Measure quota, CPU, queue age, trace drops and pending holds before partitioning by team. Hosted throughput is unverified.

**How do I challenge the result?** Run `npm.cmd run proof -- "path-to-export.json"`. Change the replay reference on a copy and repeat. Expect a nonzero exit. Run without a file for independent execution. See [README](README.md) for direct SQL queries.
