# Tomato V1 • checkpoint 11

December 27 local candidate. The separate HTTPS Worker, isolated guest Studio, D1 configuration generator and capped operator transport were tested under local emulation. No account was contacted for the rehearsal. [Release checklist](RELEASE.md) · [Test evidence](TEST_RESULTS.md). The latest organizer notice supplied to this sprint supersedes the earlier conflicting dates. The submission cutoff is **December 27, 11:59 PM IST**. Public release, provisioning and submission are still on hold. The local application is available on port 8787 with read-only MCP enabled for team keys, evaluator hooks off and all new model traffic simulated.

Local release candidate. Checkpoint 9 adds [offline qualification](evidence/QUALITY.md) and the [walkthrough and technical defense](WALKTHROUGH.md). The Studio-first workflow and evidence/providers.json are preserved. The new holdout is unmeasured on real models. Review the release gate separately before any hosted work.

History. Checkpoint 7 (1bc0f49) restored Studio first, separate temporary browser sessions and owner-only creation shortcuts. Checkpoint 8 adds the independent refund check under View evidence. Run `npm.cmd run proof` to repeat it across a SQLite close and reopen. See TEST_RESULTS.md for actual localhost checks and limits. Commit 31711b3 records the real runs. Commit 2e90766 adds owner authentication, recorded evidence, the bounded operator profile, pretrained embeddings and durable quota accounting. The normal listener was refreshed and verified on http://127.0.0.1:8787. If it is stopped, use npm.cmd start from this folder. Use npm.cmd run dev for a rebuild. The default console makes no external AI requests.

| Requirement | Evidence | Boundary |
| --- | --- | --- |
| M1 Gateway | Groq and Cloudflare streamed text and produced tools. Bearer keys and SSE tested over HTTP. | Text chat and function tools. Live interface restricts inputs to synthetic presets. |
| M2 Routing | Policy, bounded retry, backoff, breaker and chaos tests. Actual Cloudflare fallback after injected Groq failure. | No natural outage or hosted chaos. |
| M3 Limits | Persistent per-key RPM and atomic team reservations. Usage reconciled for 29 real calls. | Unknown usage can leave a hold requiring review. |
| M4 Cache | 100-D GloVe, cosine threshold, TTL, semantic paraphrase, intent guard and policy isolation. | In-memory index and intentionally limited public vocabulary. |
| M5 Guards | PII and Hindi digits, blocked topics, schema validation and one repair. | Pattern coverage has limits. |
| M6 Evals | Three versions × two real models × four identical cases. Promotion tested without deployment. | Regression set only. Candidate remains optional. |
| M7 Traces | Local async queue, Workers Queue → D1 emulator, receipts and metrics. | No hosted retention or capacity verification. |
| M8 Refund | Real Cloudflare tool, fixed summary path and replay, one mock ledger row. | Currency defect on replay. Latest guard verified locally. |

## Rubric before and after the bonus sprint

Planning estimates only. Before is e1114c7. Score conservatively for the local candidate. Hosting and hidden tests could lower the actual result. The largest gains this pass are in the separate bonus opportunities.

| Official criterion | Before | After | Evidence and limit |
| --- | ---: | ---: | --- |
| Gateway API | 14/15 | 14/15 | Both providers previously streamed and called tools. OpenAI text and function subset. |
| Routing and resilience | 14/15 | 14/15 | Controlled failures, breaker and opt-in sticky A/B. Quality remains a provisional prior. |
| Budgets | 9/10 | 9/10 | Atomic team holds and RPM validated. Unknown usage can need manual review. |
| Semantic cache | 7/8 | 7/8 | 14/16 safe reuses, 0/28 unsafe hits. Limited English intent coverage. |
| Guardrails | 11/12 | 11/12 | New dictated Hindi and Hinglish identifiers. Pattern matching still has blind spots. |
| Prompt registry and evals | 10/12 | 10/12 | Four real development cases, H1 simulated only. |
| Observability | 9/10 | 9/10 | A/B allocation and recovery counts. Hosted retention and delivery unverified. |
| Reference agent | 8/8 | 8/8 | Reproducible synthetic ledger and earlier Cloudflare tool path. |
| Engineering | 8/10 | 8/10 | Local regression and release gate. No public repository, deployment or hosted smoke. |
| **Base** | **90/100** | **90/100** | Local engineering estimate. |

| Separate bonus area | Before | After |
| --- | --- | --- |
| MCP | In-process handler checks | Official SDK 1.32.3 against independent Node process, own team and prior IST day, revocation and write rejection |
| A/B routing | Absent | Team opt-in, stable assignment across restart and key change, mode-separated online metrics with fallback attribution |
| Hindi PII | Numerals and patterns | Additional labeled spoken-digit Hindi and Romanized Hinglish support, adapter and benign controls |

The official bonus pool is 30, with no supplied per-feature allocation. Before and after, **0/30 hosted points demonstrated**. All three now have local evidence, including Worker emulation. If locally demonstrated work counts, an illustrative 15–24/30 range is plausible but unverified. Do not add it to the base estimate as earned points.

The stated 50/50 weighting gives an estimated 45/50 project contribution before any bonus treatment. The remaining 50 depend on the entrant's walkthrough.

G1 admin and G2 controlled load test remain available. G3 shadow traffic is deferred. A/B selects a primary without duplicating traffic.

## Next decision

Review RELEASE.md before authorizing any external step. Run npm.cmd run verify, then npm.cmd run release:check. Exit 0 verifies only the local inventory. Do not publish the loopback profile. Use a reviewed history-free snapshot after approval. Neither public availability nor the live bonus has been demonstrated. Keep the real-provider archive unchanged and retain any approved live link through January 31.
